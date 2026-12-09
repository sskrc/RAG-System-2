//! `create_simulation`: a page the model writes, run in the conversation
//! (chat-features-2026-10-22.md M).
//!
//! The model writes one HTML document, scripts and styles inline. The page is
//! kept in the conversation and nowhere else: filed as an attachment of the
//! turn's message (the trace holds only its id, title and size, as with
//! `run_code`'s figures), so it survives a reload and goes with the
//! conversation. It is never served to be opened as a page: the attachment
//! endpoint sends anything that is not an image, audio or video as a
//! download.
//!
//! The screen runs it in `/simulation-frame.html`, a sandbox without
//! `allow-same-origin` under a policy that loads nothing and opens no connection of its own kind
//! (`SIMULATION_FRAME_CONTENT_SECURITY_POLICY`; WebRTC is closed by `webrtc 'block'` only in the
//! browsers that have the directive), and only when the user presses
//! the button: the code is the model's, written from whatever it had read.

use super::*;

pub const SIMULATION_TOOL: &str = "create_simulation";
pub const UPDATE_SIMULATION_TOOL: &str = "update_simulation";
/// The design tools (chat-design-memory-schedule-2026-11-23.md I3): a page made
/// and filed as a simulation's is, but for a design, which the screen puts on
/// its design area beside the conversation as it comes.
pub const DESIGN_TOOL: &str = "design_create";
pub const UPDATE_DESIGN_TOOL: &str = "design_update";
/// A script run once in a design as the design area shows it (design-scripts-run-2026-12-09.md D7).
pub const DESIGN_SCRIPT_TOOL: &str = "design_run_script";

/// The most a page may be: also the frame's own limit (simulation-frame.html).
pub const SIMULATION_MAX_BYTES: usize = 200 * 1024;
pub const TITLE_MAX_CHARS: usize = 80;

pub fn create_simulation_tool_definition() -> ToolDef {
    tool_def(
        SIMULATION_TOOL,
        "動かして見せるシミュレーション (物理・アルゴリズム・グラフなど) を、1 つの HTML として会話の中に出します。\
         利用者が「動かす」を押すと、外へつながらない枠の中で動きます。HTML は JS と CSS を中に書き、200 KB までです。",
        object_schema(
            json!({
                "title": {"type": "string", "description": "シミュレーションの題 (80 字まで)"},
                "html": {"type": "string", "description": "完全な HTML (<!doctype html> から)。JS・CSS は中に書く。外のファイル・CDN・fetch・WebSocket・フォームの送信は使えない。画像は data: か canvas/SVG で描く。200 KB まで"},
            }),
            &["title", "html"],
        ),
    )
}

/// A note for the model about what the frame will refuse: an address in the
/// page that is not the SVG namespace or a plain link in the text.
pub fn external_use_note(html: &str) -> Option<&'static str> {
    let lower = html.to_ascii_lowercase();
    let loads = ["src=\"http", "src='http", "src=http", "src=\"//", "href=\"http", "url(http", "url(\"http", "url('http", "@import", "fetch(", "xmlhttprequest", "websocket(", "eventsource("]
        .iter()
        .any(|needle| lower.contains(needle));
    loads.then_some("注意: このページには外のファイルや通信を使っていそうな箇所があります。枠はそれらをすべて止めます。必要なものは HTML の中に書き込んでください。")
}

pub fn create_design_tool_definition() -> ToolDef {
    tool_def(
        DESIGN_TOOL,
        "デザイン (画面の試作・LP・ダッシュボード・スライド・ポスター・1 枚ものの資料) を 1 つの HTML として作り、チャットの右のデザイン領域に出します。\
         利用者はそこで要素を指してコメントし、文字を直し、つまみで試し、PDF に書き出します。HTML は 200 KB までです。\
         結果には、デザイン領域が描くとおり (スクリプトを動かして) 撮った絵と、ページのコンソールのエラーが付きます。",
        object_schema(
            json!({
                "title": {"type": "string", "description": "デザインの題 (80 字まで)"},
                "html": {"type": "string", "description": "完全な HTML (<!doctype html> から)。CSS は中に書く。外のファイル・CDN・Web フォント・外の画像は使えない。200 KB まで"},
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

pub fn update_simulation_tool_definition() -> ToolDef {
    tool_def(
        UPDATE_SIMULATION_TOOL,
        "create_simulation / update_simulation で出した HTML ページを差分編集し、新しいプレビューとして出し直します (200 KB まで)。",
        object_schema(
            json!({
                "source_id": {"type": "string", "description": "更新元のシミュレーション id (例: file_... または chat:file_...)"},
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
    if name.is_empty() { "simulation.html".to_string() } else { format!("{name}.html") }
}

/// A page's title, read back from its file's name (`page_file_name`): what was a
/// space is a space again. One with no title of its own has the old default.
fn title_of_file(name: &str) -> String {
    match name.strip_suffix(".html").unwrap_or(name) {
        "" | "simulation" => "Updated Design".to_string(),
        stem => stem.replace('-', " "),
    }
}

/// What a page is: a simulation, which runs when the user presses the button,
/// or a design, which the design area runs as it opens (design-scripts-run-2026-12-09.md).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PageKind {
    Simulation,
    Design,
}

#[allow(clippy::too_many_arguments)]
pub async fn save_simulation_page(
    state: &ChatContext,
    uid: u32,
    kind: PageKind,
    call: &ToolCall,
    step: usize,
    turn: Option<&TurnRecord>,
    title: &str,
    html: &str,
    source: Option<&str>,
) -> Result<ToolResult, ToolError> {
    if html.len() > SIMULATION_MAX_BYTES {
        return Err(ToolError::from(format!(
            "html が大きすぎます ({} バイト。{} バイトまで)。短くするか、繰り返しの部分を関数にまとめてください",
            html.len(),
            SIMULATION_MAX_BYTES
        )));
    }
    let Some(turn) = turn else {
        return Err(ToolError::final_error("この会話は保存されていないので、シミュレーションを出せません"));
    };
    let attachment_id = state
        .chat_files
        .append(&turn.assistant_message_id, None, "document", &page_file_name(title), "text/html", html.len() as i64)
        .map_err(|error| {
            tracing::warn!(%error, "create_simulation: recording the page failed");
            ToolError::final_error("シミュレーションを保存できませんでした")
        })?;
    if !state.chat_files.write_bytes(&turn.session_id, &attachment_id, html.as_bytes()).await {
        return Err(ToolError::final_error("シミュレーションを保存できませんでした"));
    }
    // A design is shown to the model as the design area draws it (design-capture-for-model-2026-12-01.md);
    // a simulation without its scripts would draw nothing of what it is.
    let (mut content, images) = match kind {
        PageKind::Simulation => (
            format!("シミュレーション「{title}」を会話に出しました (id: {attachment_id}, {} バイト)。利用者が「動かす」を押すと動きます。何が動くかを、答えの中で短く説明してください。", html.len()),
            Vec::new(),
        ),
        PageKind::Design => {
            let (images, seen) = crate::design_view::design_view(state, uid, turn, html).await;
            (format!("デザイン「{title}」をデザイン領域に出しました (id: {attachment_id}, {} バイト)。{seen}", html.len()), images)
        }
    };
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

pub async fn create_simulation_impl(
    state: &ChatContext,
    call: &ToolCall,
    step: usize,
    turn: Option<&TurnRecord>,
) -> Result<ToolResult, ToolError> {
    create_page_impl(state, 0, PageKind::Simulation, call, step, turn).await
}

pub async fn update_simulation_impl(
    state: &ChatContext,
    uid: u32,
    call: &ToolCall,
    step: usize,
    turn: Option<&TurnRecord>,
) -> Result<ToolResult, ToolError> {
    update_page_impl(state, uid, PageKind::Simulation, call, step, turn).await
}

/// `design_create`: a page filed as a simulation's is, shown to the model as drawn.
pub async fn create_design_impl(
    state: &ChatContext,
    uid: u32,
    call: &ToolCall,
    step: usize,
    turn: Option<&TurnRecord>,
) -> Result<ToolResult, ToolError> {
    create_page_impl(state, uid, PageKind::Design, call, step, turn).await
}

/// `design_update`: a new version of a design, shown to the model as drawn.
pub async fn update_design_impl(
    state: &ChatContext,
    uid: u32,
    call: &ToolCall,
    step: usize,
    turn: Option<&TurnRecord>,
) -> Result<ToolResult, ToolError> {
    update_page_impl(state, uid, PageKind::Design, call, step, turn).await
}

async fn create_page_impl(
    state: &ChatContext,
    uid: u32,
    kind: PageKind,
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
    save_simulation_page(state, uid, kind, call, step, turn, &title, html, None).await
}

/// The page `source_id` (a simulation's or a design's version) of the conversation, and its row.
pub(crate) async fn read_page(state: &ChatContext, uid: u32, turn: &TurnRecord, source_id: &str) -> Result<(String, FileRow), ToolError> {
    let (src_session, row) = state
        .chat_files
        .find_in(uid, Some(&turn.session_id), source_id)
        .map_err(|_| ToolError::final_error("元のページを読み込めませんでした"))?
        .ok_or_else(|| ToolError::from(format!("source_id '{source_id}' が見つかりません")))?;
    if row.mime != "text/html" && !row.name.ends_with(".html") {
        return Err(ToolError::from(format!("'{source_id}' は HTML のページ (デザイン・シミュレーション) ではありません")));
    }
    if row.size < 0 || row.size > SIMULATION_MAX_BYTES as i64 {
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
    kind: PageKind,
    call: &ToolCall,
    step: usize,
    turn: Option<&TurnRecord>,
) -> Result<ToolResult, ToolError> {
    let Some(turn_ref) = turn else {
        return Err(ToolError::final_error("この会話は保存されていないので、シミュレーションを更新できません"));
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
    save_simulation_page(state, uid, kind, call, step, turn, &title, &html, Some(&row.id)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::test_chat;

    fn call(arguments: Value) -> ToolCall {
        ToolCall { id: "c1".to_string(), name: SIMULATION_TOOL.to_string(), arguments }
    }

    #[test]
    fn what_the_frame_will_refuse_is_told_to_the_model() {
        assert!(external_use_note("<svg xmlns=\"http://www.w3.org/2000/svg\"></svg><script>draw()</script>").is_none());
        assert!(external_use_note("<canvas></canvas><p>see <a>https://example.com</a></p>").is_none());
        for page in [
            "<script src=\"https://cdn.example.com/three.js\"></script>",
            "<link rel=stylesheet href=\"https://x.example/a.css\">",
            "<script>fetch('/api/x')</script>",
            "<style>@import 'a.css';</style>",
            "<script>new WebSocket('wss://x')</script>",
        ] {
            assert!(external_use_note(page).is_some(), "{page}");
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
        let result = create_simulation_impl(&chat.context, &call(json!({"title": "  振り子   の運動 ", "html": html})), 1, Some(&turn)).await.unwrap();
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
    /// version too, and a simulation with none.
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

        let simulation = create_simulation_impl(&chat.context, &call(json!({"title": "振り子", "html": "<canvas></canvas>"})), 3, Some(&turn)).await.unwrap();
        assert!(simulation.llm_images.is_empty() && simulation.content.contains("動かす"));
        assert_eq!(designs.asked.lock().unwrap().len(), 2, "a simulation is not drawn");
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
        assert_eq!(page_file_name("..\u{0}"), "simulation.html");
        assert_eq!(page_file_name(&"あ".repeat(100)).chars().count(), 64 + ".html".len());
    }

    #[tokio::test]
    async fn an_empty_or_large_page_is_refused() {
        let chat = test_chat();
        for arguments in [json!({"html": "<p>x</p>"}), json!({"title": "t"}), json!({"title": "t", "html": "   "})] {
            assert!(create_simulation_impl(&chat.context, &call(arguments), 1, None).await.is_err());
        }
        let big = "a".repeat(SIMULATION_MAX_BYTES + 1);
        let error = create_simulation_impl(&chat.context, &call(json!({"title": "t", "html": big})), 1, None).await.unwrap_err();
        assert!(error.contains("大きすぎます"), "{error}");
        // A conversation that is not saved has nowhere to keep it.
        let error = create_simulation_impl(&chat.context, &call(json!({"title": "t", "html": "<p>x</p>"})), 1, None).await.unwrap_err();
        assert_eq!(error.kind, Failure::Final);
    }

    #[tokio::test]
    async fn update_simulation_applies_diffs_and_saves_new_version() {
        let chat = test_chat();
        let turn = TurnRecord { session_id: "s1".to_string(), assistant_message_id: "s1".to_string() };
        let html = "<!doctype html><style>body{color:red}</style><h1>Hello</h1>";
        let created = create_simulation_impl(&chat.context, &call(json!({"title": "v1", "html": html})), 1, Some(&turn)).await.unwrap();
        let source_id = created.into_event()["simulation"]["id"].as_str().unwrap().to_string();

        let update_call = ToolCall {
            id: "c2".to_string(),
            name: UPDATE_SIMULATION_TOOL.to_string(),
            arguments: json!({
                "source_id": format!("chat:{source_id}"),
                "title": "v2",
                "edits": [
                    {"search": "color:red", "replace": "color:blue"},
                    {"search": "<h1>Hello</h1>", "replace": "<h1>Updated</h1>"}
                ]
            }),
        };
        let updated = update_simulation_impl(&chat.context, 0, &update_call, 2, Some(&turn)).await.unwrap();
        let event = updated.into_event();
        assert_eq!(event["simulation"]["title"], "v2");
        assert_eq!(event["simulation"]["source"], source_id.as_str(), "the version says which one it was made from");
        let new_id = event["simulation"]["id"].as_str().unwrap();
        assert_ne!(new_id, source_id);
        let saved = String::from_utf8(chat.files.bytes_of("s1", new_id).unwrap()).unwrap();
        assert_eq!(saved, "<!doctype html><style>body{color:blue}</style><h1>Updated</h1>");
    }

    #[tokio::test]
    async fn update_simulation_rejects_missing_search_or_non_html() {
        let chat = test_chat();
        let turn = TurnRecord { session_id: "s1".to_string(), assistant_message_id: "s1".to_string() };
        let created = create_simulation_impl(&chat.context, &call(json!({"title": "v1", "html": "<p>hi</p>"})), 1, Some(&turn)).await.unwrap();
        let source_id = created.into_event()["simulation"]["id"].as_str().unwrap().to_string();
        let missing = ToolCall {
            id: "c2".to_string(),
            name: UPDATE_SIMULATION_TOOL.to_string(),
            arguments: json!({"source_id": source_id, "edits": [{"search": "not-there", "replace": "x"}]}),
        };
        let err = update_simulation_impl(&chat.context, 0, &missing, 2, Some(&turn)).await.unwrap_err();
        assert!(err.contains("見つかりません"), "{err}");
    }

    #[test]
    fn a_title_left_out_is_the_sources() {
        assert_eq!(title_of_file(&page_file_name("しおり — スマホ読書アプリ LP")), "しおり — スマホ読書アプリ LP");
        assert_eq!(title_of_file("simulation.html"), "Updated Design");
    }
}
