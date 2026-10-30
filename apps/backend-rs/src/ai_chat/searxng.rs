use super::*;
use crate::common::env::{env_optional_f64, env_optional_string, env_url};

/// The chat's own web search, through the deployment's SearXNG
/// (architecture-review-web-search-2026-10-18.md): a built-in tool, not an
/// MCP server's, so a real MCP server named "searxng" is its own.
pub(super) const WEB_SEARCH_TOOL: &str = "web_search";

/// The tests that set SEARXNG_URL (the process's environment) take turns.
#[cfg(test)]
pub(super) static SEARXNG_ENV_TEST_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Whether the chat offers `web_search` (`AI_WEB_SEARCH_ENABLED`, on unless
/// turned off). The MCP switch does not touch it.
pub(super) fn web_search_enabled() -> bool {
    env_opt_out("AI_WEB_SEARCH_ENABLED")
}

/// The web search in an admin's `/ai/status`: whether it is on, and the
/// SearXNG it asks (an internal address, an admin's only;
/// security-review-2026-10-06.md SR-24).
pub(super) fn web_search_status() -> super::status_info::WebSearchState {
    super::status_info::WebSearchState { enabled: web_search_enabled(), url: searxng_base_url() }
}

pub(super) fn web_search_tool_definition() -> ToolDef {
    tool_def(
        WEB_SEARCH_TOOL,
        "Search the public web (the deployment's SearXNG).",
        object_schema(
            json!({
                "query": {"type": "string", "description": "Search query."},
                "categories": {"type": "string", "description": "Comma-separated SearXNG categories such as general, news, images."},
                "language": {"type": "string", "description": "Optional language code such as en, ja, or en-US."},
                "page": {"type": "integer", "minimum": 1, "maximum": 50},
                "max_results": {"type": "integer", "minimum": 1, "maximum": 10},
                "time_range": {"type": "string", "enum": ["", "day", "month", "year"]},
                "safesearch": {"type": "integer", "minimum": -1, "maximum": 2}
            }),
            &["query"],
        ),
    )
}

pub(super) async fn run_web_search(
    state: &ChatContext,
    args: &Value,
    call_id: &str,
    step: usize,
    turn: Option<&TurnRecord>,
) -> Result<ToolResult, String> {
    if !web_search_enabled() {
        return Err("web search is turned off (AI_WEB_SEARCH_ENABLED)".to_string());
    }

    let query = field_str(args, "query")
        .or_else(|| field_str(args, "q"))
        .ok_or_else(|| "query is required".to_string())?;
    let categories = normalize_categories(field_str(args, "categories").unwrap_or("general"));
    let language = clean_text(field_str(args, "language").unwrap_or(""), 32);
    let page = as_i64(args.get("page"), 1).clamp(1, 50);
    let max_results = as_usize(args.get("max_results"), 5).clamp(1, 10);
    let time_range = normalize_time_range(field_str(args, "time_range").unwrap_or(""));
    let safesearch = as_i64(args.get("safesearch"), -1).clamp(-1, 2);

    let payload = searxng_search_payload(
        state,
        query,
        &categories,
        &language,
        page,
        &time_range,
        safesearch,
    )
    .await?;

    let results = payload
        .get("results")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let answers = payload
        .get("answers")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let corrections = payload
        .get("corrections")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let suggestions = payload
        .get("suggestions")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let infoboxes = payload
        .get("infoboxes")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let unresponsive_engines = payload
        .get("unresponsive_engines")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let top_results = results
        .iter()
        .take(max_results)
        .filter_map(parse_result)
        .collect::<Vec<_>>();

    let mut seen_image_urls = HashSet::new();
    let mut image_results = collect_image_results(&results, &mut seen_image_urls, 12);
    let mut image_result_total = results.len();
    let category_set = categories
        .split(',')
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .collect::<HashSet<_>>();

    if image_results.len() < 12 && !category_set.contains("images") {
        if let Ok(image_payload) = searxng_search_payload(
            state,
            query,
            "images",
            &language,
            page,
            &time_range,
            safesearch,
        )
        .await
        {
            let image_search_results = image_payload
                .get("results")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let remaining = 12usize.saturating_sub(image_results.len());
            image_results.extend(collect_image_results(
                &image_search_results,
                &mut seen_image_urls,
                remaining,
            ));
            if !image_search_results.is_empty() {
                image_result_total = image_search_results.len();
            }
        }
    }

    let answer_values = answers
        .iter()
        .take(3)
        .map(|value| Value::String(clean_text_value(value, 240)))
        .collect::<Vec<_>>();
    let correction_values = corrections
        .iter()
        .take(3)
        .map(|value| Value::String(clean_text_value(value, 160)))
        .collect::<Vec<_>>();
    let suggestion_values = suggestions
        .iter()
        .take(5)
        .map(|value| Value::String(clean_text_value(value, 160)))
        .collect::<Vec<_>>();
    let infobox_values = infoboxes
        .iter()
        .take(3)
        .filter_map(parse_infobox)
        .collect::<Vec<_>>();
    let unresponsive_values = unresponsive_engines
        .iter()
        .take(5)
        .map(|value| Value::String(clean_text_value(value, 80)))
        .collect::<Vec<_>>();

    let summary = searxng_summary(
        query,
        &categories,
        &language,
        &time_range,
        safesearch,
        &answer_values,
        &correction_values,
        &suggestion_values,
        &infobox_values,
        &top_results,
        results.len(),
        &image_results,
        image_result_total,
        &unresponsive_values,
    );

    let structured = json!({
        "summary": summary,
        "query": query,
        "categories": categories,
        "language": language,
        "page": page,
        "time_range": time_range,
        "safesearch": safesearch,
        "answers": answer_values,
        "corrections": correction_values,
        "suggestions": suggestion_values,
        "infoboxes": infobox_values,
        "results": top_results,
        "images": image_results,
        "total_results": results.len(),
        "image_total_results": image_result_total,
        "unresponsive_engines": unresponsive_values,
    });
    let mut result = ToolResult::ok(WEB_SEARCH_TOOL, call_id, step, summary);
    result.images = mcp_visible_images(Some(&structured));
    if let Some(turn) = turn {
        match state.clients.egress().await {
            Ok(egress) => attach_thumbnails(state, turn, &mut result.images, &egress, super::http_request::public_url).await,
            Err(error) => tracing::warn!(%error, "web search: no way out for the thumbnails"),
        }
    }
    result.raw = Some(structured.clone());
    result.operation_result = Some(json!({
        "operation": WEB_SEARCH_TOOL,
        "content": result.content.clone(),
        "results": structured,
    }));
    Ok(result)
}

async fn searxng_search_payload(
    state: &ChatContext,
    query: &str,
    categories: &str,
    language: &str,
    page: i64,
    time_range: &str,
    safesearch: i64,
) -> Result<Value, String> {
    let base_url = searxng_base_url();
    let search_url = format!("{}/search", base_url.trim_end_matches('/'));
    let mut params = vec![
        ("q".to_string(), clean_text(query, 512)),
        ("format".to_string(), "json".to_string()),
        ("pageno".to_string(), page.to_string()),
    ];
    if !categories.is_empty() {
        params.push(("categories".to_string(), categories.to_string()));
    }
    if !language.is_empty() {
        params.push(("language".to_string(), language.to_string()));
    }
    if !time_range.is_empty() {
        params.push(("time_range".to_string(), time_range.to_string()));
    }
    if (0..=2).contains(&safesearch) {
        params.push(("safesearch".to_string(), safesearch.to_string()));
    }

    let response = state
        .clients.support
        .get(&search_url)
        .header(reqwest::header::USER_AGENT, searxng_user_agent())
        .header(reqwest::header::ACCEPT, "application/json")
        .query(&params)
        .timeout(searxng_timeout())
        .send()
        .await
        .map_err(|error| format!("SearXNG request failed: {error}"))?;

    let status = response.status();
    if !status.is_success() {
        let message = clean_text(&crate::common::http::read_error_body(response).await, 240);
        if status.as_u16() == 403 && message.to_ascii_lowercase().contains("format") {
            return Err(
                "SearXNG rejected JSON output. Enable json in search.formats inside settings.yml."
                    .to_string(),
            );
        }
        return Err(format!("SearXNG search failed: HTTP {status}: {message}"));
    }

    let payload = crate::common::http::read_json_capped(response, SEARXNG_RESPONSE_MAX_BYTES)
        .await
        .map_err(|error| format!("SearXNG returned non-JSON output: {error}"))?;
    if !payload.is_object() {
        return Err("SearXNG returned an unexpected response shape".to_string());
    }
    Ok(payload)
}

/// How many thumbnails are fetched at once, the most one may weigh, how long
/// one and all of them may take, and how many redirects one may follow.
const THUMBNAIL_FETCHES: usize = 6;
const THUMBNAIL_MAX_BYTES: usize = 2 * 1024 * 1024;
const THUMBNAIL_TIMEOUT: Duration = Duration::from_secs(5);
const THUMBNAILS_WITHIN: Duration = Duration::from_secs(6);
const THUMBNAIL_REDIRECTS: usize = 3;

/// The search's pictures the chat can draw. The screen loads nothing from
/// elsewhere (security-review-2026-10-07.md SC-52), so every tile of the grid
/// was an empty frame (chat-ui-feedback-2026-10-29.md U7). Each result's
/// thumbnail is fetched here, through `egress` (the public web only, every
/// hop checked by `check`), made again as a small WebP by the converter, and
/// filed under the turn's message; the result gets its `thumbnail_id`. One
/// that cannot be fetched or decoded in time has none, and is not drawn.
async fn attach_thumbnails(
    state: &ChatContext,
    turn: &TurnRecord,
    images: &mut [Value],
    egress: &crate::common::http::EgressClient,
    check: super::http_request::UrlCheck,
) {
    use futures::StreamExt;
    let wanted: Vec<(usize, String)> = images
        .iter()
        .enumerate()
        .filter_map(|(index, image)| {
            let url = field_str(image, "thumbnail_url").filter(|url| !url.is_empty()).or_else(|| field_str(image, "image_url"))?;
            Some((index, url.to_string()))
        })
        .collect();
    let fetched: Vec<(usize, Result<super::image_copy::ImageCopy, String>)> = futures::stream::iter(wanted)
        .map(|(index, url)| async move { (index, fetch_thumbnail(egress, &url, check).await) })
        .buffer_unordered(THUMBNAIL_FETCHES)
        .take_until(tokio::time::sleep(THUMBNAILS_WITHIN))
        .collect()
        .await;
    for (index, copy) in fetched {
        let copy = match copy {
            Ok(copy) => copy,
            Err(error) => {
                tracing::debug!(%error, "web search: a thumbnail was left out");
                continue;
            }
        };
        // The bytes first, then the row: a row without them would be drawn
        // as a broken picture.
        let id = uuid::Uuid::new_v4().to_string();
        if !super::persistence::write_attachment_bytes(state, &turn.session_id, &id, &copy.bytes).await {
            continue;
        }
        let name = format!("{}{}.webp", super::chat_files::SEARCH_THUMBNAIL_PREFIX, index + 1);
        let filed = state
            .ai_chat_store
            .append_attachment_with_id(&id, &turn.assistant_message_id, "image", &name, copy.mime, copy.bytes.len() as i64);
        match (filed, images.get_mut(index).and_then(Value::as_object_mut)) {
            (Ok(_), Some(image)) => {
                image.insert("thumbnail_id".to_string(), Value::String(id));
            }
            (Ok(_), None) => {}
            (Err(error), _) => tracing::warn!(%error, "web search: a thumbnail could not be filed"),
        }
    }
}

/// One thumbnail, as the chat's own small copy.
async fn fetch_thumbnail(
    egress: &crate::common::http::EgressClient,
    raw: &str,
    check: super::http_request::UrlCheck,
) -> Result<super::image_copy::ImageCopy, String> {
    let mut url = check(raw)?;
    for _ in 0..=THUMBNAIL_REDIRECTS {
        let response = egress
            .client()
            .get(url.clone())
            .timeout(THUMBNAIL_TIMEOUT)
            .header(reqwest::header::USER_AGENT, searxng_user_agent())
            .header(reqwest::header::ACCEPT, "image/webp,image/png,image/jpeg,image/gif")
            .send()
            .await
            .map_err(|error| format!("the thumbnail could not be fetched: {error}"))?;
        if let Some(next) = super::http_request::redirect_target(response.status(), response.headers(), &url) {
            url = check(next.as_str())?;
            continue;
        }
        if !response.status().is_success() {
            return Err(format!("the thumbnail answered HTTP {}", response.status()));
        }
        let body = crate::common::http::read_capped(response, THUMBNAIL_MAX_BYTES).await?;
        if body.truncated {
            return Err("the thumbnail is too large".to_string());
        }
        let coder = super::image_copy::sniffed_coder(&body.bytes).ok_or("the thumbnail is not a JPEG, PNG, GIF or WebP")?;
        return super::image_copy::thumbnail_from_bytes(body.bytes, coder).await;
    }
    Err("the thumbnail redirects too many times".to_string())
}

/// The most of SearXNG's answer that is read: a page of results is some tens
/// of kilobytes, and a service that does not end its body cannot fill the
/// backend's memory (open-research-priority-fixes-2026-10-26.md).
const SEARXNG_RESPONSE_MAX_BYTES: usize = 4 * 1024 * 1024;

fn searxng_base_url() -> String {
    env_url("SEARXNG_URL", "http://127.0.0.1:8080")
}

fn searxng_timeout() -> Duration {
    let seconds = env_optional_f64("SEARXNG_TIMEOUT_SECONDS")
        .filter(|value| value.is_finite() && *value > 0.0)
        .unwrap_or(20.0);
    Duration::from_secs_f64(seconds)
}

fn searxng_user_agent() -> String {
    env_optional_string("SEARXNG_USER_AGENT")
        .unwrap_or_else(|| "rag-system-searxng-rust/1.0".to_string())
}

fn clean_text(value: &str, limit: usize) -> String {
    let text = html_unescape_basic(&strip_html_tags(value));
    let normalized = normalize_whitespace(&text);
    trim_text(&normalized, limit)
}

fn clean_text_value(value: &Value, limit: usize) -> String {
    match value {
        Value::String(text) => clean_text(text, limit),
        Value::Null => String::new(),
        other => clean_text(&other.to_string(), limit),
    }
}

fn strip_html_tags(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut in_tag = false;
    for ch in value.chars() {
        match ch {
            '<' => {
                in_tag = true;
                out.push(' ');
            }
            '>' => {
                in_tag = false;
                out.push(' ');
            }
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out
}

fn html_unescape_basic(value: &str) -> String {
    value
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&nbsp;", " ")
}

fn normalize_categories(categories: &str) -> String {
    clean_text(categories, 120).replace(' ', "")
}

fn normalize_time_range(value: &str) -> String {
    let value = clean_text(value, 16).to_ascii_lowercase();
    if matches!(value.as_str(), "day" | "month" | "year") {
        value
    } else {
        String::new()
    }
}

fn parse_result(item: &Value) -> Option<Value> {
    let obj = item.as_object()?;
    let engines = engine_text(obj);
    let image_url = field_clean_any(obj, &["img_src", "image_url"], 500);
    let thumbnail_url = field_clean_any(
        obj,
        &["thumbnail", "thumbnail_url", "img_src", "image_url"],
        500,
    );
    Some(json!({
        "title": field_clean_any(obj, &["title", "url"], 160),
        "url": field_clean_any(obj, &["url"], 500),
        "snippet": field_clean_any(obj, &["content", "snippet"], 360),
        "engine": engines,
        "category": field_clean_any(obj, &["category"], 40),
        "published_date": field_clean_any(obj, &["publishedDate", "published_date"], 40),
        "score": obj.get("score").cloned().unwrap_or(Value::Null),
        "image_url": image_url,
        "thumbnail_url": thumbnail_url,
    }))
}

fn parse_image_result(item: &Value) -> Option<Value> {
    let obj = item.as_object()?;
    let image_url = field_clean_any(
        obj,
        &["img_src", "image_url", "thumbnail", "thumbnail_url"],
        500,
    );
    let page_url = field_clean_any(obj, &["url", "page_url"], 500);
    let thumbnail_url = field_clean_any(
        obj,
        &["thumbnail", "thumbnail_url", "img_src", "image_url"],
        500,
    );
    if image_url.is_empty() && thumbnail_url.is_empty() {
        return None;
    }
    let final_image_url = if image_url.is_empty() {
        thumbnail_url.clone()
    } else {
        image_url
    };
    let final_thumbnail_url = if thumbnail_url.is_empty() {
        final_image_url.clone()
    } else {
        thumbnail_url
    };
    Some(json!({
        "title": field_clean_any(obj, &["title", "label", "alt", "url", "page_url", "img_src", "image_url"], 160),
        "page_url": page_url,
        "image_url": final_image_url,
        "thumbnail_url": final_thumbnail_url,
        "engine": engine_text(obj),
        "category": field_clean_any(obj, &["category"], 40),
        "published_date": field_clean_any(obj, &["publishedDate", "published_date"], 40),
        "score": obj.get("score").cloned().unwrap_or(Value::Null),
    }))
}

fn collect_image_results(
    items: &[Value],
    seen_image_urls: &mut HashSet<String>,
    limit: usize,
) -> Vec<Value> {
    let mut image_results = Vec::new();
    for item in items {
        let Some(image_result) = parse_image_result(item) else {
            continue;
        };
        let key = image_result
            .get("thumbnail_url")
            .or_else(|| image_result.get("image_url"))
            .or_else(|| image_result.get("page_url"))
            .or_else(|| image_result.get("title"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        if key.is_empty() || seen_image_urls.contains(&key) {
            continue;
        }
        seen_image_urls.insert(key);
        image_results.push(image_result);
        if image_results.len() >= limit {
            break;
        }
    }
    image_results
}

fn parse_infobox(item: &Value) -> Option<Value> {
    let obj = item.as_object()?;
    let title = field_clean_any(obj, &["label", "title"], 120);
    let content = field_clean_any(obj, &["content", "description"], 220);
    if title.is_empty() && content.is_empty() {
        None
    } else {
        Some(json!({
            "title": title,
            "content": content,
        }))
    }
}

fn engine_text(obj: &Map<String, Value>) -> String {
    if let Some(engines) = obj.get("engines").and_then(Value::as_array) {
        return engines
            .iter()
            .map(|engine| clean_text_value(engine, 40))
            .filter(|engine| !engine.is_empty())
            .collect::<Vec<_>>()
            .join(", ");
    }
    field_clean_any(obj, &["engine"], 40)
}

fn field_clean_any(obj: &Map<String, Value>, keys: &[&str], limit: usize) -> String {
    keys.iter()
        .find_map(|key| {
            let text = clean_text_value(obj.get(*key)?, limit);
            if text.is_empty() {
                None
            } else {
                Some(text)
            }
        })
        .unwrap_or_default()
}

fn searxng_summary(
    query: &str,
    categories: &str,
    language: &str,
    time_range: &str,
    safesearch: i64,
    answers: &[Value],
    corrections: &[Value],
    suggestions: &[Value],
    infoboxes: &[Value],
    top_results: &[Value],
    total_results: usize,
    image_results: &[Value],
    image_result_total: usize,
    unresponsive_engines: &[Value],
) -> String {
    // No "Search URL" line: SEARXNG_URL is an internal address (it can carry
    // credentials or a secret path), and this summary is what the model and
    // an approved card's response get (security-review-fixes-2026-10-12.md SE-76).
    let mut lines = vec![format!("Query: {query}")];

    if !categories.is_empty() {
        lines.push(format!("Categories: {categories}"));
    }
    if !language.is_empty() {
        lines.push(format!("Language: {language}"));
    }
    if !time_range.is_empty() {
        lines.push(format!("Time range: {time_range}"));
    }
    if (0..=2).contains(&safesearch) {
        lines.push(format!("Safesearch: {safesearch}"));
    }

    if !answers.is_empty() {
        lines.push(String::new());
        lines.push("Answer:".to_string());
        for answer in answers {
            lines.push(format!("- {}", answer.as_str().unwrap_or("")));
        }
    }

    if !corrections.is_empty() {
        lines.push(String::new());
        lines.push("Corrections:".to_string());
        for correction in corrections {
            lines.push(format!("- {}", correction.as_str().unwrap_or("")));
        }
    }

    if !suggestions.is_empty() {
        lines.push(String::new());
        lines.push("Suggestions:".to_string());
        for suggestion in suggestions {
            lines.push(format!("- {}", suggestion.as_str().unwrap_or("")));
        }
    }

    if !infoboxes.is_empty() {
        lines.push(String::new());
        lines.push("Infoboxes:".to_string());
        for infobox in infoboxes {
            let title = infobox.get("title").and_then(Value::as_str).unwrap_or("");
            let content = infobox.get("content").and_then(Value::as_str).unwrap_or("");
            if title.is_empty() {
                lines.push(format!("- {content}"));
            } else if content.is_empty() {
                lines.push(format!("- {title}"));
            } else {
                lines.push(format!("- {title}: {content}"));
            }
        }
    }

    lines.push(String::new());
    if top_results.is_empty() {
        lines.push("No results found.".to_string());
    } else {
        lines.push(format!(
            "Top results ({} shown / {total_results} total):",
            top_results.len()
        ));
        for (index, result) in top_results.iter().enumerate() {
            let title = result
                .get("title")
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty())
                .or_else(|| result.get("url").and_then(Value::as_str))
                .unwrap_or("Untitled result");
            lines.push(format!("{}. {title}", index + 1));
            if let Some(url) = result
                .get("url")
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty())
            {
                lines.push(format!("   URL: {url}"));
            }
            if let Some(snippet) = result
                .get("snippet")
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty())
            {
                lines.push(format!("   Snippet: {snippet}"));
            }
            let mut meta_parts = Vec::new();
            if let Some(engine) = result
                .get("engine")
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty())
            {
                meta_parts.push(format!("engine={engine}"));
            }
            if let Some(category) = result
                .get("category")
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty())
            {
                meta_parts.push(format!("category={category}"));
            }
            if let Some(published) = result
                .get("published_date")
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty())
            {
                meta_parts.push(format!("published={published}"));
            }
            if !meta_parts.is_empty() {
                lines.push(format!("   {}", meta_parts.join(" | ")));
            }
        }
    }

    if !image_results.is_empty() {
        lines.push(String::new());
        if image_result_total > 0 {
            lines.push(format!(
                "Image results ({} shown / {image_result_total} total):",
                image_results.len()
            ));
        } else {
            lines.push(format!("Image results ({} shown):", image_results.len()));
        }
        for (index, image) in image_results.iter().take(3).enumerate() {
            let title = image
                .get("title")
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty())
                .or_else(|| image.get("page_url").and_then(Value::as_str))
                .or_else(|| image.get("image_url").and_then(Value::as_str))
                .unwrap_or("Untitled image");
            lines.push(format!("{}. {title}", index + 1));
            if let Some(page_url) = image
                .get("page_url")
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty())
            {
                lines.push(format!("   Page: {page_url}"));
            }
        }
    }

    if !unresponsive_engines.is_empty() {
        lines.push(String::new());
        lines.push("Unresponsive engines:".to_string());
        for engine in unresponsive_engines {
            lines.push(format!("- {}", engine.as_str().unwrap_or("")));
        }
    }

    if total_results > 0 {
        lines.push(String::new());
        lines.push(format!("Total results: {total_results}"));
    }

    lines.join("\n").trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A SearXNG that answers every search with one result, on an ephemeral
    /// port. It serves under `/hidden/search`, the path the test puts in
    /// SEARXNG_URL.
    async fn searxng_stub() -> String {
        let app = axum::Router::new().route(
            "/hidden/search",
            axum::routing::get(|| async {
                axum::Json(json!({"results": [{
                    "title": "公開ページ",
                    "url": "https://example.com/page",
                    "content": "本文"
                }]}))
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        address.to_string()
    }

    /// SE-76: a successful search wrote "Search URL: <SEARXNG_URL>/search"
    /// into its summary, and the same value into its structured results. The
    /// summary is the tool message the model gets (and its provider), and,
    /// for an approved card, the context in the response a non-admin user
    /// receives. An admin who put credentials, a secret path or an internal
    /// host name in SEARXNG_URL had it handed to every user and the model,
    /// where SR-24 and SC-50 keep it from them.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_successful_search_does_not_hand_out_the_searxng_address() {
        let _env = SEARXNG_ENV_TEST_LOCK.lock().await;
        let address = searxng_stub().await;
        crate::common::env::set_for_test(
            "SEARXNG_URL",
            Some(&format!("http://u:p@{address}/hidden")),
        );
        let state = crate::api::test_support::test_chat();
        let args = json!({"query": "q"});
        let result = run_web_search(&state, &args, "call-1", 0, None).await;
        let card = crate::ai_chat::approval::execute_web_search_operation(
            &state,
            &json!({"kind": "web_search", "arguments": {"tool": "web_search", "arguments": args}}),
        )
        .await;
        crate::common::env::set_for_test("SEARXNG_URL", None);

        let result = result.unwrap();
        assert!(result.content.contains("https://example.com/page"), "{}", result.content);
        let message = crate::ai_chat::prompt::tool_result_message(&result, &ChatSessionState::default());
        let card = card.unwrap();
        for (what, text) in [
            ("content", result.content.clone()),
            ("tool message", message.to_string()),
            ("raw", result.raw.clone().unwrap().to_string()),
            ("operation_result", result.operation_result.clone().unwrap().to_string()),
            ("card response", card.to_string()),
        ] {
            for secret in ["u:p@", "/hidden", "127.0.0.1", "Search URL", "search_url"] {
                assert!(!text.contains(secret), "{what} has {secret}: {text}");
            }
        }
    }

    /// chat-ui-feedback-2026-10-29.md U7: a thumbnail is fetched (following
    /// a redirect), made again as WebP and filed under the turn's message;
    /// one that is not a picture, or has no URL, gets no `thumbnail_id`.
    #[tokio::test]
    async fn the_thumbnails_are_fetched_made_again_and_filed() {
        use axum::routing::get;
        if !crate::common::imagemagick::PROGRAMS.iter().any(|program| crate::common::converter::installed(program)) {
            crate::common::converter::skipped("ImageMagick is not installed");
            return;
        }
        let png = {
            let mut out = std::io::Cursor::new(Vec::new());
            image::DynamicImage::new_rgb8(640, 480).write_to(&mut out, image::ImageFormat::Png).unwrap();
            out.into_inner()
        };
        let app = axum::Router::new()
            .route("/a.png", get(move || async move { ([("Content-Type", "text/html")], png) }))
            .route("/r", get(|| async { (axum::http::StatusCode::FOUND, [("Location", "/a.png")]) }))
            .route("/x", get(|| async { ([("Content-Type", "image/png")], "<html>not a picture</html>") }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let base = format!("http://{address}");

        let (state, _pool) = crate::api::test_support::test_chat_with_pool();
        let session = state.ai_chat_store.create_session(1000, None, None).unwrap();
        let (assistant, _) = state
            .ai_chat_store
            .append_message(&session.id, 1000, crate::stores::ai_chat_store::MessageRole::Assistant, "", None, crate::stores::ai_chat_store::MessageStatus::Streaming, false)
            .unwrap();
        let turn = TurnRecord { session_id: session.id.clone(), assistant_message_id: assistant, user_seq: 1, appending: false, auto_title: None };
        let egress = state
            .clients
            .egress_with(crate::common::egress_proxy::EgressPolicy::custom(vec![address.port()], |ip| ip.is_loopback()))
            .await
            .unwrap();
        fn any_url(raw: &str) -> Result<url::Url, String> {
            url::Url::parse(raw).map_err(|error| error.to_string())
        }
        let mut images = vec![
            json!({"title": "a", "thumbnail_url": format!("{base}/a.png")}),
            json!({"title": "moved", "image_url": format!("{base}/r"), "thumbnail_url": ""}),
            json!({"title": "html", "thumbnail_url": format!("{base}/x")}),
            json!({"title": "none"}),
        ];
        attach_thumbnails(&state, &turn, &mut images, &egress, any_url).await;

        for image in &images[..2] {
            let id = image["thumbnail_id"].as_str().unwrap_or_else(|| panic!("{image}"));
            let (session_id, row) = state.ai_chat_store.get_attachment(id, 1000).unwrap().unwrap();
            assert_eq!((row.kind.as_str(), row.mime.as_str()), ("image", "image/webp"));
            let path = state.storage.ai_chat_attachment_paths(&session_id, &row.id).into_iter().find(|path| path.exists()).unwrap();
            let bytes = std::fs::read(path).unwrap();
            assert_eq!(super::super::image_copy::sniffed_coder(&bytes), Some("webp"));
            let size = image::ImageReader::new(std::io::Cursor::new(&bytes)).with_guessed_format().unwrap().into_dimensions().unwrap();
            assert_eq!(size, (320, 240));
        }
        assert!(images[2].get("thumbnail_id").is_none(), "{}", images[2]);
        assert!(images[3].get("thumbnail_id").is_none());
    }
}
