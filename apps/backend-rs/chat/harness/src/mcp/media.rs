//! Pictures and sounds in a result: filed in the conversation as its files, and
//! taken out of the text the model reads.

use super::*;

/// How many pictures and sounds of one result are taken, and how large one
/// may be (decoded).
pub const MCP_MEDIA_FILES: usize = 8;

pub const MCP_MEDIA_MAX_BYTES: usize = 32 * 1024 * 1024;

/// The base64 of a result's `data` with the bytes taken out: the raw result
/// goes into the trace and the card, which are not for megabytes.
pub fn strip_media_data(raw: &mut Value) {
    let Some(items) = raw.get_mut("content").and_then(Value::as_array_mut) else {
        return;
    };
    for item in items {
        let kind = item.get("type").and_then(Value::as_str).unwrap_or("");
        if !matches!(kind, "image" | "audio") {
            continue;
        }
        if let Some(object) = item.as_object_mut() {
            let length = object.get("data").and_then(Value::as_str).map(str::len).unwrap_or(0);
            object.insert("data".to_string(), Value::String(format!("[{length} characters of base64 left out]")));
        }
    }
}

/// The type of a sound by its first bytes, whatever the server called it: the
/// stored file is served to the browser as this.
pub fn sniff_audio(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    match bytes {
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'A', b'V', b'E', ..] => Some(("audio/wav", "wav")),
        [b'O', b'g', b'g', b'S', ..] => Some(("audio/ogg", "ogg")),
        [b'f', b'L', b'a', b'C', ..] => Some(("audio/flac", "flac")),
        [b'I', b'D', b'3', ..] => Some(("audio/mpeg", "mp3")),
        [0x1A, 0x45, 0xDF, 0xA3, ..] => Some(("audio/webm", "webm")),
        [_, _, _, _, b'f', b't', b'y', b'p', ..] => Some(("audio/mp4", "m4a")),
        // An MPEG audio frame (layer III) or an ADTS one (layer 0).
        [0xFF, second, ..] if second & 0xE0 == 0xE0 => match (second >> 1) & 3 {
            1 => Some(("audio/mpeg", "mp3")),
            0 => Some(("audio/aac", "aac")),
            _ => None,
        },
        _ => None,
    }
}

/// A result's pictures and sounds, taken into the conversation. A picture is
/// not kept as the server sent it: what is filed, and what the model sees, is
/// the copy a converter made (`image_copy`, SC-25). A sound is filed under
/// the type its bytes say, if they say one of the known; the model is told
/// of it, and not given it.
pub async fn file_media(sink: Option<&McpSink<'_>>, media: Vec<McpMedia>) -> FiledMedia {
    let mut filed = FiledMedia::default();
    if media.is_empty() {
        return filed;
    }
    let Some(sink) = sink else {
        filed.notes.push(format!("(画像・音声 {} 件は、ここでは取り込めません)", media.len()));
        return filed;
    };
    let shows_images = sink.state.chat.deployment.direct_image_input()
        && match sink.models {
            Some(models) => turn_takes_images(sink.state, models).await,
            None => false,
        };
    let total = media.len();
    // Numbered by kind: the first picture and the first sound are each 1.
    let (mut pictures, mut sounds) = (0, 0);
    for item in media.into_iter().take(MCP_MEDIA_FILES) {
        let counter = if item.sound { &mut sounds } else { &mut pictures };
        *counter += 1;
        let number = *counter;
        let what = if item.sound { "音声" } else { "画像" };
        if item.data.len() > MCP_MEDIA_MAX_BYTES / 3 * 4 + 4 {
            filed.notes.push(format!("({what} {number} は大きすぎるので取り込みませんでした)"));
            continue;
        }
        let Ok(bytes) = BASE64_STANDARD.decode(item.data.trim()) else {
            filed.notes.push(format!("({what} {number} は base64 として読めないので取り込みませんでした)"));
            continue;
        };
        if item.sound {
            let Some((mime, extension)) = sniff_audio(&bytes) else {
                filed.notes.push(format!("(音声 {number} ({}) は対応する形式ではないので取り込みませんでした)", item.mime));
                continue;
            };
            let name = format!("mcp-audio-{number}.{extension}");
            match keep(sink, "document", &name, mime, &bytes).await {
                Some(file) => {
                    let reference = super::ports::reference(file["id"].as_str().unwrap_or(""));
                    let hint = sink.state.own.prompt().filed_sound_hint.replace("{reference}", &reference);
                    filed.notes.push(format!(
                        "音声 {name} ({mime}、{} bytes) をチャット欄に出しました ({reference})。音声の中身はモデルには渡していません。{hint}",
                        bytes.len(),
                    ));
                    filed.generated.push(file);
                }
                None => filed.notes.push(format!("(音声 {number} は会話に置けませんでした)")),
            }
            continue;
        }
        let declared = super::ports::sniffed_coder(&bytes)
            .map(|coder| format!("image/{coder}"))
            .unwrap_or_else(|| item.mime.clone());
        let copy = match sink.state.images.copy_bytes(bytes, &declared).await {
            Ok(copy) if copy.bytes.len() <= sink.state.chat.deployment.direct_image_max_bytes() => copy,
            Ok(_) => {
                filed.notes.push(format!("(画像 {number} は変換しても大きすぎるので取り込みませんでした)"));
                continue;
            }
            Err(error) => {
                tracing::warn!(%error, "an MCP picture was not taken");
                filed.notes.push(format!("(画像 {number} は変換できなかったので取り込みませんでした)"));
                continue;
            }
        };
        let name = format!("mcp-image-{number}.jpg");
        if let Some(file) = keep(sink, "image", &name, copy.mime, &copy.bytes).await {
            filed.notes.push(format!(
                "画像 {name} をチャット欄に出しました ({})。",
                super::ports::reference(file["id"].as_str().unwrap_or(""))
            ));
            filed.generated.push(file);
        }
        if shows_images {
            filed.llm_images.push(BASE64_STANDARD.encode(&copy.bytes));
        }
    }
    if total > MCP_MEDIA_FILES {
        filed.notes.push(format!("(画像・音声は {MCP_MEDIA_FILES} 件までなので、残りの {} 件は取り込みませんでした)", total - MCP_MEDIA_FILES));
    }
    if !filed.llm_images.is_empty() {
        filed.notes.push(format!(
            "画像 {} 枚は縮小したコピーをこの結果に直接添付しました。添付画像を自分の目で確認してください。座標や大きさは元の画像のものではないので、言うときは比率で言ってください。",
            filed.llm_images.len()
        ));
    } else if filed.generated.iter().any(|file| file["kind"] == "image") {
        filed.notes.push(sink.state.own.prompt().filed_image_hint);
    }
    filed
}

/// A file put under the message, the bytes first and then the row (a row
/// whose bytes did not land is drawn as a broken picture). `None` when there
/// is no message to put it under or it did not land.
pub async fn keep(sink: &McpSink<'_>, kind: &str, name: &str, mime: &str, bytes: &[u8]) -> Option<Value> {
    let file_to = sink.file_to?;
    let id = tool_file_id();
    if !sink.state.chat_files.write_bytes(&file_to.session_id, &id, bytes).await {
        return None;
    }
    match sink.state.chat_files.append(&file_to.message_id, Some(&id), kind, name, mime, bytes.len() as i64) {
        Ok(_) => Some(json!({ "id": id, "name": name, "mime": mime, "size": bytes.len(), "kind": kind })),
        Err(error) => {
            tracing::warn!(%error, "an MCP file could not be filed");
            None
        }
    }
}
