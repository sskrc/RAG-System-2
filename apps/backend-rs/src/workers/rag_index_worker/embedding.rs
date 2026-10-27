//! The embedding runtime, and the text and point id of each unit it embeds.
//! The vector store is `common::qdrant` (architecture-review-qdrant-2026-10-18.md).

use super::*;

#[derive(Debug, Clone)]
pub(super) struct EmbeddingRuntime {
    /// The support client (`Clients::support`).
    pub(super) client: reqwest::Client,
    pub(super) selections: Vec<native_binaries::NativeBinarySelection>,
    pub(super) settings: embedding_native::EmbeddingSettings,
}

/// The text that actually gets embedded for one unit.
///
/// The file's NAME is deliberately absent here (and from every unit's
/// `search_text` except the `metadata` unit built by `build_path_only_unit`).
/// It used to be prefixed onto every unit, which made the vectors depend on
/// the name, so a rename forced a full re-index — whisper, frame captions and
/// all — for a file whose bytes never changed. With the name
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

pub(super) fn make_point_id(file_uuid: &str, unit_index: usize, unit_type: &str) -> String {
    crate::common::qdrant::rag_point_id(file_uuid, unit_index as i64, unit_type)
}

impl EmbeddingRuntime {
    pub(super) fn from_env(client: reqwest::Client) -> Self {
        Self {
            client,
            selections: native_binaries::resolve_llama_embedding_candidates(),
            settings: embedding_native::EmbeddingSettings::from_env(),
        }
    }

    pub(super) fn provider_id(&self) -> &'static str {
        "llama.cpp"
    }

    pub(super) fn model_id(&self) -> &str {
        self.settings.model.as_str()
    }

    /// Whether a text can be embedded now: a local binary is there (the
    /// server's fallback), or the embedding server answers its `/health`.
    pub(super) async fn answers(&self) -> bool {
        self.answers_with(native_binaries::llama_embedding_server_url()).await
    }

    /// [`Self::answers`], with the embedding server at `server`.
    async fn answers_with(&self, server: Option<String>) -> bool {
        if !self.selections.is_empty() {
            return true;
        }
        let Some(url) = server.filter(|url| !url.trim().is_empty()) else {
            return false;
        };
        let health = format!("{}/health", url.trim().trim_end_matches('/'));
        self.client
            .get(health)
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .is_ok_and(|response| response.status().is_success())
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
                embedding_native::embed_texts(&self.client, &self.selections, &self.settings, batch).await?,
            );
        }
        Ok(embeddings)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The rename fix rests on this: content vectors must not encode the
    /// file's name, and exactly one unit must.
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

    /// ai-feature-availability-2026-10-27.md: with no local binary, the
    /// embedding answers while its server's `/health` does.
    #[tokio::test]
    async fn the_embedding_answers_while_its_server_does() {
        let app = axum::Router::new().route("/health", axum::routing::get(|| async { "{}" }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let runtime = EmbeddingRuntime { client: reqwest::Client::new(), selections: Vec::new(), settings: embedding_native::EmbeddingSettings::from_env() };
        assert!(runtime.answers_with(Some(url)).await);
        assert!(!runtime.answers_with(Some("http://127.0.0.1:9".to_string())).await);
        assert!(!runtime.answers_with(None).await, "nothing to embed with");
    }
}
