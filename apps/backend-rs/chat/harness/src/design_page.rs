//! The design tools' pages (design-workspace-2026-11-23.md,
//! chat-design-memory-schedule-2026-11-23.md I3): `design_create` makes one,
//! `design_update` a new version of one, `design_run_script` runs a script in one once.
//!
//! The model writes one HTML document, its scripts and styles inline. The page is
//! kept in the conversation and nowhere else: filed as an attachment of the
//! turn's message (the trace holds only its id, title and size, as with
//! `run_code`'s figures), so it survives a reload and goes with the
//! conversation. It is never served to be opened as a page: the attachment
//! endpoint sends anything that is not an image, audio or video as a
//! download.
//!
//! The screen's design area runs it in `/simulation-frame.html`, a sandbox without
//! `allow-same-origin` inside a host page that keeps the frame from being sent anywhere
//! (`SIMULATION_FRAME_CONTENT_SECURITY_POLICY`), and draws a copy without its scripts to
//! comment on, type over, tweak and export (design-scripts-run-2026-12-09.md).
//!
//! The tools `create_simulation` and `update_simulation` made pages of this kind that ran only
//! when the user pressed a button; they are gone (chat-simulation-tool-removed-2026-12-11.md):
//! a design does what they did. The pages they made in old conversations are still drawn,
//! and still not run until asked (the screen's `simulationPages.ts`).

use super::*;

/// The design tools (chat-design-memory-schedule-2026-11-23.md I3): a page the screen puts
/// on its design area beside the conversation as it comes.
pub const DESIGN_TOOL: &str = "design_create";
pub const UPDATE_DESIGN_TOOL: &str = "design_update";
/// A script run once in a design as the design area shows it (design-scripts-run-2026-12-09.md D7).
pub const DESIGN_SCRIPT_TOOL: &str = "design_run_script";
/// A slide deck of the conversation made a new design (pptx-into-design-2026-12-11.md).
pub const DESIGN_IMPORT_TOOL: &str = "design_import";
/// The decks `design_import` takes: the app's converters read them (`DesignImports`).
pub const DECK_EXTENSIONS: [&str; 8] = ["pptx", "ppsx", "potx", "pptm", "potm", "ppt", "pps", "odp"];
/// The most of the outline of an imported design the model is told in the call's result.
const OUTLINE_MAX_BYTES: usize = 4 * 1024;
/// What a slide's picture's id may take in the page beyond its marker (`chat:{{bg:<n>}}`).
const PICTURE_ID_ROOM: usize = 64;

/// The most a page may be as the model writes it (the frame takes more: the conversation's
/// pictures are put in as `data:`, sandboxMessage.ts `SANDBOX_DOCUMENT_MAX_CHARS`).
pub const PAGE_MAX_BYTES: usize = 200 * 1024;
pub const TITLE_MAX_CHARS: usize = 80;

/// A note for the model about what the frame will refuse (html-external-scripts-2026-12-11.md):
/// it loads the scripts, styles, fonts and pictures of `https:` addresses, and nothing else from
/// outside the page: an address of plain `http:` or without a scheme (`//`), and a connection of
/// the page's own (`fetch`, XHR, a socket).
pub fn external_use_note(html: &str) -> Option<&'static str> {
    let lower = html.to_ascii_lowercase();
    let not_https = ["src=\"http:", "src='http:", "src=http:", "href=\"http:", "href='http:", "url(http:", "url(\"http:", "url('http:", "src=\"//", "src='//", "href=\"//", "href='//", "url(//", "url(\"//", "url('//"]
        .iter()
        .any(|needle| lower.contains(needle));
    let connects = ["fetch(", "xmlhttprequest", "websocket(", "eventsource(", "sendbeacon("].iter().any(|needle| lower.contains(needle));
    match (not_https, connects) {
        (false, false) => None,
        (true, false) => Some("注意: このページには https: でない外のアドレス (http: や // で始まるもの) があります。枠が読む外のファイルは https:// のものだけです。https:// から書いてください。"),
        (false, true) => Some("注意: このページには通信 (fetch・XHR・WebSocket など) を使っていそうな箇所があります。枠はそれを止めます (外の https のスクリプト・スタイル・フォント・画像は読めます)。データは HTML の中に書き込んでください。"),
        (true, true) => Some("注意: このページには https: でない外のアドレス (http: や // で始まるもの) と、通信 (fetch・XHR・WebSocket など) を使っていそうな箇所があります。枠が読む外のファイルは https:// のスクリプト・スタイル・フォント・画像だけで、通信は止めます。データは HTML の中に書き込んでください。"),
    }
}

pub fn create_design_tool_definition() -> ToolDef {
    tool_def(
        DESIGN_TOOL,
        "デザイン (画面の試作・LP・ダッシュボード・スライド・ポスター・資料・動く図解やシミュレーション) を 1 つの HTML として作り、チャットの右のデザイン領域に出します。\
         利用者はそこで要素を指してコメントし、文字を直し、つまみで試し、PDF に書き出します。HTML は 200 KB までです。\
         結果には、デザイン領域が描くとおり (スクリプトを動かして) 撮った絵と、ページのコンソールのエラーが付きます。",
        object_schema(
            json!({
                "title": {"type": "string", "description": "デザインの題 (80 字まで)"},
                "html": {"type": "string", "description": "完全な HTML (<!doctype html> から)。CSS は中に書く。https の外のスクリプト・スタイル・Web フォント・画像 (CDN) は読めるが、fetch・WebSocket・http の外のファイルは使えない。200 KB まで"},
            }),
            &["title", "html"],
        ),
    )
}

pub fn update_design_tool_definition() -> ToolDef {
    tool_def(
        UPDATE_DESIGN_TOOL,
        "design_create / design_update で出したデザインを差分編集し、新しい版として出し直します (200 KB まで)。結果には、新しい版をデザイン領域が描くとおり (スクリプトを動かして) 撮った絵と、ページのコンソールのエラーが付きます。",
        object_schema(
            json!({
                "source_id": {"type": "string", "description": "直す版の id (例: file_... または chat:file_...)"},
                "title": {"type": "string", "description": "新しい題 (80 字まで。省略時は元の題)"},
                "edits": {
                    "type": "array",
                    "description": "search / replace の組を順に適用する差分リスト",
                    "items": {
                        "type": "object",
                        "properties": {
                            "search": {"type": "string", "description": "置き換え対象の正確な文字列 (空文字不可)"},
                            "replace": {"type": "string", "description": "置き換え後の文字列"}
                        },
                        "required": ["search", "replace"]
                    }
                }
            }),
            &["source_id", "edits"],
        ),
    )
}

pub fn design_script_tool_definition() -> ToolDef {
    tool_def(
        DESIGN_SCRIPT_TOOL,
        "デザインの版の上で任意の JavaScript を 1 回だけ動かし、その値・ページのコンソール・その後の絵を返します。\
         版は、デザイン領域と同じく (スクリプトを動かし、外との通信を止めて) サーバーのブラウザで開きます。\
         スクリプトのエラーの原因を調べる・ボタンを押した後やタブを切り替えた後の姿を見る・要素の大きさや計算された値を測る、のに使います。\
         何も残りません (呼ぶたびにページを読み込み直します)。デザインを直すのは design_update です。",
        object_schema(
            json!({
                "source_id": {"type": "string", "description": "動かす版の id (例: file_... または chat:file_...)"},
                "script": {"type": "string", "description": "ページで動かす JavaScript (コンソールに打つのと同じ。await を使え、最後の式の値が返る)。10 秒で止まる。64 KB まで"},
            }),
            &["source_id", "script"],
        ),
    )
}

pub fn design_import_tool_definition() -> ToolDef {
    tool_def(
        DESIGN_IMPORT_TOOL,
        "会話のスライド (PowerPoint など) を新しいデザインとして読み込み、デザイン領域に出します。\
         読めるのは pptx・ppsx・potx・pptm・potm・ppt・pps・odp です。スライド 1 枚が紙 1 枚になり、背景はそのスライドの絵 (文字を抜いたもの)、文字は直せるブロック (data-design-id=\"s<スライド>-<図形>\") になります。\
         読み込んだ後の直しは design_update です。一度に読み込めるのは見えるスライド 60 枚までです。",
        object_schema(
            json!({
                "source": {"type": "string", "description": "読み込むスライドのファイル (chat:<id>)"},
                "title": {"type": "string", "description": "デザインの題 (80 字まで。省略時はファイル名)"},
                "slides": {"type": "string", "description": "読み込むスライドの範囲 (例: \"1-20\"、\"5\")。省略時は全部"},
            }),
            &["source"],
        ),
    )
}

/// `slides` as the model writes it (`"3"`, `"1-20"`): the first and the last, from 1.
fn slide_range(text: &str) -> Result<(usize, usize), ToolError> {
    let bad = || ToolError::from(format!("slides '{text}' が読めません (例: \"1-20\" か \"5\")"));
    let number = |part: &str| part.trim().parse::<usize>().ok().filter(|number| *number > 0);
    let (first, last) = match text.split_once(['-', '〜', '~']) {
        Some((first, last)) => (number(first).ok_or_else(bad)?, number(last).ok_or_else(bad)?),
        None => {
            let only = number(text).ok_or_else(bad)?;
            (only, only)
        }
    };
    if last < first {
        return Err(bad());
    }
    Ok((first, last))
}

/// `design_import`: a slide deck of the conversation made a new design, each slide's
/// picture filed in the turn's message, the page filed as `design_create` files one.
pub async fn import_design_impl(state: &ChatContext, uid: u32, call: &ToolCall, step: usize, turn: Option<&TurnRecord>) -> Result<ToolResult, ToolError> {
    let Some(turn_ref) = turn else {
        return Err(ToolError::final_error("この会話は保存されていないので、デザインを出せません"));
    };
    let source = field_str(&call.arguments, "source").unwrap_or("").trim();
    if source.is_empty() {
        return Err("source is required".into());
    }
    let file = ai_host_contract::chat_files::resolve_chat_file(state.chat_files.as_ref(), uid, Some(&turn_ref.session_id), source)?;
    let extension = file.extension();
    if !DECK_EXTENSIONS.contains(&extension.as_str()) {
        return Err(ToolError::from(format!("{} はスライドではありません (読めるのは {} です)", file.name, DECK_EXTENSIONS.join("・"))));
    }
    let slides = field_str(&call.arguments, "slides").map(str::trim).filter(|text| !text.is_empty()).map(slide_range).transpose()?;
    let title = field_str(&call.arguments, "title")
        .map(|text| text.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|text| !text.is_empty())
        .unwrap_or_else(|| file.name.rsplit_once('.').map_or(file.name.as_str(), |(stem, _)| stem).to_string());
    let title = trim_text(&title, TITLE_MAX_CHARS);
    let deck = state.imports.import(&file.path, &extension, &title, slides).await.map_err(|why| ToolError::from(format!("スライドを読み込めませんでした: {why}")))?;
    // Refused before anything is filed: the page with its pictures' ids in it.
    if deck.html.len() + deck.pictures.len() * PICTURE_ID_ROOM > PAGE_MAX_BYTES {
        return Err(ToolError::from(format!(
            "読み込んだページが {} バイトになり、デザインの上限 ({PAGE_MAX_BYTES} バイト) を超えます。slides で範囲を分けて (例: \"1-20\") 読み込んでください",
            deck.html.len()
        )));
    }
    let mut ids = HashMap::new();
    for picture in &deck.pictures {
        let name = format!("slide-{}.{}", picture.slide, if picture.mime == "image/png" { "png" } else { "jpg" });
        let id = state
            .chat_files
            .append(&turn_ref.assistant_message_id, None, "image", &name, picture.mime, picture.bytes.len() as i64)
            .map_err(|_| ToolError::final_error("スライドの絵を保存できませんでした"))?;
        if !state.chat_files.write_bytes(&turn_ref.session_id, &id, &picture.bytes).await {
            return Err(ToolError::final_error("スライドの絵を保存できませんでした"));
        }
        ids.insert(picture.slide, id);
    }
    let html = with_slide_pictures(&deck.html, &ids);
    let mut result = save_page(state, uid, call, step, turn, &title, &html, None).await?;
    let pictures: Vec<&String> = deck.pictures.iter().filter_map(|picture| ids.get(&picture.slide)).collect();
    let page_id = match &mut result.payload {
        ToolPayload::Simulation(payload) => {
            payload.simulation["pictures"] = json!(pictures);
            payload.simulation["id"].as_str().unwrap_or("").to_string()
        }
        _ => String::new(),
    };
    result.content = format!("{}\n{}", imported_words(&deck, file.reference(), &page_id), result.content);
    Ok(result)
}

/// What the model is told of a deck it made a design: the slides taken, the blocks it can
/// edit (an outline cut at [`OUTLINE_MAX_BYTES`]), what stays in the pictures, the hidden
/// slides left out.
fn imported_words(deck: &ImportedDeck, source: String, page_id: &str) -> String {
    let slides: std::collections::BTreeSet<usize> = deck.pictures.iter().map(|picture| picture.slide).collect();
    let mut words = format!("{source} のスライド {} 枚 (全 {} 枚) をデザインに読み込みました。", slides.len(), deck.total);
    words.push_str("紙は data-design-id=\"s<スライド>\"、文字のブロックは class=\"t\" と data-design-id=\"s<スライド>-<図形>\"、背景はスライドの絵 (img.bg) です。\n直せる文字のブロック (スライド / id / 始めの文字):\n");
    let mut written = 0;
    for (index, row) in deck.outline.iter().enumerate() {
        let line = format!("{} / {} / {}\n", row.slide, row.id, row.excerpt);
        if written + line.len() > OUTLINE_MAX_BYTES {
            words.push_str(&format!("…ほか {} 個。残りはデザインの HTML (chat:{page_id}、1 段落 1 行) を読んで確かめてください。\n", deck.outline.len() - index));
            break;
        }
        written += line.len();
        words.push_str(&line);
    }
    if !deck.left_in_pictures.is_empty() {
        let kinds = deck.left_in_pictures.iter().map(|(kind, count)| format!("{kind} {count}")).collect::<Vec<_>>().join("・");
        words.push_str(&format!("背景の絵に残したもの: {kinds}。これらは HTML の要素ではないので、動かしたり消したりできません (上に要素を重ねるか、そのスライドを作り直します)。\n"));
    }
    if !deck.hidden.is_empty() {
        let hidden = deck.hidden.iter().map(usize::to_string).collect::<Vec<_>>().join("・");
        words.push_str(&format!("非表示のスライド ({hidden} 枚目) は読み込んでいません。\n"));
    }
    words
}

/// The page's file name: its title, so a design saved into a folder is found
/// by what it is (design-workspace-2026-11-23.md D4). What a file name cannot
/// hold becomes `-`.
fn page_file_name(title: &str) -> String {
    let cleaned: String = title
        .chars()
        .map(|ch| if ch.is_control() || matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || ch.is_whitespace() { '-' } else { ch })
        .collect();
    let mut name = String::new();
    for part in cleaned.split('-').filter(|part| !part.is_empty()) {
        if !name.is_empty() {
            name.push('-');
        }
        name.push_str(part);
    }
    let name: String = name.chars().take(64).collect();
    let name = name.trim_start_matches('.');
    if name.is_empty() { "design.html".to_string() } else { format!("{name}.html") }
}

/// A page's title, read back from its file's name (`page_file_name`): what was a
/// space is a space again. One with no title of its own has the old default.
fn title_of_file(name: &str) -> String {
    match name.strip_suffix(".html").unwrap_or(name) {
        "" | "design" => "Updated Design".to_string(),
        stem => stem.replace('-', " "),
    }
}

/// Files `html` in the conversation as a version of a design (`source`: the version it was
/// made from), and tells the model what it is as the design area draws it.
#[allow(clippy::too_many_arguments)]
pub async fn save_page(
    state: &ChatContext,
    uid: u32,
    call: &ToolCall,
    step: usize,
    turn: Option<&TurnRecord>,
    title: &str,
    html: &str,
    source: Option<&str>,
) -> Result<ToolResult, ToolError> {
    if html.len() > PAGE_MAX_BYTES {
        return Err(ToolError::from(format!(
            "html が大きすぎます ({} バイト。{} バイトまで)。短くするか、繰り返しの部分を関数にまとめてください",
            html.len(),
            PAGE_MAX_BYTES
        )));
    }
    let Some(turn) = turn else {
        return Err(ToolError::final_error("この会話は保存されていないので、デザインを出せません"));
    };
    let attachment_id = state
        .chat_files
        .append(&turn.assistant_message_id, None, "document", &page_file_name(title), "text/html", html.len() as i64)
        .map_err(|error| {
            tracing::warn!(%error, "design_create: recording the page failed");
            ToolError::final_error("デザインを保存できませんでした")
        })?;
    if !state.chat_files.write_bytes(&turn.session_id, &attachment_id, html.as_bytes()).await {
        return Err(ToolError::final_error("デザインを保存できませんでした"));
    }
    // Shown to the model as the design area draws it (design-capture-for-model-2026-12-01.md).
    let (images, seen) = crate::design_view::design_view(state, uid, turn, html).await;
    let mut content = format!("デザイン「{title}」をデザイン領域に出しました (id: {attachment_id}, {} バイト)。{seen}", html.len());
    if let Some(note) = external_use_note(html) {
        content.push('\n');
        content.push_str(note);
    }
    let mut result = ToolResult::ok(&call.name, &call.id, step, content);
    result.llm_images = images;
    // The version it was made from, so the screen can line the versions of one
    // design up (design-workspace-2026-11-23.md D1). A new page has none.
    let mut simulation = json!({"id": attachment_id, "title": title, "size": html.len()});
    if let Some(source) = source {
        simulation["source"] = json!(source);
    }
    result.payload = ToolPayload::Simulation(SimulationPayload { simulation });
    Ok(result)
}

/// `design_create`: a page filed in the conversation, shown to the model as drawn.
pub async fn create_design_impl(
    state: &ChatContext,
    uid: u32,
    call: &ToolCall,
    step: usize,
    turn: Option<&TurnRecord>,
) -> Result<ToolResult, ToolError> {
    create_page_impl(state, uid, call, step, turn).await
}

/// `design_update`: a new version of a design, shown to the model as drawn.
pub async fn update_design_impl(
    state: &ChatContext,
    uid: u32,
    call: &ToolCall,
    step: usize,
    turn: Option<&TurnRecord>,
) -> Result<ToolResult, ToolError> {
    update_page_impl(state, uid, call, step, turn).await
}

async fn create_page_impl(
    state: &ChatContext,
    uid: u32,
    call: &ToolCall,
    step: usize,
    turn: Option<&TurnRecord>,
) -> Result<ToolResult, ToolError> {
    let title = field_str(&call.arguments, "title").map(|text| text.split_whitespace().collect::<Vec<_>>().join(" ")).unwrap_or_default();
    if title.is_empty() {
        return Err("title is required".into());
    }
    let title = trim_text(&title, TITLE_MAX_CHARS);
    let html = field_str(&call.arguments, "html").unwrap_or("");
    if html.trim().is_empty() {
        return Err("html is required".into());
    }
    save_page(state, uid, call, step, turn, &title, html, None).await
}

/// The page `source_id` (a version of a design, or a page an old `create_simulation` made) of the conversation, and its row.
pub(crate) async fn read_page(state: &ChatContext, uid: u32, turn: &TurnRecord, source_id: &str) -> Result<(String, FileRow), ToolError> {
    let (src_session, row) = state
        .chat_files
        .find_in(uid, Some(&turn.session_id), source_id)
        .map_err(|_| ToolError::final_error("元のページを読み込めませんでした"))?
        .ok_or_else(|| ToolError::from(format!("source_id '{source_id}' が見つかりません")))?;
    if row.mime != "text/html" && !row.name.ends_with(".html") {
        return Err(ToolError::from(format!("'{source_id}' は HTML のページ (デザイン) ではありません")));
    }
    if row.size < 0 || row.size > PAGE_MAX_BYTES as i64 {
        return Err(ToolError::from("元のページが大きすぎます"));
    }
    let path = state
        .chat_files
        .path_of(&src_session, &row.id)
        .ok_or_else(|| ToolError::from(format!("source_id '{source_id}' の実体が見つかりません")))?;
    let bytes = tokio::fs::read(&path)
        .await
        .map_err(|_| ToolError::final_error("元のページを読み込めませんでした"))?;
    let html = String::from_utf8(bytes).map_err(|_| ToolError::from("元の HTML が UTF-8 ではありません"))?;
    Ok((html, row))
}

async fn update_page_impl(
    state: &ChatContext,
    uid: u32,
    call: &ToolCall,
    step: usize,
    turn: Option<&TurnRecord>,
) -> Result<ToolResult, ToolError> {
    let Some(turn_ref) = turn else {
        return Err(ToolError::final_error("この会話は保存されていないので、デザインを直せません"));
    };
    let raw_id = field_str(&call.arguments, "source_id").unwrap_or("").trim();
    let source_id = raw_id.strip_prefix("chat:").unwrap_or(raw_id).trim();
    if source_id.is_empty() {
        return Err("source_id is required".into());
    }
    let edits = call.arguments.get("edits").and_then(Value::as_array).ok_or_else(|| ToolError::from("edits array is required"))?;
    if edits.is_empty() {
        return Err("edits must not be empty".into());
    }
    let (mut html, row) = read_page(state, uid, turn_ref, source_id).await?;
    for (idx, edit) in edits.iter().enumerate() {
        let search = edit.get("search").and_then(Value::as_str).unwrap_or("");
        let replace = edit.get("replace").and_then(Value::as_str).ok_or_else(|| ToolError::from(format!("edits[{idx}].replace is required")))?;
        if search.is_empty() {
            return Err(ToolError::from(format!("edits[{idx}].search must not be empty")));
        }
        if !html.contains(search) {
            return Err(ToolError::from(format!("edits[{idx}].search が現在の HTML に見つかりません")));
        }
        html = html.replacen(search, replace, 1);
    }
    let title = field_str(&call.arguments, "title")
        .map(|text| text.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|text| !text.is_empty())
        // Left out, the source's: its file is named by its title (`page_file_name`, spaces made `-`).
        .unwrap_or_else(|| title_of_file(&row.name));
    let title = trim_text(&title, TITLE_MAX_CHARS);
    // The source as the conversation's store files it (`file_…` before the turn
    // ends, the attachment's own id after), so it matches the id its own event holds.
    save_page(state, uid, call, step, turn, &title, &html, Some(&row.id)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::test_chat;

    fn call(arguments: Value) -> ToolCall {
        ToolCall { id: "c1".to_string(), name: DESIGN_TOOL.to_string(), arguments }
    }

    /// html-external-scripts-2026-12-11.md: what a CDN serves is not warned of; what the frame still refuses is.
    #[test]
    fn what_the_frame_will_refuse_is_told_to_the_model() {
        for page in [
            "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg><script>draw()</script>",
            "<canvas></canvas><p>see <a>https://example.com</a></p>",
            "<script src=\"https://cdn.jsdelivr.net/npm/chart.js\"></script>",
            "<link rel=stylesheet href=\"https://fonts.googleapis.com/css2?family=Noto+Sans+JP\">",
            "<style>@import url('https://fonts.googleapis.com/css2?family=Inter'); body { background: url(https://x.example/bg.png) }</style>",
        ] {
            assert!(external_use_note(page).is_none(), "{page}");
        }
        for (page, says) in [
            ("<script src=\"http://cdn.example.com/three.js\"></script>", "https:// から"),
            ("<script src=\"//cdn.example.com/three.js\"></script>", "https:// から"),
            ("<div style=\"background: url(http://x.example/a.png)\"></div>", "https:// から"),
            ("<script>fetch('https://api.example.com/x')</script>", "止めます"),
            ("<script>new WebSocket('wss://x')</script>", "止めます"),
            ("<script src=\"http://a.example/x.js\"></script><script>fetch('/x')</script>", "通信は止めます"),
        ] {
            let note = external_use_note(page).unwrap_or_default();
            assert!(note.contains(says), "{page}: {note}");
        }
    }

    /// The page is filed in the conversation, and the event holds its id, its
    /// title and its size, never the page. (That another user cannot read it is
    /// the conversation store's, which the backend's tests of the store hold.)
    #[tokio::test]
    async fn the_page_is_kept_in_the_conversation_and_the_trace_holds_only_its_id() {
        let chat = test_chat();
        let turn = TurnRecord { session_id: "s1".to_string(), assistant_message_id: "m1".to_string() };
        let html = "<!doctype html><canvas id=c></canvas><script>document.title='x'</script>";
        let result = create_design_impl(&chat.context, 0, &call(json!({"title": "  振り子   の運動 ", "html": html})), 1, Some(&turn)).await.unwrap();
        let event = result.into_event();
        assert_eq!(event["simulation"]["title"], "振り子 の運動");
        assert_eq!(event["simulation"]["size"], html.len());
        assert!(event["simulation"].get("source").is_none(), "a new page comes from none");
        assert!(!event.to_string().contains("canvas"), "the page is not in the event: {event}");
        let id = event["simulation"]["id"].as_str().unwrap();
        assert_eq!(chat.files.made(), 1);
        assert_eq!(chat.files.bytes_of("s1", id).as_deref(), Some(html.as_bytes()), "the page is filed under its id");
    }

    /// What the app's browser is asked to draw, and the picture it gives back.
    struct DrawnDesigns {
        asked: std::sync::Mutex<Vec<String>>,
        fails: bool,
    }

    #[async_trait::async_trait]
    impl DesignViews for DrawnDesigns {
        async fn draw(&self, html: &str) -> Result<DesignShots, String> {
            self.asked.lock().unwrap().push(html.to_string());
            if self.fails {
                return Err("ブラウザが無効です".to_string());
            }
            Ok(DesignShots { pictures: vec![b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec()], shown: "ページ全体".to_string(), console: vec!["[error] Uncaught TypeError: x".to_string()], ..Default::default() })
        }

        async fn run(&self, html: &str, script: &str) -> Result<DesignRun, String> {
            self.asked.lock().unwrap().push(format!("{html}\n--\n{script}"));
            let shots = DesignShots { pictures: vec![b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec()], shown: "ページ全体".to_string(), console: vec!["[log] ran".to_string()], ..Default::default() };
            Ok(DesignRun { value: if script.contains("throw") { Err("Error: no".to_string()) } else { Ok("5".to_string()) }, shots })
        }
    }

    /// design-scripts-run-2026-12-09.md D7: a script run once in a version, its value, its console and
    /// its picture told, nothing filed; a failing script says why.
    #[tokio::test]
    async fn a_script_is_run_once_in_a_design_and_nothing_is_kept() {
        let mut chat = test_chat();
        let designs = Arc::new(DrawnDesigns { asked: Default::default(), fails: false });
        chat.context.designs = designs.clone();
        chat.context.images = Arc::new(crate::testing::FakeImages);
        let turn = TurnRecord { session_id: "s1".to_string(), assistant_message_id: "s1".to_string() };
        let design = ToolCall { id: "d1".to_string(), name: DESIGN_TOOL.to_string(), arguments: json!({"title": "LP", "html": "<!doctype html><h1>LP</h1>"}) };
        let made = create_design_impl(&chat.context, 0, &design, 1, Some(&turn)).await.unwrap();
        assert!(made.content.contains("スクリプトを動かして") && made.content.contains("[error] Uncaught TypeError: x"), "the drawing's errors are told: {}", made.content);
        let id = made.into_event()["simulation"]["id"].as_str().unwrap().to_string();
        let files = chat.files.made();
        let run = ToolCall { id: "r1".to_string(), name: DESIGN_SCRIPT_TOOL.to_string(), arguments: json!({"source_id": format!("chat:{id}"), "script": "document.querySelectorAll('h1').length"}) };
        let ran = crate::design_view::run_design_script_impl(&chat.context, 0, &run, 2, Some(&turn)).await.unwrap();
        assert_eq!(ran.llm_images.len(), 1, "{}", ran.content);
        assert!(ran.content.contains("値:\n5") && ran.content.contains("[log] ran") && ran.content.contains("何も残っていません"), "{}", ran.content);
        assert!(designs.asked.lock().unwrap()[1].ends_with("<h1>LP</h1>\n--\ndocument.querySelectorAll('h1').length"));
        assert_eq!(chat.files.made(), files, "nothing is filed");
        let failing = ToolCall { arguments: json!({"source_id": id, "script": "throw new Error('no')"}), ..run.clone() };
        let failed = crate::design_view::run_design_script_impl(&chat.context, 0, &failing, 3, Some(&turn)).await.unwrap();
        assert!(failed.content.contains("失敗しました: Error: no"), "{}", failed.content);
        let missing = ToolCall { arguments: json!({"source_id": "file_none", "script": "1"}), ..run.clone() };
        assert!(crate::design_view::run_design_script_impl(&chat.context, 0, &missing, 4, Some(&turn)).await.is_err());
        let empty = ToolCall { arguments: json!({"source_id": id, "script": " "}), ..run };
        assert!(crate::design_view::run_design_script_impl(&chat.context, 0, &empty, 5, Some(&turn)).await.is_err());
    }

    /// design-capture-for-model-2026-12-01.md: a design comes back with its picture as
    /// the design area draws it (the conversation's pictures it names put in), a new
    /// version too.
    #[tokio::test]
    async fn a_design_is_shown_to_the_model_as_the_design_area_draws_it() {
        let mut chat = test_chat();
        let designs = Arc::new(DrawnDesigns { asked: Default::default(), fails: false });
        chat.context.designs = designs.clone();
        chat.context.images = Arc::new(crate::testing::FakeImages);
        // The memory store finds a file by its message: the turn's message is named as its conversation.
        let turn = TurnRecord { session_id: "s1".to_string(), assistant_message_id: "s1".to_string() };
        let picture = "file_cat";
        chat.files.attach(0, "s1", picture, "cat.png", "image/png", b"\x89PNG\r\n\x1a\n");
        let html = format!("<!doctype html><h1>LP</h1><img src=\"chat:{picture}\"><img src=\"chat:file_none\">");
        let design = ToolCall { id: "d1".to_string(), name: DESIGN_TOOL.to_string(), arguments: json!({"title": "LP", "html": html}) };
        let made = create_design_impl(&chat.context, 0, &design, 1, Some(&turn)).await.unwrap();
        assert_eq!(made.llm_images.len(), 1, "{}", made.content);
        assert!(made.content.contains("デザイン領域に出しました") && made.content.contains("1 枚") && made.content.contains("ページ全体"), "{}", made.content);
        assert!(made.content.contains("1 件は見つからない"), "the picture not found is said: {}", made.content);
        let drawn = designs.asked.lock().unwrap()[0].clone();
        assert!(drawn.contains("src=\"data:image/png;base64,iVBORw0KGgo=\"") && drawn.contains("chat:file_none"), "{drawn}");
        let id = made.into_event()["simulation"]["id"].as_str().unwrap().to_string();
        assert_eq!(chat.files.bytes_of("s1", &id).as_deref(), Some(html.as_bytes()), "the page is filed as written, its pictures by id");

        let update = ToolCall { id: "d2".to_string(), name: UPDATE_DESIGN_TOOL.to_string(), arguments: json!({"source_id": format!("chat:{id}"), "edits": [{"search": "LP", "replace": "料金"}]}) };
        let updated = update_design_impl(&chat.context, 0, &update, 2, Some(&turn)).await.unwrap();
        assert_eq!(updated.llm_images.len(), 1);
        assert!(designs.asked.lock().unwrap()[1].contains("<h1>料金</h1>"));

    }

    #[tokio::test]
    async fn a_design_that_could_not_be_drawn_is_made_all_the_same() {
        let mut chat = test_chat();
        chat.context.designs = Arc::new(DrawnDesigns { asked: Default::default(), fails: true });
        let turn = TurnRecord { session_id: "s1".to_string(), assistant_message_id: "m1".to_string() };
        let design = ToolCall { id: "d1".to_string(), name: DESIGN_TOOL.to_string(), arguments: json!({"title": "LP", "html": "<h1>LP</h1>"}) };
        let made = create_design_impl(&chat.context, 1000, &design, 1, Some(&turn)).await.unwrap();
        assert!(made.error.is_none() && made.llm_images.is_empty());
        assert!(made.content.contains("撮れませんでした (ブラウザが無効です)"), "{}", made.content);
        assert_eq!(chat.files.made(), 1, "the page is in the conversation");
    }

    #[test]
    fn a_page_is_filed_under_its_title() {
        assert_eq!(page_file_name("料金 の LP / v2"), "料金-の-LP-v2.html");
        assert_eq!(page_file_name("..\u{0}"), "design.html");
        assert_eq!(page_file_name(&"あ".repeat(100)).chars().count(), 64 + ".html".len());
    }

    #[tokio::test]
    async fn an_empty_or_large_page_is_refused() {
        let chat = test_chat();
        for arguments in [json!({"html": "<p>x</p>"}), json!({"title": "t"}), json!({"title": "t", "html": "   "})] {
            assert!(create_design_impl(&chat.context, 0, &call(arguments), 1, None).await.is_err());
        }
        let big = "a".repeat(PAGE_MAX_BYTES + 1);
        let error = create_design_impl(&chat.context, 0, &call(json!({"title": "t", "html": big})), 1, None).await.unwrap_err();
        assert!(error.contains("大きすぎます"), "{error}");
        // A conversation that is not saved has nowhere to keep it.
        let error = create_design_impl(&chat.context, 0, &call(json!({"title": "t", "html": "<p>x</p>"})), 1, None).await.unwrap_err();
        assert_eq!(error.kind, Failure::Final);
    }

    #[tokio::test]
    async fn design_update_applies_diffs_and_saves_a_new_version() {
        let chat = test_chat();
        let turn = TurnRecord { session_id: "s1".to_string(), assistant_message_id: "s1".to_string() };
        let html = "<!doctype html><style>body{color:red}</style><h1>Hello</h1>";
        let created = create_design_impl(&chat.context, 0, &call(json!({"title": "v1", "html": html})), 1, Some(&turn)).await.unwrap();
        let source_id = created.into_event()["simulation"]["id"].as_str().unwrap().to_string();

        let update_call = ToolCall {
            id: "c2".to_string(),
            name: UPDATE_DESIGN_TOOL.to_string(),
            arguments: json!({
                "source_id": format!("chat:{source_id}"),
                "title": "v2",
                "edits": [
                    {"search": "color:red", "replace": "color:blue"},
                    {"search": "<h1>Hello</h1>", "replace": "<h1>Updated</h1>"}
                ]
            }),
        };
        let updated = update_design_impl(&chat.context, 0, &update_call, 2, Some(&turn)).await.unwrap();
        let event = updated.into_event();
        assert_eq!(event["simulation"]["title"], "v2");
        assert_eq!(event["simulation"]["source"], source_id.as_str(), "the version says which one it was made from");
        let new_id = event["simulation"]["id"].as_str().unwrap();
        assert_ne!(new_id, source_id);
        let saved = String::from_utf8(chat.files.bytes_of("s1", new_id).unwrap()).unwrap();
        assert_eq!(saved, "<!doctype html><style>body{color:blue}</style><h1>Updated</h1>");
    }

    #[tokio::test]
    async fn design_update_rejects_a_search_not_found() {
        let chat = test_chat();
        let turn = TurnRecord { session_id: "s1".to_string(), assistant_message_id: "s1".to_string() };
        let created = create_design_impl(&chat.context, 0, &call(json!({"title": "v1", "html": "<p>hi</p>"})), 1, Some(&turn)).await.unwrap();
        let source_id = created.into_event()["simulation"]["id"].as_str().unwrap().to_string();
        let missing = ToolCall {
            id: "c2".to_string(),
            name: UPDATE_DESIGN_TOOL.to_string(),
            arguments: json!({"source_id": source_id, "edits": [{"search": "not-there", "replace": "x"}]}),
        };
        let err = update_design_impl(&chat.context, 0, &missing, 2, Some(&turn)).await.unwrap_err();
        assert!(err.contains("見つかりません"), "{err}");
    }

    /// One import asked for: the file's extension and title, and the first and last slide wanted.
    type AskedImport = (String, Option<(usize, usize)>);

    /// A deck made a design by the app, as `design_import` is lent it: two slides' pictures,
    /// a page of `size` bytes naming them.
    struct FakeImports {
        size: usize,
        asked: std::sync::Mutex<Vec<AskedImport>>,
    }

    #[async_trait::async_trait]
    impl DesignImports for FakeImports {
        async fn import(&self, _: &std::path::Path, extension: &str, title: &str, slides: Option<(usize, usize)>) -> Result<ImportedDeck, String> {
            self.asked.lock().unwrap().push((format!("{extension} {title}"), slides));
            let mut html = format!("<!doctype html><title>{title}</title><section data-design-page data-design-id=\"s1\"><img class=\"bg\" src=\"chat:{{{{bg:1}}}}\"><div class=\"t\" data-design-id=\"s1-2\"><p>題</p></div></section><section data-design-page data-design-id=\"s3\"><img class=\"bg\" src=\"chat:{{{{bg:3}}}}\"></section>");
            html.push_str(&" ".repeat(self.size.saturating_sub(html.len())));
            Ok(ImportedDeck {
                html,
                pictures: vec![
                    SlidePicture { slide: 1, bytes: b"\x89PNG\r\n\x1a\n1".to_vec(), mime: "image/png" },
                    SlidePicture { slide: 3, bytes: b"\xff\xd8\xff3".to_vec(), mime: "image/jpeg" },
                ],
                outline: vec![OutlineRow { slide: 1, id: "s1-2".to_string(), excerpt: "題".to_string() }],
                left_in_pictures: vec![("表".to_string(), 2)],
                hidden: vec![2],
                total: 3,
            })
        }
    }

    /// pptx-into-design-2026-12-11.md: the slides' pictures are filed in the turn's message and
    /// named in the page by their ids, the page is a new design, and the screen is told which
    /// files are its pictures (not to draw them again under the answer).
    #[tokio::test]
    async fn a_deck_is_imported_as_a_new_design_its_pictures_filed() {
        let mut chat = test_chat();
        let imports = Arc::new(FakeImports { size: 0, asked: Default::default() });
        chat.context.imports = imports.clone();
        let turn = TurnRecord { session_id: "s1".to_string(), assistant_message_id: "s1".to_string() };
        chat.files.attach(0, "s1", "file_deck", "Kaldi 講義.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation", b"PK");
        let import = ToolCall { id: "i1".to_string(), name: DESIGN_IMPORT_TOOL.to_string(), arguments: json!({"source": "chat:file_deck", "slides": "1-3"}) };
        let made = import_design_impl(&chat.context, 0, &import, 1, Some(&turn)).await.unwrap();
        assert_eq!(imports.asked.lock().unwrap()[0], ("pptx Kaldi 講義".to_string(), Some((1, 3))), "the title is the file's name");
        assert!(made.content.contains("スライド 2 枚 (全 3 枚)") && made.content.contains("1 / s1-2 / 題") && made.content.contains("表 2") && made.content.contains("2 枚目") && made.content.contains("デザイン領域に出しました"), "{}", made.content);
        let event = made.into_event();
        let pictures: Vec<String> = event["simulation"]["pictures"].as_array().unwrap().iter().map(|id| id.as_str().unwrap().to_string()).collect();
        assert_eq!(pictures.len(), 2);
        assert!(event["simulation"].get("source").is_none(), "a new design");
        let page = String::from_utf8(chat.files.bytes_of("s1", event["simulation"]["id"].as_str().unwrap()).unwrap()).unwrap();
        assert!(page.contains(&format!("src=\"chat:{}\"", pictures[0])) && page.contains(&format!("src=\"chat:{}\"", pictures[1])) && !page.contains("{{bg:"), "{page}");
        let filed = chat.files.filed_in("s1");
        assert!(filed.iter().any(|row| row.id == pictures[0] && row.name == "slide-1.png" && row.kind == "image"));
        assert!(filed.iter().any(|row| row.id == pictures[1] && row.name == "slide-3.jpg"));
    }

    #[tokio::test]
    async fn a_deck_too_large_for_a_page_or_without_converters_is_refused() {
        let mut chat = test_chat();
        let turn = TurnRecord { session_id: "s1".to_string(), assistant_message_id: "s1".to_string() };
        chat.files.attach(0, "s1", "file_deck", "deck.pptx", "application/octet-stream", b"PK");
        chat.files.attach(0, "s1", "file_text", "notes.txt", "text/plain", b"x");
        let import = |source: &str, slides: &str| ToolCall { id: "i1".to_string(), name: DESIGN_IMPORT_TOOL.to_string(), arguments: json!({"source": source, "slides": slides}) };
        // No converters lent.
        let error = import_design_impl(&chat.context, 0, &import("chat:file_deck", ""), 1, Some(&turn)).await.unwrap_err();
        assert!(error.contains("読み込めません"), "{error}");
        chat.context.imports = Arc::new(FakeImports { size: PAGE_MAX_BYTES, asked: Default::default() });
        let error = import_design_impl(&chat.context, 0, &import("chat:file_deck", ""), 1, Some(&turn)).await.unwrap_err();
        assert!(error.contains("slides で範囲を分けて"), "{error}");
        assert_eq!(chat.files.made(), 0, "nothing is filed");
        let error = import_design_impl(&chat.context, 0, &import("chat:file_text", ""), 1, Some(&turn)).await.unwrap_err();
        assert!(error.contains("スライドではありません"), "{error}");
        let error = import_design_impl(&chat.context, 0, &import("chat:file_deck", "5-2"), 1, Some(&turn)).await.unwrap_err();
        assert!(error.contains("読めません"), "{error}");
    }

    #[test]
    fn a_range_of_slides_is_read_as_the_model_writes_it() {
        assert_eq!(slide_range("1-20").unwrap(), (1, 20));
        assert_eq!(slide_range(" 5 ").unwrap(), (5, 5));
        assert_eq!(slide_range("3〜4").unwrap(), (3, 4));
        for bad in ["0-2", "a", "4-1", "1-"] {
            assert!(slide_range(bad).is_err(), "{bad}");
        }
        let ids = HashMap::from([(1, "file_a".to_string())]);
        assert_eq!(with_slide_pictures("<img src=\"chat:{{bg:1}}\"><img src=\"chat:{{bg:2}}\">", &ids), "<img src=\"chat:file_a\"><img src=\"chat:{{bg:2}}\">");
    }

    #[test]
    fn a_title_left_out_is_the_sources() {
        assert_eq!(title_of_file(&page_file_name("しおり — スマホ読書アプリ LP")), "しおり — スマホ読書アプリ LP");
        assert_eq!(title_of_file("design.html"), "Updated Design");
    }
}
