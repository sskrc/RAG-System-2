//! The Qdrant client and the embedding runtime that feeds it.
//!
//! Split out of the former single workers/rag_index_worker.rs (6,628 lines).

use super::*;

#[derive(Debug, Clone)]
pub(super) struct EmbeddingRuntime {
    pub(super) selections: Vec<native_binaries::NativeBinarySelection>,
    pub(super) model: String,
    pub(super) threads: usize,
    pub(super) context: usize,
    pub(super) batch: usize,
    pub(super) ubatch: usize,
    pub(super) gpu_layers: usize,
}

#[derive(Debug, Clone)]
pub(super) struct QdrantClient {
    pub(super) client: reqwest::Client,
    pub(super) base_url: String,
    pub(super) api_key: Option<String>,
    pub(super) collection_name: String,
    pub(super) vector_size: usize,
}

/// The text that actually gets embedded for one unit.
///
/// The file's NAME is deliberately absent here (and from every unit's
/// `search_text` except the `metadata` unit built by `build_path_only_unit`).
/// It used to be prefixed onto every unit, which made the vectors depend on
/// the name, so a rename forced a full re-index — whisper, frame captions and
/// all — for a file whose bytes never changed (remaining.md 5). With the name
/// confined to one cheap unit, a rename is a `rag_repath` task: a payload
/// update plus re-embedding that single unit.
pub(super) fn unit_embedding_text(unit: &IndexUnit, filename: &str, path: Option<&str>) -> String {
    let _ = (filename, path);
    let search_text = unit.search_text.trim();
    let mut parts = vec![
        format!("unit_type: {}", unit.unit_type),
        format!("search_role: {}", unit.search_role),
    ];
    if !search_text.is_empty() {
        parts.push(search_text.to_string());
    } else if !unit.source_text.trim().is_empty() {
        parts.push(unit.source_text.trim().to_string());
    }
    if !unit.summary.trim().is_empty() {
        parts.push(unit.summary.trim().to_string());
    }
    parts
        .into_iter()
        .filter(|part| !part.trim().is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

/// Qdrant filter selecting every point stored for one file uuid.
fn uuid_filter(file_uuid: &str) -> Value {
    json!({ "must": [{ "key": "uuid", "match": { "value": file_uuid } }] })
}

pub(super) fn make_point_id(file_uuid: &str, unit_index: usize, unit_type: &str) -> String {
    Uuid::new_v5(
        &Uuid::NAMESPACE_URL,
        format!("rag-v3:{file_uuid}:{unit_index}:{unit_type}").as_bytes(),
    )
    .to_string()
}

impl EmbeddingRuntime {
    pub(super) fn from_env() -> Self {
        let env_model = env_string("AI_EMBEDDING_NATIVE_MODEL", DEFAULT_EMBEDDING_NATIVE_MODEL);
        let local_model = native_binaries::llama_model_path();
        let model = if local_model.exists() {
            local_model.display().to_string()
        } else {
            env_model
        };

        Self {
            selections: native_binaries::resolve_llama_embedding_candidates(),
            model,
            threads: env_usize(
                "AI_EMBEDDING_NATIVE_THREADS",
                DEFAULT_EMBEDDING_NATIVE_THREADS,
            ),
            context: env_usize(
                "AI_EMBEDDING_NATIVE_CONTEXT",
                DEFAULT_EMBEDDING_NATIVE_CONTEXT,
            ),
            batch: env_usize("AI_EMBEDDING_NATIVE_BATCH", DEFAULT_EMBEDDING_NATIVE_BATCH),
            ubatch: env_usize(
                "AI_EMBEDDING_NATIVE_UBATCH",
                DEFAULT_EMBEDDING_NATIVE_UBATCH,
            ),
            gpu_layers: env_usize(
                "AI_EMBEDDING_NATIVE_GPU_LAYERS",
                DEFAULT_EMBEDDING_NATIVE_GPU_LAYERS,
            ),
        }
    }

    pub(super) fn provider_id(&self) -> &'static str {
        "llama.cpp"
    }

    pub(super) fn model_id(&self) -> &str {
        self.model.as_str()
    }

    /// Embed in requests of `EMBEDDING_REQUEST_INPUTS`, never the whole file
    /// at once. llama-server runs one slot and queues a request's inputs
    /// FIFO, so a 9,525-chunk file sent in one request held it for longer than
    /// the 300 s client timeout; the retry queued it again while the server
    /// was still working through the abandoned copy, and every search query
    /// embedding (photo_search, search_rag) waited behind it indefinitely.
    /// Small requests let a query in between them and bound what a timeout
    /// throws away.
    pub(super) async fn embed_texts(&self, texts: &[String]) -> Result<Vec<Vec<f64>>, String> {
        let mut embeddings = Vec::with_capacity(texts.len());
        for batch in texts.chunks(EMBEDDING_REQUEST_INPUTS) {
            embeddings.extend(
                embedding_native::embed_texts(
                    &self.selections,
                    &self.model,
                    batch,
                    self.threads,
                    self.context,
                    self.batch,
                    self.ubatch,
                    self.gpu_layers,
                )
                .await?,
            );
        }
        Ok(embeddings)
    }
}

impl QdrantClient {
    pub(super) fn new(
        base_url: String,
        api_key: Option<String>,
        collection_name: String,
        vector_size: usize,
    ) -> Result<Self, String> {
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .pool_idle_timeout(Duration::from_secs(60))
            .build()
            .map_err(|error| error.to_string())?;
        Ok(Self {
            client,
            base_url: base_url.trim().trim_end_matches('/').to_string(),
            api_key,
            collection_name,
            vector_size,
        })
    }

    pub(super) fn url(&self, path: &str) -> String {
        format!(
            "{}/{}",
            self.base_url.trim_end_matches('/'),
            path.trim_start_matches('/')
        )
    }

    pub(super) fn request(&self, method: reqwest::Method, path: &str) -> reqwest::RequestBuilder {
        let mut request = self.client.request(method, self.url(path));
        if let Some(api_key) = &self.api_key {
            request = request.header("api-key", api_key);
        }
        request
    }

    pub(super) async fn ensure_collection(&self) -> Result<(), String> {
        let payload = json!({
            "vectors": {
                "size": self.vector_size,
                "distance": "Cosine",
            }
        });
        let response = self
            .request(
                reqwest::Method::PUT,
                &format!("collections/{}", self.collection_name),
            )
            .json(&payload)
            .timeout(Duration::from_secs(30))
            .send()
            .await
            .map_err(|error| error.to_string())?;
        let status = response.status();
        if !status.is_success() && status != reqwest::StatusCode::CONFLICT {
            let status = response.status();
            let body = response.text().await.unwrap_or_default();
            return Err(format!(
                "Qdrant collection creation failed: HTTP {status}: {body}"
            ));
        }

        // Every field a filter touches: `uuid` for delete / set_payload /
        // scroll, the two visibility hints the search pre-filters on, and
        // `modality` for the photo path. Without an index Qdrant still
        // answers, it just scans.
        for (field_name, field_schema) in [
            ("unit_index", "integer"),
            ("uuid", "keyword"),
            ("owner_uid", "integer"),
            ("acl_principals", "keyword"),
            // Photo search asks this collection for image/video units only.
            ("modality", "keyword"),
        ] {
            let index_payload = json!({
                "field_name": field_name,
                "field_schema": field_schema,
            });
            let response = self
                .request(
                    reqwest::Method::PUT,
                    &format!("collections/{}/index", self.collection_name),
                )
                .json(&index_payload)
                .timeout(Duration::from_secs(30))
                .send()
                .await
                .map_err(|error| error.to_string())?;
            let status = response.status();
            if !status.is_success() && status != reqwest::StatusCode::CONFLICT {
                let body = response.text().await.unwrap_or_default();
                return Err(format!(
                    "Qdrant payload index creation failed for {field_name}: HTTP {status}: {body}"
                ));
            }
        }
        Ok(())
    }

    pub(super) async fn upsert_points(&self, points: &[Value]) -> Result<(), String> {
        let payload = json!({ "points": points });
        let response = self
            .request(
                reqwest::Method::PUT,
                &format!("collections/{}/points", self.collection_name),
            )
            .query(&[("wait", "true")])
            .json(&payload)
            .timeout(Duration::from_secs(600))
            .send()
            .await
            .map_err(|error| error.to_string())?;
        if !response.status().is_success() {
            let status = response.status();
            let body = response.text().await.unwrap_or_default();
            return Err(format!("Qdrant upsert failed: HTTP {status}: {body}"));
        }
        Ok(())
    }

    /// Overwrite just these payload keys on every point of `file_uuid`,
    /// leaving vectors and the rest of the payload alone. This is what makes
    /// a rename cheap (remaining.md 2 / 5).
    pub(super) async fn set_payload_by_uuid(
        &self,
        file_uuid: &str,
        fields: &Value,
    ) -> Result<(), String> {
        let payload = json!({
            "payload": fields,
            "filter": uuid_filter(file_uuid),
        });
        let response = self
            .request(
                reqwest::Method::POST,
                &format!("collections/{}/points/payload", self.collection_name),
            )
            .query(&[("wait", "true")])
            .json(&payload)
            .timeout(Duration::from_secs(60))
            .send()
            .await
            .map_err(|error| error.to_string())?;
        if !response.status().is_success() {
            let status = response.status();
            let body = response.text().await.unwrap_or_default();
            return Err(format!("Qdrant set_payload failed: HTTP {status}: {body}"));
        }
        Ok(())
    }

    /// Every point stored for `file_uuid`, payload included, vectors excluded.
    /// Paged, because a long transcript can run to hundreds of units.
    pub(super) async fn points_for_uuid(&self, file_uuid: &str) -> Result<Vec<Value>, String> {
        const PAGE: usize = 256;
        let mut offset = Value::Null;
        let mut points = Vec::new();
        loop {
            let mut body = json!({
                "filter": uuid_filter(file_uuid),
                "limit": PAGE,
                "with_payload": true,
                "with_vector": false,
            });
            if !offset.is_null() {
                body["offset"] = offset.clone();
            }
            let response = self
                .request(
                    reqwest::Method::POST,
                    &format!("collections/{}/points/scroll", self.collection_name),
                )
                .json(&body)
                .timeout(Duration::from_secs(60))
                .send()
                .await
                .map_err(|error| error.to_string())?;
            if !response.status().is_success() {
                let status = response.status();
                let text = response.text().await.unwrap_or_default();
                return Err(format!("Qdrant scroll failed: HTTP {status}: {text}"));
            }
            let value: Value = response.json().await.map_err(|e| e.to_string())?;
            let result = value.get("result").cloned().unwrap_or(Value::Null);
            let page = result
                .get("points")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let page_len = page.len();
            points.extend(page);
            offset = result
                .get("next_page_offset")
                .cloned()
                .unwrap_or(Value::Null);
            if offset.is_null() || page_len < PAGE {
                break;
            }
        }
        Ok(points)
    }

    pub(super) async fn delete_by_uuid(&self, file_uuid: &str) -> Result<(), String> {
        let payload = json!({ "filter": uuid_filter(file_uuid) });
        let response = self
            .request(
                reqwest::Method::POST,
                &format!("collections/{}/points/delete", self.collection_name),
            )
            .query(&[("wait", "true")])
            .json(&payload)
            .timeout(Duration::from_secs(60))
            .send()
            .await
            .map_err(|error| error.to_string())?;
        if !response.status().is_success() {
            let status = response.status();
            let body = response.text().await.unwrap_or_default();
            return Err(format!("Qdrant delete failed: HTTP {status}: {body}"));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The rename fix rests on this: content vectors must not encode the
    /// file's name, and exactly one unit must (remaining.md 2 / 5).
    #[test]
    fn only_the_metadata_unit_embeds_the_filename() {
        let chunk = build_text_units_from_text(
            "quarterly-report.txt",
            Some("/docs/quarterly-report.txt"),
            "revenue grew by twelve percent",
            "text",
            "text",
            "plain",
            &[],
        )
        .into_iter()
        .next()
        .expect("one chunk");
        let embedded = unit_embedding_text(&chunk, "quarterly-report.txt", Some("/docs"));
        assert!(
            !embedded.contains("quarterly-report"),
            "content units must not embed the name: {embedded}"
        );
        assert!(embedded.contains("revenue grew"));

        let named = build_path_only_unit("quarterly-report.txt", Some("/docs"), "file");
        assert_eq!(named.unit_type, "metadata");
        let embedded = unit_embedding_text(&named, "quarterly-report.txt", Some("/docs"));
        assert!(
            embedded.contains("quarterly-report.txt"),
            "the metadata unit is the one that carries the name: {embedded}"
        );
    }

    #[test]
    fn uuid_filter_matches_one_file() {
        let filter = uuid_filter("abc-123");
        assert_eq!(filter["must"][0]["key"], "uuid");
        assert_eq!(filter["must"][0]["match"]["value"], "abc-123");
    }
}
