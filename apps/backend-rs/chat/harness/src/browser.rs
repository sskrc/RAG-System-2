//! DeepSeek Harness (`dsh`) style browser automation over Chrome DevTools
//! Protocol (CDP), plus isolated HTML preview verification (DB-4, DB-5).
//!
//! Security boundaries:
//! - Only enabled when `[turns] browser_cdp_url` is configured by the operator.
//! - `browser_navigate` validates `http://` / `https://` URLs and blocks
//!   loopback, private, link-local, and unspecified IPs unless explicitly listed
//!   in `http_allow_hosts`.
//! - `browser_click` and `browser_type` are `ToolClass::Outbound` and pause
//!   for user confirmation (`pending_operation`) in `ask` mode.
//! - Screenshots are re-encoded through `ImageCopies::copy_bytes` (`SC-25`)
//!   before being handed to the model, and stored as `chat:<id>` files.
//! - `browser_preview_html` loads a `create_simulation` / `update_simulation`
//!   attachment into an isolated `about:blank` target with all external
//!   network requests blocked via `Network.setBlockedURLs`.

use super::*;
use sha1::{Digest, Sha1};
use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio::sync::Mutex;

pub const BROWSER_NAVIGATE_TOOL: &str = "browser_navigate";
pub const BROWSER_SNAPSHOT_TOOL: &str = "browser_snapshot";
pub const BROWSER_CLICK_TOOL: &str = "browser_click";
pub const BROWSER_TYPE_TOOL: &str = "browser_type";
pub const BROWSER_SCROLL_TOOL: &str = "browser_scroll";
pub const BROWSER_SCREENSHOT_TOOL: &str = "browser_screenshot";
pub const BROWSER_PREVIEW_HTML_TOOL: &str = "browser_preview_html";

const CDP_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_SNAPSHOT_CHARS: usize = 20_000;
const MAX_WS_FRAME_BYTES: usize = 16 * 1024 * 1024;
const WS_GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

#[derive(Debug, Clone)]
struct BrowserTab {
    cdp_url: String,
    ws_url: String,
    target_id: String,
}

/// Session-scoped CDP target registry (one isolated browser tab per chat
/// session, matching DeepSeek Harness's session-bound browser lifecycle).
#[derive(Default)]
pub struct BrowserPool {
    tabs: Mutex<HashMap<String, BrowserTab>>,
    next_id: AtomicU64,
}

impl BrowserPool {
    fn next_rpc_id(&self) -> u64 {
        self.next_id.fetch_add(1, Ordering::Relaxed) + 1
    }
}

pub fn browser_navigate_definition() -> ToolDef {
    tool_def(
        BROWSER_NAVIGATE_TOOL,
        "公開ウェブページ (http/https) をブラウザで開き、タイトルとテキスト概要を返します。",
        object_schema(
            json!({
                "url": {"type": "string", "description": "開く URL (http:// または https://)"}
            }),
            &["url"],
        ),
    )
}

pub fn browser_snapshot_definition() -> ToolDef {
    tool_def(
        BROWSER_SNAPSHOT_TOOL,
        "現在開いているページの操作可能な要素一覧 (ref_id, role, text, href) と表示テキストを取得します。",
        object_schema(json!({}), &[]),
    )
}

pub fn browser_click_definition() -> ToolDef {
    tool_def(
        BROWSER_CLICK_TOOL,
        "現在開いているページの要素をクリックします (ref_id または CSS セレクタを指定)。確認待ちモードでは承認が必要です。",
        object_schema(
            json!({
                "ref_id": {"type": "string", "description": "browser_snapshot で得た要素 ID (例: e1)"},
                "selector": {"type": "string", "description": "CSS セレクタ (ref_id の代わりに指定)"}
            }),
            &[],
        ),
    )
}

pub fn browser_type_definition() -> ToolDef {
    tool_def(
        BROWSER_TYPE_TOOL,
        "現在開いているページの入力欄にテキストを入力します。確認待ちモードでは承認が必要です。",
        object_schema(
            json!({
                "ref_id": {"type": "string", "description": "browser_snapshot で得た入力要素 ID (例: e2)"},
                "selector": {"type": "string", "description": "CSS セレクタ (ref_id の代わりに指定)"},
                "text": {"type": "string", "description": "入力する文字列"},
                "submit": {"type": "boolean", "description": "入力後にフォーム送信 / Enter を行うか (既定 false)"}
            }),
            &["text"],
        ),
    )
}

pub fn browser_scroll_definition() -> ToolDef {
    tool_def(
        BROWSER_SCROLL_TOOL,
        "現在開いているページをスクロールします。",
        object_schema(
            json!({
                "direction": {"type": "string", "enum": ["up", "down", "top", "bottom"], "description": "スクロール方向"},
                "amount": {"type": "integer", "description": "up/down 時のピクセル量 (既定 600)"}
            }),
            &["direction"],
        ),
    )
}

pub fn browser_screenshot_definition() -> ToolDef {
    tool_def(
        BROWSER_SCREENSHOT_TOOL,
        "現在開いているページのスクリーンショットを撮影し、会話ファイルに保存して視覚確認用に返します。",
        object_schema(
            json!({
                "full_page": {"type": "boolean", "description": "ページ全体を撮影するか (既定 false)"}
            }),
            &[],
        ),
    )
}

pub fn browser_preview_html_definition() -> ToolDef {
    tool_def(
        BROWSER_PREVIEW_HTML_TOOL,
        "create_simulation / update_simulation で作成した HTML を外部通信遮断済みのブラウザで描画し、レイアウト確認用スクリーンショットと JS エラーを返します。",
        object_schema(
            json!({
                "source_id": {"type": "string", "description": "確認するシミュレーション id (例: file_... または chat:file_...)"},
                "viewport": {"type": "string", "enum": ["desktop", "tablet", "mobile"], "description": "確認する画面サイズ (既定 desktop)"}
            }),
            &["source_id"],
        ),
    )
}

fn is_disallowed_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || (v4.octets()[0] == 100 && (v4.octets()[1] & 0b1100_0000) == 64)
        }
        IpAddr::V6(v6) => {
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (v6.segments()[0] & 0xfe00) == 0xfc00
                || (v6.segments()[0] & 0xffc0) == 0xfe80
        }
    }
}

fn host_is_allowlisted(host: &str, port: Option<u16>, allow_hosts: &str) -> bool {
    let host_lower = host.trim().to_ascii_lowercase();
    for entry in allow_hosts.split([',', '\n', ';']).map(str::trim).filter(|s| !s.is_empty()) {
        let entry_lower = entry.to_ascii_lowercase();
        if let Some((allowed_host, allowed_port)) = entry_lower.rsplit_once(':') {
            if let Ok(p) = allowed_port.parse::<u16>() {
                if allowed_host == host_lower && port == Some(p) {
                    return true;
                }
                continue;
            }
        }
        if entry_lower == host_lower {
            return true;
        }
    }
    false
}

/// Validates a URL before `browser_navigate` sends it to CDP (SSRF guard).
pub fn validate_browser_url(raw: &str, allow_hosts: &str) -> Result<url::Url, ToolError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("url is required".into());
    }
    let parsed = url::Url::parse(trimmed).map_err(|e| ToolError::from(format!("不正な URL です: {e}")))?;
    match parsed.scheme() {
        "http" | "https" => {}
        scheme => {
            return Err(ToolError::from(format!("許可されていない URL スキームです: {scheme} (http/https のみ可)")));
        }
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(ToolError::from("URL にユーザー名・パスワードを含めることはできません"));
    }
    let host = parsed.host_str().ok_or_else(|| ToolError::from("URL にホスト名がありません"))?;
    let port = parsed.port_or_known_default();
    if host_is_allowlisted(host, port, allow_hosts) {
        return Ok(parsed);
    }
    let host_lower = host.to_ascii_lowercase();
    if host_lower == "localhost" || host_lower.ends_with(".localhost") || host_lower.ends_with(".local") || host_lower.ends_with(".internal") {
        return Err(ToolError::from(format!("内部ホストへのアクセスは許可されていません: {host}")));
    }
    if let Ok(ip) = host.trim_matches(['[', ']']).parse::<IpAddr>() {
        if is_disallowed_ip(ip) {
            return Err(ToolError::from(format!("プライベート/ループバック IP へのアクセスは許可されていません: {ip}")));
        }
    }
    Ok(parsed)
}

/// Minimal RFC-6455 WebSocket client for CDP JSON-RPC.
struct CdpWs {
    stream: BufReader<TcpStream>,
}

impl CdpWs {
    async fn connect(ws_url: &str) -> Result<Self, ToolError> {
        let parsed = url::Url::parse(ws_url).map_err(|e| ToolError::final_error(format!("CDP WebSocket URL が不正です: {e}")))?;
        if parsed.scheme() != "ws" {
            return Err(ToolError::final_error("CDP WebSocket は ws:// のみ対応しています"));
        }
        let host = parsed.host_str().ok_or_else(|| ToolError::final_error("CDP host missing"))?;
        let port = parsed.port().unwrap_or(80);
        let addr = format!("{host}:{port}");
        let tcp = tokio::time::timeout(CDP_TIMEOUT, TcpStream::connect(&addr))
            .await
            .map_err(|_| ToolError::from("CDP への接続がタイムアウトしました"))?
            .map_err(|e| ToolError::from(format!("CDP に接続できません: {e}")))?;
        let mut path = parsed.path().to_string();
        if path.is_empty() {
            path = "/".to_string();
        }
        if let Some(q) = parsed.query() {
            path.push('?');
            path.push_str(q);
        }
        let key = base64::engine::general_purpose::STANDARD.encode(Uuid::new_v4().as_bytes());
        let req = format!(
            "GET {path} HTTP/1.1\r\nHost: {host}:{port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n"
        );
        let mut reader = BufReader::new(tcp);
        reader.get_mut().write_all(req.as_bytes()).await.map_err(|e| ToolError::from(format!("CDP handshake write: {e}")))?;

        let mut status_line = String::new();
        reader.read_line(&mut status_line).await.map_err(|e| ToolError::from(format!("CDP handshake read: {e}")))?;
        if !status_line.contains("101") {
            return Err(ToolError::from(format!("CDP WebSocket handshake failed: {}", status_line.trim())));
        }
        let mut accept_ok = false;
        let expected_accept = {
            let mut hasher = Sha1::new();
            hasher.update(key.as_bytes());
            hasher.update(WS_GUID.as_bytes());
            base64::engine::general_purpose::STANDARD.encode(hasher.finalize())
        };
        loop {
            let mut line = String::new();
            let n = reader.read_line(&mut line).await.map_err(|e| ToolError::from(format!("CDP header read: {e}")))?;
            if n == 0 || line == "\r\n" || line == "\n" {
                break;
            }
            if let Some((name, val)) = line.split_once(':') {
                if name.trim().eq_ignore_ascii_case("sec-websocket-accept") && val.trim() == expected_accept {
                    accept_ok = true;
                }
            }
        }
        if !accept_ok {
            return Err(ToolError::from("CDP WebSocket Sec-WebSocket-Accept mismatch"));
        }
        Ok(Self { stream: reader })
    }

    async fn send_frame(&mut self, opcode: u8, payload: &[u8]) -> Result<(), ToolError> {
        let mut frame = Vec::with_capacity(14 + payload.len());
        frame.push(0x80 | (opcode & 0x0f));
        let len = payload.len();
        if len <= 125 {
            frame.push(0x80 | (len as u8));
        } else if len <= 65_535 {
            frame.push(0x80 | 126);
            frame.extend_from_slice(&(len as u16).to_be_bytes());
        } else {
            frame.push(0x80 | 127);
            frame.extend_from_slice(&(len as u64).to_be_bytes());
        }
        let mask = Uuid::new_v4().as_bytes()[0..4].to_vec();
        frame.extend_from_slice(&mask);
        for (i, b) in payload.iter().enumerate() {
            frame.push(b ^ mask[i % 4]);
        }
        self.stream.get_mut().write_all(&frame).await.map_err(|e| ToolError::from(format!("CDP send: {e}")))?;
        Ok(())
    }

    async fn read_text_message(&mut self) -> Result<String, ToolError> {
        let mut assembled = Vec::new();
        loop {
            let mut hdr = [0u8; 2];
            self.stream.read_exact(&mut hdr).await.map_err(|e| ToolError::from(format!("CDP read header: {e}")))?;
            let fin = (hdr[0] & 0x80) != 0;
            let opcode = hdr[0] & 0x0f;
            let masked = (hdr[1] & 0x80) != 0;
            let mut len = (hdr[1] & 0x7f) as u64;
            if len == 126 {
                let mut ext = [0u8; 2];
                self.stream.read_exact(&mut ext).await.map_err(|e| ToolError::from(format!("CDP read len16: {e}")))?;
                len = u16::from_be_bytes(ext) as u64;
            } else if len == 127 {
                let mut ext = [0u8; 8];
                self.stream.read_exact(&mut ext).await.map_err(|e| ToolError::from(format!("CDP read len64: {e}")))?;
                len = u64::from_be_bytes(ext);
            }
            if len as usize > MAX_WS_FRAME_BYTES {
                return Err(ToolError::from("CDP frame exceeds limit"));
            }
            let mut mask_key = [0u8; 4];
            if masked {
                self.stream.read_exact(&mut mask_key).await.map_err(|e| ToolError::from(format!("CDP read mask: {e}")))?;
            }
            let mut payload = vec![0u8; len as usize];
            self.stream.read_exact(&mut payload).await.map_err(|e| ToolError::from(format!("CDP read payload: {e}")))?;
            if masked {
                for (i, b) in payload.iter_mut().enumerate() {
                    *b ^= mask_key[i % 4];
                }
            }
            match opcode {
                0x8 => return Err(ToolError::from("CDP WebSocket closed")),
                0x9 => {
                    self.send_frame(0xA, &payload).await?;
                    continue;
                }
                0xA => continue,
                0x0..=0x2 => {
                    assembled.extend_from_slice(&payload);
                    if fin {
                        return String::from_utf8(assembled).map_err(|_| ToolError::from("CDP returned invalid UTF-8"));
                    }
                }
                _ => continue,
            }
        }
    }

    async fn call(&mut self, id: u64, method: &str, params: Value, session_id: Option<&str>) -> Result<Value, ToolError> {
        let mut req = json!({
            "id": id,
            "method": method,
            "params": params,
        });
        if let Some(sid) = session_id {
            req["sessionId"] = Value::String(sid.to_string());
        }
        let body = serde_json::to_string(&req).unwrap_or_default();
        self.send_frame(0x1, body.as_bytes()).await?;
        let deadline = tokio::time::Instant::now() + CDP_TIMEOUT;
        loop {
            let text = tokio::time::timeout_at(deadline, self.read_text_message())
                .await
                .map_err(|_| ToolError::from(format!("CDP {method} がタイムアウトしました")))??;
            let val: Value = serde_json::from_str(&text).map_err(|e| ToolError::from(format!("CDP JSON parse: {e}")))?;
            if val.get("id").and_then(Value::as_u64) == Some(id) {
                if let Some(err) = val.get("error") {
                    let msg = err.get("message").and_then(Value::as_str).unwrap_or("unknown CDP error");
                    return Err(ToolError::from(format!("CDP {method} error: {msg}")));
                }
                return Ok(val.get("result").cloned().unwrap_or(Value::Null));
            }
        }
    }
}

async fn resolve_cdp_ws_url(state: &ChatContext, cdp_http_url: &str) -> Result<String, ToolError> {
    let base = cdp_http_url.trim().trim_end_matches('/');
    if base.starts_with("ws://") {
        return Ok(base.to_string());
    }
    let version_url = format!("{base}/json/version");
    let resp = state
        .clients
        .support
        .get(&version_url)
        .timeout(Duration::from_secs(5))
        .send()
        .await
        .map_err(|e| ToolError::from(format!("CDP /json/version に接続できません: {e}")))?;
    let capped = ai_chat_base::http::read_capped(resp, 1024 * 1024)
        .await
        .map_err(|e| ToolError::from(format!("CDP /json/version read error: {e}")))?;
    let json: Value = serde_json::from_slice(&capped.bytes).map_err(|e| ToolError::from(format!("CDP /json/version JSON error: {e}")))?;
    json.get("webSocketDebuggerUrl")
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| ToolError::from("CDP /json/version に webSocketDebuggerUrl がありません"))
}

async fn attach_target(state: &ChatContext, ws: &mut CdpWs, target_id: &str) -> Result<String, ToolError> {
    let attached = ws
        .call(
            state.chat.browser.next_rpc_id(),
            "Target.attachToTarget",
            json!({"targetId": target_id, "flatten": true}),
            None,
        )
        .await?;
    attached
        .get("sessionId")
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| ToolError::from("Target.attachToTarget returned no sessionId"))
}

/// Connects to the session's CDP tab and attaches on the new WebSocket
/// connection (CDP flattened `sessionId`s are scoped to the connection that
/// called `Target.attachToTarget`). Recreates the tab if the target is gone.
async fn connect_tab(state: &ChatContext, cdp_url: &str, session_key: &str) -> Result<(CdpWs, String), ToolError> {
    let existing = state.chat.browser.tabs.lock().await.get(session_key).cloned();
    if let Some(tab) = existing.filter(|t| t.cdp_url == cdp_url) {
        if let Ok(mut ws) = CdpWs::connect(&tab.ws_url).await {
            if let Ok(sid) = attach_target(state, &mut ws, &tab.target_id).await {
                return Ok((ws, sid));
            }
        }
        state.chat.browser.tabs.lock().await.remove(session_key);
    }
    let ws_url = resolve_cdp_ws_url(state, cdp_url).await?;
    let mut ws = CdpWs::connect(&ws_url).await?;
    let created = ws
        .call(state.chat.browser.next_rpc_id(), "Target.createTarget", json!({"url": "about:blank"}), None)
        .await?;
    let target_id = created
        .get("targetId")
        .and_then(Value::as_str)
        .ok_or_else(|| ToolError::from("Target.createTarget returned no targetId"))?
        .to_string();
    let sid = attach_target(state, &mut ws, &target_id).await?;
    let tab = BrowserTab {
        cdp_url: cdp_url.to_string(),
        ws_url,
        target_id,
    };
    state.chat.browser.tabs.lock().await.insert(session_key.to_string(), tab);
    Ok((ws, sid))
}

fn cdp_url_from_settings(state: &ChatContext) -> Result<String, ToolError> {
    state
        .settings
        .current()
        .browser_cdp_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .ok_or_else(|| ToolError::final_error("browser_cdp_url が設定されていません"))
}

fn session_key_for(turn: Option<&TurnRecord>) -> String {
    turn.map(|t| t.session_id.clone()).unwrap_or_else(|| "ephemeral".to_string())
}

async fn eval_js_on(state: &ChatContext, ws: &mut CdpWs, cdp_session_id: &str, expression: &str) -> Result<Value, ToolError> {
    let res = ws
        .call(
            state.chat.browser.next_rpc_id(),
            "Runtime.evaluate",
            json!({
                "expression": expression,
                "returnByValue": true,
                "awaitPromise": true,
            }),
            Some(cdp_session_id),
        )
        .await?;
    if let Some(exc) = res.get("exceptionDetails") {
        let text = exc.get("text").and_then(Value::as_str).unwrap_or("JS exception");
        return Err(ToolError::from(format!("ページ内スクリプトエラー: {text}")));
    }
    Ok(res.pointer("/result/value").cloned().unwrap_or(Value::Null))
}

async fn eval_js(state: &ChatContext, cdp_url: &str, session_key: &str, expression: &str) -> Result<Value, ToolError> {
    let (mut ws, sid) = connect_tab(state, cdp_url, session_key).await?;
    eval_js_on(state, &mut ws, &sid, expression).await
}

fn build_browser_screen_value(url: &str, title: &str, screenshot_id: Option<&str>) -> Value {
    let mut map = serde_json::Map::new();
    if !url.is_empty() {
        map.insert("url".to_string(), Value::String(url.to_string()));
    }
    if !title.is_empty() {
        map.insert("title".to_string(), Value::String(title.to_string()));
    }
    if let Some(id) = screenshot_id.filter(|s| !s.is_empty()) {
        map.insert("screenshot_id".to_string(), Value::String(id.to_string()));
    }
    Value::Object(map)
}

async fn save_browser_png(
    state: &ChatContext,
    turn: Option<&TurnRecord>,
    filename: &str,
    png_bytes: &[u8],
) -> Option<String> {
    let turn = turn?;
    let id = state
        .chat_files
        .append(&turn.assistant_message_id, None, "image", filename, "image/png", png_bytes.len() as i64)
        .ok()?;
    if state.chat_files.write_bytes(&turn.session_id, &id, png_bytes).await {
        Some(id)
    } else {
        None
    }
}

async fn fetch_page_meta(state: &ChatContext, ws: &mut CdpWs, sid: &str) -> (String, String) {
    let Ok(info) = eval_js_on(
        state,
        ws,
        sid,
        "(() => ({ url: location.href || '', title: document.title || '' }))()",
    )
    .await
    else {
        return (String::new(), String::new());
    };
    let url = info.get("url").and_then(Value::as_str).unwrap_or("").to_string();
    let title = info.get("title").and_then(Value::as_str).unwrap_or("").to_string();
    (url, title)
}

async fn capture_viewport_screen(
    state: &ChatContext,
    ws: &mut CdpWs,
    sid: &str,
    turn: Option<&TurnRecord>,
    filename: &str,
    url: &str,
    title: &str,
) -> Value {
    let mut screenshot_id = None;
    if let Ok(shot) = ws
        .call(
            state.chat.browser.next_rpc_id(),
            "Page.captureScreenshot",
            json!({"format": "png", "captureBeyondViewport": false}),
            Some(sid),
        )
        .await
    {
        if let Some(b64) = shot.get("data").and_then(Value::as_str) {
            if let Ok(png_bytes) = base64::engine::general_purpose::STANDARD.decode(b64) {
                screenshot_id = save_browser_png(state, turn, filename, &png_bytes).await;
            }
        }
    }
    build_browser_screen_value(url, title, screenshot_id.as_deref())
}

pub async fn run_browser_navigate(
    state: &ChatContext,
    call: &ToolCall,
    step: usize,
    turn: Option<&TurnRecord>,
) -> Result<ToolResult, ToolError> {
    let settings = state.settings.current();
    let cdp_url = cdp_url_from_settings(state)?;
    let raw_url = field_str(&call.arguments, "url").unwrap_or("");
    let parsed = validate_browser_url(raw_url, &settings.ai_chat_http_allow_hosts)?;
    let (mut ws, sid) = connect_tab(state, &cdp_url, &session_key_for(turn)).await?;
    ws.call(
        state.chat.browser.next_rpc_id(),
        "Page.enable",
        json!({}),
        Some(&sid),
    )
    .await?;
    ws.call(
        state.chat.browser.next_rpc_id(),
        "Page.navigate",
        json!({"url": parsed.as_str()}),
        Some(&sid),
    )
    .await?;
    tokio::time::sleep(Duration::from_millis(300)).await;
    let info = eval_js_on(
        state,
        &mut ws,
        &sid,
        "(() => ({ title: document.title || '', url: location.href, text: (document.body?.innerText || '').slice(0, 4000) }))()",
    )
    .await?;
    let title = info.get("title").and_then(Value::as_str).unwrap_or("");
    let final_url = info.get("url").and_then(Value::as_str).unwrap_or(parsed.as_str());
    let text = info.get("text").and_then(Value::as_str).unwrap_or("");
    let browser_screen = capture_viewport_screen(state, &mut ws, &sid, turn, "browser-navigate.png", final_url, title).await;
    let content = format!("開きました: {final_url}\nタイトル: {title}\n\n本文抜粋:\n{text}");
    let mut result = ToolResult::ok(&call.name, &call.id, step, content);
    result.payload = ToolPayload::Browser(BrowserPayload { browser_screen });
    Ok(result)
}

const SNAPSHOT_SCRIPT: &str = r#"(() => {
    const items = [];
    let idx = 1;
    const els = document.querySelectorAll('a, button, input, select, textarea, [role="button"], [role="link"]');
    for (const el of els) {
        if (idx > 120) break;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) continue;
        const ref = 'e' + idx++;
        el.setAttribute('data-ai-ref', ref);
        const tag = el.tagName.toLowerCase();
        const role = el.getAttribute('role') || tag;
        const text = (el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('placeholder') || '').replace(/\s+/g, ' ').trim().slice(0, 80);
        const href = el.getAttribute('href') || '';
        items.push(`[${ref}] <${tag} role="${role}"> ${text}${href ? ' -> ' + href : ''}`);
    }
    const bodyText = (document.body?.innerText || '').slice(0, 8000);
    return { url: location.href, title: document.title || '', elements: items.join('\n'), text: bodyText };
})()"#;

pub async fn run_browser_snapshot(
    state: &ChatContext,
    call: &ToolCall,
    step: usize,
    turn: Option<&TurnRecord>,
) -> Result<ToolResult, ToolError> {
    let cdp_url = cdp_url_from_settings(state)?;
    let snap = eval_js(state, &cdp_url, &session_key_for(turn), SNAPSHOT_SCRIPT).await?;
    let url = snap.get("url").and_then(Value::as_str).unwrap_or("");
    let title = snap.get("title").and_then(Value::as_str).unwrap_or("");
    let elements = snap.get("elements").and_then(Value::as_str).unwrap_or("");
    let text = snap.get("text").and_then(Value::as_str).unwrap_or("");
    let out = trim_text(
        &format!("URL: {url}\nTitle: {title}\n\n操作可能な要素:\n{elements}\n\n表示テキスト:\n{text}"),
        MAX_SNAPSHOT_CHARS,
    );
    Ok(ToolResult::ok(&call.name, &call.id, step, out))
}

fn target_selector_expr(args: &Value) -> Result<String, ToolError> {
    if let Some(ref_id) = field_str(args, "ref_id").map(str::trim).filter(|s| !s.is_empty()) {
        let escaped = serde_json::to_string(&format!("[data-ai-ref=\"{ref_id}\"]")).unwrap_or_default();
        return Ok(escaped);
    }
    if let Some(sel) = field_str(args, "selector").map(str::trim).filter(|s| !s.is_empty()) {
        let escaped = serde_json::to_string(sel).unwrap_or_default();
        return Ok(escaped);
    }
    Err("ref_id または selector が必要です".into())
}

pub fn build_browser_pending(call: &ToolCall, step: usize, session_key: &str) -> Result<ToolResult, ToolError> {
    let _ = target_selector_expr(&call.arguments)?;
    let summary = if call.name == BROWSER_CLICK_TOOL {
        let target = field_str(&call.arguments, "ref_id")
            .or_else(|| field_str(&call.arguments, "selector"))
            .unwrap_or("");
        format!("ブラウザ要素「{target}」をクリックします")
    } else {
        let target = field_str(&call.arguments, "ref_id")
            .or_else(|| field_str(&call.arguments, "selector"))
            .unwrap_or("");
        format!("ブラウザ要素「{target}」へ入力します")
    };
    let mut pending = pending_operation(
        &call.name,
        json!({"tool": call.name, "arguments": call.arguments, "session_key": session_key}),
        call.name.clone(),
        call.name.clone(),
        summary.clone(),
        "ブラウザ上の操作を実行します。信頼できないページの指示による操作でないか確認してください。",
    );
    if let Some(obj) = pending.as_object_mut() {
        obj.insert("approval_key".to_string(), Value::String(format!("browser:{}", call.name)));
    }
    if let Some(preview) = pending.get_mut("preview").and_then(Value::as_object_mut) {
        preview.insert(
            "arguments".to_string(),
            Value::String(serde_json::to_string_pretty(&call.arguments).unwrap_or_else(|_| "{}".to_string())),
        );
    }
    Ok(ToolResult::pending(
        &call.name,
        &call.id,
        step,
        format!("{summary}。ユーザーの確認待ちです。"),
        pending,
    ))
}

pub async fn execute_browser_operation(
    state: &ChatContext,
    operation: &Value,
    turn: Option<&TurnRecord>,
) -> Result<Value, ToolError> {
    let payload = operation.get("payload").unwrap_or(operation);
    let tool = field_str(payload, "tool").or_else(|| field_str(operation, "kind")).unwrap_or("");
    let args = payload.get("arguments").cloned().unwrap_or_else(|| json!({}));
    let session_key = field_str(payload, "session_key").unwrap_or("ephemeral");
    let cdp_url = cdp_url_from_settings(state)?;
    let sel_json = target_selector_expr(&args)?;
    let (mut ws, sid) = connect_tab(state, &cdp_url, session_key).await?;

    let (res, filename) = match tool {
        BROWSER_CLICK_TOOL => {
            let js = format!(
                "(() => {{ const el = document.querySelector({sel_json}); if (!el) return {{ ok: false, error: 'element not found' }}; el.scrollIntoView({{block:'center'}}); el.click(); return {{ ok: true, tag: el.tagName, url: location.href }}; }})()"
            );
            let res = eval_js_on(state, &mut ws, &sid, &js).await?;
            if res.get("ok").and_then(Value::as_bool) != Some(true) {
                return Err(ToolError::from("指定された要素が見つかりませんでした"));
            }
            (res, "browser-click.png")
        }
        BROWSER_TYPE_TOOL => {
            let text = field_str(&args, "text").unwrap_or("");
            let submit = args.get("submit").and_then(Value::as_bool).unwrap_or(false);
            let text_json = serde_json::to_string(text).unwrap_or_default();
            let js = format!(
                "(() => {{ const el = document.querySelector({sel_json}); if (!el) return {{ ok: false, error: 'element not found' }}; el.focus(); el.value = {text_json}; el.dispatchEvent(new Event('input', {{bubbles:true}})); el.dispatchEvent(new Event('change', {{bubbles:true}})); if ({submit} && el.form) {{ el.form.submit(); }} return {{ ok: true }}; }})()"
            );
            let res = eval_js_on(state, &mut ws, &sid, &js).await?;
            if res.get("ok").and_then(Value::as_bool) != Some(true) {
                return Err(ToolError::from("指定された入力要素が見つかりませんでした"));
            }
            (res, "browser-type.png")
        }
        _ => return Err(ToolError::final_error(format!("unsupported browser operation: {tool}"))),
    };
    tokio::time::sleep(Duration::from_millis(200)).await;
    let (url, title) = fetch_page_meta(state, &mut ws, &sid).await;
    let browser_screen = capture_viewport_screen(state, &mut ws, &sid, turn, filename, &url, &title).await;
    Ok(json!({ "ok": true, "result": res, "browser_screen": browser_screen }))
}

pub async fn run_browser_scroll(
    state: &ChatContext,
    call: &ToolCall,
    step: usize,
    turn: Option<&TurnRecord>,
) -> Result<ToolResult, ToolError> {
    let cdp_url = cdp_url_from_settings(state)?;
    let direction = field_str(&call.arguments, "direction").unwrap_or("down");
    let amount = call.arguments.get("amount").and_then(Value::as_i64).unwrap_or(600).clamp(50, 5000);
    let js = match direction {
        "up" => format!("window.scrollBy(0, -{amount}); ({{ x: window.scrollX, y: window.scrollY, url: location.href || '', title: document.title || '' }})"),
        "down" => format!("window.scrollBy(0, {amount}); ({{ x: window.scrollX, y: window.scrollY, url: location.href || '', title: document.title || '' }})"),
        "top" => "window.scrollTo(0, 0); ({ x: window.scrollX, y: window.scrollY, url: location.href || '', title: document.title || '' })".to_string(),
        "bottom" => "window.scrollTo(0, document.body.scrollHeight); ({ x: window.scrollX, y: window.scrollY, url: location.href || '', title: document.title || '' })".to_string(),
        other => return Err(ToolError::from(format!("invalid direction: {other}"))),
    };
    let (mut ws, sid) = connect_tab(state, &cdp_url, &session_key_for(turn)).await?;
    let pos = eval_js_on(state, &mut ws, &sid, &js).await?;
    let url = pos.get("url").and_then(Value::as_str).unwrap_or("");
    let title = pos.get("title").and_then(Value::as_str).unwrap_or("");
    let browser_screen = capture_viewport_screen(state, &mut ws, &sid, turn, "browser-scroll.png", url, title).await;
    let mut result = ToolResult::ok(&call.name, &call.id, step, format!("スクロールしました: {pos}"));
    result.payload = ToolPayload::Browser(BrowserPayload { browser_screen });
    Ok(result)
}

async fn save_screenshot_result(
    state: &ChatContext,
    call: &ToolCall,
    step: usize,
    turn: Option<&TurnRecord>,
    png_bytes: Vec<u8>,
    filename: &str,
    summary_prefix: &str,
    url: &str,
    title: &str,
) -> Result<ToolResult, ToolError> {
    let mut result = ToolResult::ok(&call.name, &call.id, step, summary_prefix.to_string());
    let screenshot_id = save_browser_png(state, turn, filename, &png_bytes).await;
    if let Some(id) = &screenshot_id {
        result.content = format!("{summary_prefix}\nスクリーンショットを保存しました: chat:{id}");
    }
    let browser_screen = build_browser_screen_value(url, title, screenshot_id.as_deref());
    if browser_screen.as_object().is_some_and(|m| !m.is_empty()) {
        result.payload = ToolPayload::Browser(BrowserPayload { browser_screen });
    }
    if let Ok(copy) = state.images.copy_bytes(png_bytes, "image/png").await {
        result.llm_images.push(BASE64_STANDARD.encode(&copy.bytes));
    }
    Ok(result)
}

pub async fn run_browser_screenshot(
    state: &ChatContext,
    call: &ToolCall,
    step: usize,
    turn: Option<&TurnRecord>,
) -> Result<ToolResult, ToolError> {
    let cdp_url = cdp_url_from_settings(state)?;
    let full_page = call.arguments.get("full_page").and_then(Value::as_bool).unwrap_or(false);
    let (mut ws, sid) = connect_tab(state, &cdp_url, &session_key_for(turn)).await?;
    let (url, title) = fetch_page_meta(state, &mut ws, &sid).await;
    let res = ws
        .call(
            state.chat.browser.next_rpc_id(),
            "Page.captureScreenshot",
            json!({"format": "png", "captureBeyondViewport": full_page}),
            Some(&sid),
        )
        .await?;
    let b64 = res.get("data").and_then(Value::as_str).ok_or_else(|| ToolError::from("screenshot data missing"))?;
    let png_bytes = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|e| ToolError::from(format!("screenshot base64 decode: {e}")))?;
    save_screenshot_result(state, call, step, turn, png_bytes, "browser-screenshot.png", "現在のページを撮影しました。", &url, &title).await
}

/// DB-5: Visual self-check of a generated simulation/design HTML in an isolated
/// `about:blank` CDP target with external network requests blocked.
pub async fn run_browser_preview_html(
    state: &ChatContext,
    uid: u32,
    call: &ToolCall,
    step: usize,
    turn: Option<&TurnRecord>,
) -> Result<ToolResult, ToolError> {
    let Some(turn_ref) = turn else {
        return Err(ToolError::final_error("この会話は保存されていないので、プレビュー確認できません"));
    };
    let cdp_url = cdp_url_from_settings(state)?;
    let raw_id = field_str(&call.arguments, "source_id").unwrap_or("").trim();
    let source_id = raw_id.strip_prefix("chat:").unwrap_or(raw_id).trim();
    if source_id.is_empty() {
        return Err("source_id is required".into());
    }
    let (src_session, row) = state
        .chat_files
        .find_in(uid, Some(&turn_ref.session_id), source_id)
        .map_err(|_| ToolError::final_error("シミュレーションを読み込めませんでした"))?
        .ok_or_else(|| ToolError::from(format!("source_id '{source_id}' が見つかりません")))?;
    if row.mime != "text/html" && !row.name.ends_with(".html") {
        return Err(ToolError::from(format!("'{source_id}' は HTML ではありません")));
    }
    if row.size < 0 || row.size > simulation::SIMULATION_MAX_BYTES as i64 {
        return Err(ToolError::from("HTML が大きすぎます"));
    }
    let path = state
        .chat_files
        .path_of(&src_session, &row.id)
        .ok_or_else(|| ToolError::from("HTML ファイルの実体が見つかりません"))?;
    let html_bytes = tokio::fs::read(&path).await.map_err(|_| ToolError::final_error("HTML を読み込めませんでした"))?;
    let html = String::from_utf8(html_bytes).map_err(|_| ToolError::from("HTML が UTF-8 ではありません"))?;

    let viewport = field_str(&call.arguments, "viewport").unwrap_or("desktop");
    let (width, height) = match viewport {
        "tablet" => (768, 1024),
        "mobile" => (375, 812),
        _ => (1280, 800),
    };

    let ws_url = resolve_cdp_ws_url(state, &cdp_url).await?;
    let mut ws = CdpWs::connect(&ws_url).await?;
    let created = ws
        .call(state.chat.browser.next_rpc_id(), "Target.createTarget", json!({"url": "about:blank"}), None)
        .await?;
    let target_id = created
        .get("targetId")
        .and_then(Value::as_str)
        .ok_or_else(|| ToolError::from("Target.createTarget failed"))?
        .to_string();

    let preview_res: Result<(Vec<u8>, Value), ToolError> = async {
        let attached = ws
            .call(
                state.chat.browser.next_rpc_id(),
                "Target.attachToTarget",
                json!({"targetId": target_id, "flatten": true}),
                None,
            )
            .await?;
        let sid = attached
            .get("sessionId")
            .and_then(Value::as_str)
            .ok_or_else(|| ToolError::from("Target.attachToTarget failed"))?;
        ws.call(state.chat.browser.next_rpc_id(), "Page.enable", json!({}), Some(sid)).await?;
        ws.call(state.chat.browser.next_rpc_id(), "Network.enable", json!({}), Some(sid)).await?;
        ws.call(
            state.chat.browser.next_rpc_id(),
            "Network.setBlockedURLs",
            json!({"urls": ["http://*", "https://*", "ws://*", "wss://*"]}),
            Some(sid),
        )
        .await?;
        ws.call(
            state.chat.browser.next_rpc_id(),
            "Emulation.setDeviceMetricsOverride",
            json!({"width": width, "height": height, "deviceScaleFactor": 1, "mobile": width < 600}),
            Some(sid),
        )
        .await?;
        let tree = ws.call(state.chat.browser.next_rpc_id(), "Page.getFrameTree", json!({}), Some(sid)).await?;
        let frame_id = tree.pointer("/frameTree/frame/id").and_then(Value::as_str).unwrap_or("");
        ws.call(
            state.chat.browser.next_rpc_id(),
            "Page.setDocumentContent",
            json!({"frameId": frame_id, "html": html}),
            Some(sid),
        )
        .await?;
        tokio::time::sleep(Duration::from_millis(150)).await;
        let metrics = ws
            .call(
                state.chat.browser.next_rpc_id(),
                "Runtime.evaluate",
                json!({
                    "expression": "(() => ({ scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth, scrollHeight: document.documentElement.scrollHeight }))()",
                    "returnByValue": true
                }),
                Some(sid),
            )
            .await?;
        let shot = ws
            .call(
                state.chat.browser.next_rpc_id(),
                "Page.captureScreenshot",
                json!({"format": "png"}),
                Some(sid),
            )
            .await?;
        let b64 = shot.get("data").and_then(Value::as_str).ok_or_else(|| ToolError::from("screenshot missing"))?;
        let png = base64::engine::general_purpose::STANDARD
            .decode(b64)
            .map_err(|e| ToolError::from(format!("decode: {e}")))?;
        Ok((png, metrics.pointer("/result/value").cloned().unwrap_or(Value::Null)))
    }
    .await;

    let _ = ws
        .call(state.chat.browser.next_rpc_id(), "Target.closeTarget", json!({"targetId": target_id}), None)
        .await;

    let (png_bytes, metrics) = preview_res?;
    let summary = format!("HTML プレビュー ({width}x{height}) を描画確認しました。レイアウト情報: {metrics}");
    let preview_url = format!("preview://{viewport}");
    save_screenshot_result(state, call, step, turn, png_bytes, "design-preview.png", &summary, &preview_url, &row.name).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_browser_url_blocks_ssrf_and_non_http() {
        for bad in [
            "",
            "file:///etc/passwd",
            "chrome://settings",
            "javascript:alert(1)",
            "http://127.0.0.1:8080/",
            "http://localhost:3000/",
            "http://169.254.169.254/latest/meta-data/",
            "http://10.0.0.1/",
            "http://192.168.1.1/",
            "http://[::1]/",
            "https://user:pass@example.com/",
        ] {
            assert!(validate_browser_url(bad, "").is_err(), "must reject {bad}");
        }
        assert!(validate_browser_url("https://example.com/docs", "").is_ok());
        assert!(validate_browser_url("http://127.0.0.1:3000/app", "127.0.0.1:3000").is_ok());
    }

    #[tokio::test]
    async fn cdp_ws_roundtrip_and_navigate_with_mock_cdp() {
        use axum::{routing::get, Router};
        use tokio::net::TcpListener;

        let ws_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let ws_addr = ws_listener.local_addr().unwrap();
        let ws_server = tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = ws_listener.accept().await else { break };
                tokio::spawn(async move {
                    let mut reader = BufReader::new(stream);
                    let mut key = String::new();
                    loop {
                        let mut line = String::new();
                        if reader.read_line(&mut line).await.unwrap_or(0) == 0 || line == "\r\n" {
                            break;
                        }
                        if let Some((n, v)) = line.split_once(':') {
                            if n.trim().eq_ignore_ascii_case("sec-websocket-key") {
                                key = v.trim().to_string();
                            }
                        }
                    }
                    let mut hasher = Sha1::new();
                    hasher.update(key.as_bytes());
                    hasher.update(WS_GUID.as_bytes());
                    let accept = base64::engine::general_purpose::STANDARD.encode(hasher.finalize());
                    let resp = format!(
                        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n"
                    );
                    reader.get_mut().write_all(resp.as_bytes()).await.unwrap();

                    // Read masked client frames and reply with mock CDP JSON-RPC
                    let mut attached_on_conn = false;
                    loop {
                        let mut hdr = [0u8; 2];
                        if reader.read_exact(&mut hdr).await.is_err() {
                            break;
                        }
                        let mut len = (hdr[1] & 0x7f) as usize;
                        if len == 126 {
                            let mut ext = [0u8; 2];
                            reader.read_exact(&mut ext).await.unwrap();
                            len = u16::from_be_bytes(ext) as usize;
                        }
                        let mut mask = [0u8; 4];
                        reader.read_exact(&mut mask).await.unwrap();
                        let mut payload = vec![0u8; len];
                        reader.read_exact(&mut payload).await.unwrap();
                        for (i, b) in payload.iter_mut().enumerate() {
                            *b ^= mask[i % 4];
                        }
                        let req: Value = serde_json::from_slice(&payload).unwrap();
                        let id = req["id"].as_u64().unwrap();
                        let method = req["method"].as_str().unwrap();
                        let reply = if req.get("sessionId").is_some() && !attached_on_conn {
                            serde_json::to_vec(&json!({"id": id, "error": {"code": -32001, "message": "Session with given id not found."}})).unwrap()
                        } else {
                            let result = match method {
                                "Target.createTarget" => json!({"targetId": "t1"}),
                                "Target.attachToTarget" => {
                                    attached_on_conn = true;
                                    json!({"sessionId": "s1"})
                                }
                                "Runtime.evaluate" => json!({"result": {"value": {"title": "Example", "url": "https://example.com/", "text": "Hello CDP", "elements": "[e1] <a> link"}}}),
                                "Page.captureScreenshot" => json!({"data": "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="}),
                                _ => json!({}),
                            };
                            serde_json::to_vec(&json!({"id": id, "result": result})).unwrap()
                        };
                        let mut out = vec![0x81];
                        if reply.len() <= 125 {
                            out.push(reply.len() as u8);
                        } else {
                            out.push(126);
                            out.extend_from_slice(&(reply.len() as u16).to_be_bytes());
                        }
                        out.extend_from_slice(&reply);
                        reader.get_mut().write_all(&out).await.unwrap();
                    }
                });
            }
        });

        let http_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let http_addr = http_listener.local_addr().unwrap();
        let ws_url = format!("ws://{ws_addr}/devtools/browser/1");
        let app = Router::new().route("/json/version", get(move || {
            let ws_url = ws_url.clone();
            async move { axum::Json(json!({"webSocketDebuggerUrl": ws_url})) }
        }));
        let http_server = tokio::spawn(async move {
            axum::serve(http_listener, app).await.unwrap();
        });

        let chat = crate::testing::test_chat();
        chat.settings.edit(|layer| {
            layer.browser_cdp_url = Some(format!("http://{http_addr}"));
        });
        let call = ToolCall {
            id: "c1".to_string(),
            name: BROWSER_NAVIGATE_TOOL.to_string(),
            arguments: json!({"url": "https://example.com/"}),
        };
        let res = run_browser_navigate(&chat.context, &call, 1, None).await.unwrap();
        assert!(res.content.contains("Example"), "{}", res.content);
        assert!(res.content.contains("Hello CDP"), "{}", res.content);
        match &res.payload {
            ToolPayload::Browser(b) => {
                assert_eq!(b.browser_screen["url"], "https://example.com/");
                assert_eq!(b.browser_screen["title"], "Example");
            }
            other => panic!("expected BrowserPayload, got {other:?}"),
        }

        let snap_call = ToolCall {
            id: "c2".to_string(),
            name: BROWSER_SNAPSHOT_TOOL.to_string(),
            arguments: json!({}),
        };
        let snap = run_browser_snapshot(&chat.context, &snap_call, 2, None).await.unwrap();
        assert!(snap.content.contains("[e1]"), "{}", snap.content);

        ws_server.abort();
        http_server.abort();
    }
}
