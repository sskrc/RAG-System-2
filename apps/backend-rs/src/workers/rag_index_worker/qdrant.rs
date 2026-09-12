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

pub(super) fn unit_embedding_text(unit: &IndexUnit, filename: &str, path: Option<&str>) -> String {
    let _ = path;
    let search_text = unit.search_text.trim();
    let mut parts = vec![
        format!("filename: {filename}"),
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

    pub(super) async fn embed_texts(&self, texts: &[String]) -> Result<Vec<Vec<f64>>, String> {
        embedding_native::embed_texts(
            &self.selections,
            &self.model,
            texts,
            self.threads,
            self.context,
            self.batch,
            self.ubatch,
            self.gpu_layers,
        )
        .await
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

        let index_payload = json!({
            "field_name": "unit_index",
            "field_schema": "integer",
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
                "Qdrant payload index creation failed: HTTP {status}: {body}"
            ));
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

    pub(super) async fn delete_by_uuid(&self, file_uuid: &str) -> Result<(), String> {
        let payload = json!({
            "filter": {
                "must": [
                    {
                        "key": "uuid",
                        "match": {
                            "value": file_uuid,
                        }
                    }
                ]
            }
        });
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
