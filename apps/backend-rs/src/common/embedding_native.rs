use serde_json::Value;

fn trim_base_url(base_url: &str) -> String {
    base_url.trim().trim_end_matches('/').to_string()
}

fn parse_embedding_vectors(payload: &Value) -> Result<Vec<Vec<f64>>, String> {
    if let Some(data) = payload.get("data").and_then(Value::as_array) {
        let mut embeddings = Vec::new();
        for item in data {
            let Some(embedding) = item.get("embedding").and_then(Value::as_array) else {
                continue;
            };
            let vector = embedding
                .iter()
                .filter_map(Value::as_f64)
                .collect::<Vec<f64>>();
            if !vector.is_empty() {
                embeddings.push(vector);
            }
        }
        if !embeddings.is_empty() {
            return Ok(embeddings);
        }
    }

    if let Some(value) = payload.get("embeddings") {
        if let Some(vectors) = value.as_array() {
            if vectors.is_empty() {
                return Err("native embedding response did not include embeddings".to_string());
            }
            if vectors.first().and_then(Value::as_array).is_some() {
                let mut embeddings = Vec::new();
                for vector in vectors {
                    let items = vector.as_array().ok_or_else(|| {
                        "native embedding response had a non-array embedding".to_string()
                    })?;
                    let parsed = items.iter().filter_map(Value::as_f64).collect::<Vec<f64>>();
                    if !parsed.is_empty() {
                        embeddings.push(parsed);
                    }
                }
                if !embeddings.is_empty() {
                    return Ok(embeddings);
                }
            } else {
                let vector = vectors
                    .iter()
                    .filter_map(Value::as_f64)
                    .collect::<Vec<f64>>();
                if !vector.is_empty() {
                    return Ok(vec![vector]);
                }
            }
        }
    }

    if let Some(vector) = payload.get("embedding").and_then(Value::as_array) {
        let parsed = vector
            .iter()
            .filter_map(Value::as_f64)
            .collect::<Vec<f64>>();
        if !parsed.is_empty() {
            return Ok(vec![parsed]);
        }
    }

    Err("native embedding response did not include embeddings".to_string())
}

async fn post_json(
    client: &reqwest::Client,
    url: String,
    payload: &Value,
) -> Result<reqwest::Response, String> {
    client
        .post(url)
        .json(payload)
        .send()
        .await
        .map_err(|error| error.to_string())
}

async fn embed_v1(
    client: &reqwest::Client,
    base_url: &str,
    model: &str,
    texts: &[String],
) -> Result<Vec<Vec<f64>>, String> {
    let payload = serde_json::json!({
        "model": model,
        "input": texts,
    });
    let response = post_json(
        client,
        format!("{}/v1/embeddings", trim_base_url(base_url)),
        &payload,
    )
    .await?;
    if response.status().is_success() {
        let payload: Value = response.json().await.map_err(|error| error.to_string())?;
        return parse_embedding_vectors(&payload);
    }

    Err(format!(
        "native embedding request failed: HTTP {}",
        response.status()
    ))
}

async fn embed_legacy_single(
    client: &reqwest::Client,
    base_url: &str,
    model: &str,
    text: &str,
) -> Result<Vec<f64>, String> {
    let payload = serde_json::json!({
        "model": model,
        "prompt": text,
    });
    let response = post_json(
        client,
        format!("{}/embeddings", trim_base_url(base_url)),
        &payload,
    )
    .await?;
    let status = response.status();
    let payload: Value = response.json().await.map_err(|error| error.to_string())?;
    if !status.is_success() {
        let detail = payload
            .get("error")
            .or_else(|| payload.get("status"))
            .map(Value::to_string)
            .unwrap_or_default();
        return Err(format!(
            "native embedding request failed: HTTP {status}: {detail}"
        ));
    }
    parse_embedding_vectors(&payload)?
        .into_iter()
        .next()
        .ok_or_else(|| "native embedding response did not include an embedding".to_string())
}

pub async fn embed_texts(
    client: &reqwest::Client,
    base_url: &str,
    model: &str,
    texts: &[String],
) -> Result<Vec<Vec<f64>>, String> {
    let normalized = texts
        .iter()
        .map(|text| {
            if text.trim().is_empty() {
                "empty".to_string()
            } else {
                text.clone()
            }
        })
        .collect::<Vec<String>>();
    if normalized.is_empty() {
        return Ok(Vec::new());
    }

    if let Ok(embeddings) = embed_v1(client, base_url, model, &normalized).await {
        if embeddings.len() == normalized.len() {
            return Ok(embeddings);
        }
    }

    let mut embeddings = Vec::with_capacity(normalized.len());
    for text in &normalized {
        embeddings.push(embed_legacy_single(client, base_url, model, text).await?);
    }
    Ok(embeddings)
}
