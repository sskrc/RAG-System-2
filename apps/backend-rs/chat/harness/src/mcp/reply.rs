//! The text of an MCP result: what the model reads of the content, the
//! structured content and the pictures, and a reply made into the call's result.

use super::*;

pub fn mcp_structured_content(raw: &Value, structured: Option<Map<String, Value>>) -> Option<Value> {
    structured.map(Value::Object).or_else(|| {
        raw.get("structuredContent")
            .or_else(|| raw.get("structured_content"))
            .and_then(Value::as_object)
            .cloned()
            .map(Value::Object)
    })
}

pub fn mcp_tool_content(content_parts: &[String], structured: Option<&Value>, raw: &Value) -> String {
    let content = content_parts.join("\n").trim().to_string();
    if !content.is_empty() {
        return content;
    }
    if let Some(summary) = structured
        .and_then(|value| value.get("summary"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
    {
        return summary.to_string();
    }
    if let Some(structured) = structured {
        if !structured.is_null() {
            return serde_json::to_string_pretty(structured)
                .unwrap_or_else(|_| "MCP tool completed.".to_string());
        }
    }
    serde_json::to_string_pretty(raw).unwrap_or_else(|_| "MCP tool completed.".to_string())
}

pub fn mcp_clean_text(value: Option<&Value>, limit: usize) -> String {
    let Some(value) = value else {
        return String::new();
    };
    let text = match value {
        Value::String(text) => text.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    };
    trim_text(&normalize_whitespace(&text), limit)
}

pub fn mcp_field_any(obj: &Map<String, Value>, keys: &[&str], limit: usize) -> String {
    keys.iter()
        .find_map(|key| {
            let text = mcp_clean_text(obj.get(*key), limit);
            if text.is_empty() {
                None
            } else {
                Some(text)
            }
        })
        .unwrap_or_default()
}

pub fn mcp_visible_images(structured: Option<&Value>) -> Vec<Value> {
    let Some(images) = structured
        .and_then(|value| value.get("images"))
        .and_then(Value::as_array)
    else {
        return Vec::new();
    };

    let mut visible = Vec::new();
    let mut seen = HashSet::new();
    for image in images {
        let Some(obj) = image.as_object() else {
            continue;
        };
        let image_url = mcp_field_any(
            obj,
            &["image_url", "img_src", "thumbnail_url", "thumbnail"],
            500,
        );
        let thumbnail_url = mcp_field_any(obj, &["thumbnail_url", "thumbnail"], 500);
        let page_url = mcp_field_any(obj, &["page_url", "url"], 500);
        if image_url.is_empty() && thumbnail_url.is_empty() {
            continue;
        }

        let key = if !image_url.is_empty() {
            image_url.clone()
        } else if !thumbnail_url.is_empty() {
            thumbnail_url.clone()
        } else {
            page_url.clone()
        };
        if !seen.insert(key) {
            continue;
        }

        let final_image_url = if image_url.is_empty() {
            thumbnail_url.clone()
        } else {
            image_url.clone()
        };
        let final_thumbnail_url = if thumbnail_url.is_empty() {
            final_image_url.clone()
        } else {
            thumbnail_url
        };
        let mut item = Map::new();
        item.insert(
            "title".to_string(),
            Value::String(mcp_field_any(obj, &["title", "label"], 160)),
        );
        item.insert("image_url".to_string(), Value::String(final_image_url));
        item.insert(
            "thumbnail_url".to_string(),
            Value::String(final_thumbnail_url),
        );
        if !page_url.is_empty() {
            item.insert("page_url".to_string(), Value::String(page_url));
        }
        let engine = mcp_field_any(obj, &["engine"], 40);
        if !engine.is_empty() {
            item.insert("engine".to_string(), Value::String(engine));
        }
        let category = mcp_field_any(obj, &["category"], 40);
        if !category.is_empty() {
            item.insert("category".to_string(), Value::String(category));
        }
        visible.push(Value::Object(item));
        if visible.len() >= 12 {
            break;
        }
    }
    visible
}

/// The call's result for the model, and the pictures and sounds in it.
pub fn result_of_reply(mapping: &McpToolMapping, reply: McpReply) -> (ToolResult, Vec<McpMedia>) {
    let operation = |content: &str| {
        json!({
            "operation": "mcp_call",
            "mcp": {
                "server": mapping.server,
                "tool": mapping.tool,
                "kind": mapping.kind,
            },
            "content": content,
        })
    };
    let fresh_id = || Uuid::new_v4().simple().to_string();
    match reply {
        McpReply::Tool(tool_result) => {
            let mut raw = serde_json::to_value(&tool_result).unwrap_or_else(|_| json!({}));
            let structured = mcp_structured_content(&raw, tool_result.structured_content.clone());
            let mut content_parts = Vec::new();
            let mut media = Vec::new();
            for item in tool_result.content.iter() {
                if let Ok(text) = item.as_text_content() {
                    content_parts.push(text.text.clone());
                } else if let Ok(image) = item.as_image_content() {
                    media.push(McpMedia { sound: false, mime: image.mime_type.clone(), data: image.data.clone() });
                } else if let Ok(audio) = item.as_audio_content() {
                    media.push(McpMedia { sound: true, mime: audio.mime_type.clone(), data: audio.data.clone() });
                }
            }
            // The bytes go to the conversation's files, not into the raw
            // result that the trace and the card keep.
            strip_media_data(&mut raw);
            let content = if content_parts.is_empty() && !media.is_empty() {
                String::new()
            } else {
                mcp_tool_content(&content_parts, structured.as_ref(), &raw)
            };
            let is_error = tool_result.is_error.unwrap_or(false);
            let mut result = if is_error {
                let mut error = ToolResult::err(&mapping.tool, &fresh_id(), 0, content.clone());
                error.detail = Some(format!("MCP server={} tool={}", mapping.server, mapping.tool));
                error
            } else {
                ToolResult::ok(&mapping.tool, &fresh_id(), 0, content.clone())
            };
            result.images = mcp_visible_images(structured.as_ref());
            result.raw = Some(raw.clone());
            result.operation_result = Some(json!({
                "operation": "mcp_call",
                "mcp": {
                    "server": mapping.server,
                    "tool": mapping.tool,
                    "kind": mapping.kind,
                    "structured_content": structured,
                },
                "content": content,
                "raw": raw,
            }));
            (result, media)
        }
        McpReply::Resource(resource) => {
            let text = serde_json::to_string_pretty(&resource).unwrap_or_else(|_| "resource read".to_string());
            let mut result = ToolResult::ok(&mapping.tool, &fresh_id(), 0, text.clone());
            result.raw = Some(serde_json::to_value(&resource).unwrap_or_else(|_| json!({})));
            result.operation_result = Some(operation(&text));
            (result, Vec::new())
        }
        McpReply::Prompt(prompt) => {
            let text = serde_json::to_string_pretty(&prompt).unwrap_or_else(|_| "prompt get".to_string());
            let mut result = ToolResult::ok(&mapping.tool, &fresh_id(), 0, text.clone());
            result.raw = Some(serde_json::to_value(&prompt).unwrap_or_else(|_| json!({})));
            result.operation_result = Some(operation(&text));
            (result, Vec::new())
        }
        McpReply::Resources(resources) => {
            let text = serde_json::to_string_pretty(&resources).unwrap_or_else(|_| "resource list".to_string());
            (ToolResult::ok(&mapping.tool, &fresh_id(), 0, text), Vec::new())
        }
        McpReply::Prompts(prompts) => {
            let text = serde_json::to_string_pretty(&prompts).unwrap_or_else(|_| "prompt list".to_string());
            (ToolResult::ok(&mapping.tool, &fresh_id(), 0, text), Vec::new())
        }
        McpReply::Nothing => (ToolResult::ok(&mapping.tool, &fresh_id(), 0, "MCP operation executed.".to_string()), Vec::new()),
    }
}

/// The files a result put in the conversation, as its card lists them.
pub fn generated_of(result: &ToolResult) -> Vec<Value> {
    match &result.payload {
        ToolPayload::Generated(payload) => payload.generated.clone(),
        _ => Vec::new(),
    }
}
