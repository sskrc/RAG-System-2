//! What `design_create` and `design_update` show the model of the page they
//! made (design-capture-for-model-2026-12-01.md): pictures of the design as
//! the user sees it on the design area, so the model checks its work in the
//! call's own result instead of opening the page in the conversation's browser.
//!
//! The pictures are the app's (`DesignViews`): its browser draws the copy the
//! screen makes of the page, without its scripts. The conversation's pictures
//! the page names (`chat:<id>`) are put in first, as the design area puts them
//! in (`designImages.ts`, `useDesignPictures.ts`). A design that could not be
//! drawn is made all the same: the model is told why it sees no picture.

use super::*;

/// Where a page names a picture of the conversation: the rule of `designImages.ts`.
static PICTURE_REF: std::sync::LazyLock<regex::Regex> =
    std::sync::LazyLock::new(|| regex::Regex::new(r#"(?i)(src\s*=\s*["']?|url\(\s*["']?)chat:([A-Za-z0-9_-]{1,80})"#).expect("the rule is a regex"));
/// The most pictures a page has put in, and the most one may be (the design area's).
const MAX_PICTURES: usize = 24;
const MAX_PICTURE_BYTES: u64 = 8 * 1024 * 1024;
/// The most the pictures put in may be in all: the page goes to the browser and back.
const MAX_PUT_IN_BYTES: usize = 12 * 1024 * 1024;

/// What the bytes are, from how they start: only pictures are put in (`pictureType`).
fn picture_type(bytes: &[u8]) -> Option<&'static str> {
    let starts = |head: &[u8]| bytes.starts_with(head);
    if starts(&[0x89, 0x50, 0x4e, 0x47]) {
        Some("image/png")
    } else if starts(&[0xff, 0xd8, 0xff]) {
        Some("image/jpeg")
    } else if starts(b"GIF8") {
        Some("image/gif")
    } else if starts(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Some("image/webp")
    } else if bytes.get(4..11) == Some(b"ftypavi") {
        Some("image/avif")
    } else {
        None
    }
}

/// The ids of the pictures `html` names, once each, in their order.
fn picture_ids(html: &str) -> Vec<String> {
    let mut ids: Vec<String> = Vec::new();
    for found in PICTURE_REF.captures_iter(html) {
        let id = found[2].to_string();
        if !ids.contains(&id) {
            ids.push(id);
            if ids.len() >= MAX_PICTURES {
                break;
            }
        }
    }
    ids
}

/// `html` with each picture of `pictures` (id, `data:` URL) in place of its
/// `chat:<id>`; one not among them is left as it is (and draws nothing).
fn put_in(html: &str, pictures: &HashMap<String, String>) -> String {
    if pictures.is_empty() {
        return html.to_string();
    }
    PICTURE_REF
        .replace_all(html, |found: &regex::Captures<'_>| match pictures.get(&found[2]) {
            Some(url) => format!("{}{url}", &found[1]),
            None => found[0].to_string(),
        })
        .into_owned()
}

/// The page with the conversation's pictures it names put in as `data:` URLs,
/// and how many of them could not be (not found, not a picture, too large).
async fn with_pictures(state: &ChatContext, uid: u32, session: &str, html: &str) -> (String, usize) {
    let ids = picture_ids(html);
    let mut pictures = HashMap::new();
    let (mut put, mut missed) = (0usize, 0usize);
    for id in ids {
        let bytes = match state.chat_files.find_in(uid, Some(session), &id) {
            Ok(Some((owner, row))) if row.size >= 0 && (row.size as u64) <= MAX_PICTURE_BYTES => match state.chat_files.path_of(&owner, &row.id) {
                Some(path) => tokio::fs::read(&path).await.ok(),
                None => None,
            },
            _ => None,
        };
        let url = bytes.and_then(|bytes| picture_type(&bytes).map(|kind| format!("data:{kind};base64,{}", BASE64_STANDARD.encode(&bytes))));
        match url {
            Some(url) if put + url.len() <= MAX_PUT_IN_BYTES => {
                put += url.len();
                pictures.insert(id, url);
            }
            _ => missed += 1,
        }
    }
    (put_in(html, &pictures), missed)
}

/// What the model is shown of the design `html` it made in `turn`: the
/// pictures (base64 copies, for `ToolResult::llm_images`) and the words that
/// say what they are, or why there are none.
pub async fn design_view(state: &ChatContext, uid: u32, turn: &TurnRecord, html: &str) -> (Vec<String>, String) {
    let (html, missed) = with_pictures(state, uid, &turn.session_id, html).await;
    let shots = match state.designs.draw(uid, &html).await {
        Ok(shots) if !shots.pictures.is_empty() => shots,
        Ok(_) => return (Vec::new(), "デザイン領域の絵は撮れませんでした (描くものがありませんでした)。".to_string()),
        Err(why) => return (Vec::new(), format!("デザイン領域の絵は撮れませんでした ({why})。見た目は確かめられていません。")),
    };
    let mut images = Vec::new();
    let mut dropped = 0usize;
    for png in shots.pictures {
        match state.images.copy_bytes(png, "image/png").await {
            Ok(copy) if copy.bytes.len() <= state.chat.deployment.direct_image_max_bytes() => images.push(BASE64_STANDARD.encode(&copy.bytes)),
            Ok(_) => dropped += 1,
            Err(error) => {
                tracing::warn!(%error, "design_view: a picture of the design was not given to the model");
                dropped += 1;
            }
        }
    }
    if images.is_empty() {
        return (Vec::new(), "デザイン領域の絵は撮れましたが、モデルに渡せる画像にできませんでした。見た目は確かめられていません。".to_string());
    }
    let mut words = format!(
        "デザイン領域が描くとおり (スクリプトは動かさずに) 撮った絵を {} 枚、この tool 結果に添付しました ({})。重なり・はみ出し・文字の切れ・読みにくい色が無いか見て、あれば design_update で直してから答えてください。",
        images.len(),
        shots.shown
    );
    if dropped > 0 {
        words.push_str(&format!(" ({dropped} 枚は画像にできず、渡していません。)"));
    }
    if missed > 0 {
        words.push_str(&format!(" (ページが chat:<id> で使う画像のうち {missed} 件は見つからないか大きすぎて、絵に入っていません。)"));
    }
    (images, words)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_pictures_a_page_names_are_found_as_the_design_area_finds_them() {
        let html = r#"<img src="chat:file_a"><div style="background:url('chat:file_b')"></div><img SRC=chat:file_a><p>chat:file_c</p>"#;
        assert_eq!(picture_ids(html), ["file_a", "file_b"]);
        let pictures = HashMap::from([("file_a".to_string(), "data:image/png;base64,QQ==".to_string())]);
        assert_eq!(put_in(html, &pictures), r#"<img src="data:image/png;base64,QQ=="><div style="background:url('chat:file_b')"></div><img SRC=data:image/png;base64,QQ==><p>chat:file_c</p>"#);
    }

    #[test]
    fn only_pictures_are_put_in() {
        assert_eq!(picture_type(b"\x89PNG\r\n\x1a\n"), Some("image/png"));
        assert_eq!(picture_type(b"\xff\xd8\xff\xe0"), Some("image/jpeg"));
        assert_eq!(picture_type(b"RIFF\0\0\0\0WEBPVP8 "), Some("image/webp"));
        assert_eq!(picture_type(b"\0\0\0\x1cftypavif"), Some("image/avif"));
        assert_eq!(picture_type(b"<svg onload=x>"), None);
    }
}
