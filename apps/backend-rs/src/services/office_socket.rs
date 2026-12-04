//! A view of an Office document of its own, on the office server's socket
//! (claude-sheet-collabora-2026-12-04.md A-2): the chat's spreadsheet tools
//! join the document as one more editor, as a browser's Collabora page does.
//! What they change shows at once in every page that has the document open,
//! and the office server saves it through WOPI as it saves the others.
//!
//! The lines are the ones the office server's own page sends (Collabora
//! 26.04; checked on dev 2026-12-05): `coolclient`, `load url=`, then `uno
//! <command> <json>`, `gettextselection`, `status` and `save`. They are the
//! page's protocol, not a published API, so the office server's image is held
//! at one digest and a new one is tried against this before it is taken.
//!
//! The document's queue keeps the order of the lines: a selection read right
//! after a `uno` command that moved the cursor reads where it moved to (20 of 20
//! on dev, about 50 ms a round trip).

use futures::{SinkExt, StreamExt};
use serde_json::Value;
use std::time::Duration;
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};

/// How long a document may take to load.
const LOAD_TIMEOUT: Duration = Duration::from_secs(60);
/// How long one answer may take once the document is loaded.
const ANSWER_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OfficeError {
    /// The office server did not take the connection.
    Unreachable(String),
    /// It refused the document (`error: cmd=load …`), or the socket closed.
    Refused(String),
    /// An answer did not come in time.
    Timeout(&'static str),
}

impl std::fmt::Display for OfficeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Unreachable(why) => write!(f, "the office server could not be reached: {why}"),
            Self::Refused(why) => write!(f, "the office server refused: {why}"),
            Self::Timeout(what) => write!(f, "the office server did not answer in time ({what})"),
        }
    }
}

/// One sheet of a spreadsheet, as `status:` names it: the last column and row
/// that hold anything, counted from 0.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SheetStatus {
    pub name: String,
    pub last_column: u32,
    pub last_row: u32,
}

/// What `status:` says of a document.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DocStatus {
    /// `spreadsheet`, `text`, `presentation` or `drawing`.
    pub kind: String,
    pub readonly: bool,
    pub sheets: Vec<SheetStatus>,
}

/// A `status:` line, read.
pub fn parse_status(line: &str) -> Option<DocStatus> {
    let json: Value = serde_json::from_str(line.strip_prefix("status:")?.trim()).ok()?;
    let number = |value: &Value, key: &str| value.get(key).and_then(Value::as_u64).map(|n| n as u32).unwrap_or(0);
    let sheets = json
        .get("parts")
        .and_then(Value::as_array)
        .map(|parts| {
            parts
                .iter()
                .map(|part| SheetStatus {
                    name: part.get("name").and_then(Value::as_str).unwrap_or_default().to_string(),
                    last_column: number(part, "lastcolumn"),
                    last_row: number(part, "lastrow"),
                })
                .collect()
        })
        .unwrap_or_default();
    Some(DocStatus {
        kind: json.get("type").and_then(Value::as_str).unwrap_or_default().to_string(),
        readonly: json.get("readonly").and_then(Value::as_bool).unwrap_or(false),
        sheets,
    })
}

/// How a `save` ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Saved {
    /// Written: the office server puts it through WOPI.
    Written,
    /// Nothing had changed since the last save.
    Unmodified,
}

/// The office server's answer to `.uno:Save`.
fn save_outcome(line: &str) -> Option<Result<Saved, String>> {
    let json: Value = serde_json::from_str(line.strip_prefix("unocommandresult:")?.trim()).ok()?;
    if json.get("commandName").and_then(Value::as_str) != Some(".uno:Save") {
        return None;
    }
    let success = matches!(json.get("success"), Some(Value::Bool(true))) || json.get("success").and_then(Value::as_str) == Some("true");
    if success {
        return Some(Ok(Saved::Written));
    }
    if json.pointer("/result/value").and_then(Value::as_str) == Some("unmodified") {
        return Some(Ok(Saved::Unmodified));
    }
    Some(Err(json.pointer("/result/value").and_then(Value::as_str).unwrap_or("not saved").to_string()))
}

/// A view of one document on the office server's socket. Dropped, the socket
/// closes and the office server lets the view go (and saves the document when
/// it was the last one, as it does for a page).
pub struct OfficeView {
    socket: WebSocketStream<MaybeTlsStream<TcpStream>>,
    /// The status the document was loaded with.
    pub status: DocStatus,
}

impl OfficeView {
    /// `ws_url`: the office server's socket for the document
    /// (`…/cool/ws?WOPISrc=…&access_token=…`); `wopi_src`: the document's WOPI
    /// URL as the office server reaches it; `lang`: the view's language, which
    /// is how what is typed is read (numbers, dates, a formula's separators).
    pub async fn open(ws_url: &str, wopi_src: &str, lang: &str) -> Result<Self, OfficeError> {
        let request = ws_url.into_client_request().map_err(|error| OfficeError::Unreachable(error.to_string()))?;
        let (socket, _) = tokio::time::timeout(ANSWER_TIMEOUT, tokio_tungstenite::connect_async(request))
            .await
            .map_err(|_| OfficeError::Timeout("connect"))?
            .map_err(|error| OfficeError::Unreachable(error.to_string()))?;
        let mut view = OfficeView { socket, status: DocStatus { kind: String::new(), readonly: true, sheets: Vec::new() } };
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis();
        view.send(format!("coolclient 0.1 {now} 1")).await?;
        view.send(format!("load url={} lang={lang}", url::form_urlencoded::byte_serialize(wopi_src.as_bytes()).collect::<String>())).await?;
        let line = view.wait_for(|line| line.starts_with("status:") || line.starts_with("error:"), LOAD_TIMEOUT, "load").await?;
        if line.starts_with("error:") {
            return Err(OfficeError::Refused(line));
        }
        view.status = parse_status(&line).ok_or_else(|| OfficeError::Refused(format!("unreadable status: {}", line.chars().take(120).collect::<String>())))?;
        Ok(view)
    }

    async fn send(&mut self, line: String) -> Result<(), OfficeError> {
        self.socket.send(Message::Text(line)).await.map_err(|error| OfficeError::Refused(error.to_string()))
    }

    /// The next text line `wanted` takes, the others passed over (tiles,
    /// state changes, the other views' news). An `error:` line about a
    /// command of this view ends the wait as a refusal.
    async fn wait_for(&mut self, wanted: impl Fn(&str) -> bool, within: Duration, what: &'static str) -> Result<String, OfficeError> {
        let deadline = tokio::time::Instant::now() + within;
        loop {
            let next = tokio::time::timeout_at(deadline, self.socket.next()).await.map_err(|_| OfficeError::Timeout(what))?;
            match next {
                Some(Ok(Message::Text(line))) if wanted(&line) => return Ok(line),
                Some(Ok(Message::Text(line))) if line.starts_with("error: cmd=") && !line.starts_with("error: cmd=storage kind=") => {
                    return Err(OfficeError::Refused(line));
                }
                Some(Ok(Message::Close(frame))) => return Err(OfficeError::Refused(frame.map(|frame| frame.reason.to_string()).unwrap_or_else(|| "closed".to_string()))),
                Some(Ok(_)) => {}
                Some(Err(error)) => return Err(OfficeError::Refused(error.to_string())),
                None => return Err(OfficeError::Refused("closed".to_string())),
            }
        }
    }

    /// A UNO command, with its arguments (`{"Name": {"type": …, "value": …}}`).
    pub async fn uno(&mut self, command: &str, arguments: &Value) -> Result<(), OfficeError> {
        let arguments = if arguments.as_object().is_some_and(|object| object.is_empty()) { String::new() } else { format!(" {arguments}") };
        self.send(format!("uno {command}{arguments}")).await
    }

    /// What is selected now, as plain text: a spreadsheet's cells as lines of
    /// tab-separated values.
    pub async fn selected_text(&mut self) -> Result<String, OfficeError> {
        self.send("gettextselection mimetype=text/plain;charset=utf-8".to_string()).await?;
        let line = self.wait_for(|line| line.starts_with("textselectioncontent:"), ANSWER_TIMEOUT, "selection").await?;
        Ok(line["textselectioncontent:".len()..].trim_start_matches(['\n', ' ']).to_string())
    }

    /// The document's status now (a sheet added since it was loaded, say).
    pub async fn refresh_status(&mut self) -> Result<&DocStatus, OfficeError> {
        self.send("status".to_string()).await?;
        let line = self.wait_for(|line| line.starts_with("status:"), ANSWER_TIMEOUT, "status").await?;
        if let Some(status) = parse_status(&line) {
            self.status = status;
        }
        Ok(&self.status)
    }

    /// Saves the document if it changed. The office server answers when it
    /// has the document written; its WOPI PutFile follows (within a quarter
    /// of a second on dev), so a caller that reads the stored file waits for
    /// the file to change.
    pub async fn save(&mut self) -> Result<Saved, OfficeError> {
        self.send("save dontTerminateEdit=1 dontSaveIfUnmodified=1".to_string()).await?;
        let line = self.wait_for(|line| save_outcome(line).is_some(), ANSWER_TIMEOUT, "save").await?;
        save_outcome(&line).unwrap_or(Err("not saved".to_string())).map_err(OfficeError::Refused)
    }

    /// Closes the view.
    pub async fn close(mut self) {
        let _ = self.socket.close(None).await;
    }
}

/// Plain text of selected cells (`gettextselection`), as rows of cells: tab
/// between cells, a line between rows, a cell that holds a tab, a line or a
/// quote in double quotes (a quote in it doubled).
pub fn cells_of_text(text: &str) -> Vec<Vec<String>> {
    let mut rows = Vec::new();
    let mut row = Vec::new();
    let mut cell = String::new();
    let mut chars = text.chars().peekable();
    let mut quoted = false;
    let mut at_cell_start = true;
    while let Some(c) = chars.next() {
        if quoted {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    cell.push('"');
                } else {
                    quoted = false;
                }
            } else {
                cell.push(c);
            }
            continue;
        }
        match c {
            '"' if at_cell_start => {
                quoted = true;
                at_cell_start = false;
            }
            '\t' => {
                row.push(std::mem::take(&mut cell));
                at_cell_start = true;
            }
            '\r' => {}
            '\n' => {
                row.push(std::mem::take(&mut cell));
                rows.push(std::mem::take(&mut row));
                at_cell_start = true;
            }
            _ => {
                cell.push(c);
                at_cell_start = false;
            }
        }
    }
    if !cell.is_empty() || !row.is_empty() {
        row.push(cell);
        rows.push(row);
    }
    rows
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_status_names_the_sheets_and_how_far_each_is_filled() {
        let line = r#"status: {"type": "spreadsheet","selectedpart": "0","parts": [{ "visible": 1, "name": "sheet-spike", "lastcolumn": 10, "lastrow": 9}, { "visible": 1, "name": "売上 2026", "lastcolumn": 1, "lastrow": 1}],"readonly": false,"lastrow": 9}"#;
        let status = parse_status(line).unwrap();
        assert_eq!(status.kind, "spreadsheet");
        assert!(!status.readonly);
        assert_eq!(status.sheets, vec![SheetStatus { name: "sheet-spike".into(), last_column: 10, last_row: 9 }, SheetStatus { name: "売上 2026".into(), last_column: 1, last_row: 1 }]);
    }

    #[test]
    fn a_save_is_written_unmodified_or_refused() {
        assert_eq!(save_outcome(r#"unocommandresult: {"commandName":".uno:Save","result":{"type":"boolean"},"success":true,"wasModified":true}"#), Some(Ok(Saved::Written)));
        assert_eq!(save_outcome(r#"unocommandresult: {"commandName":".uno:Save","result":{"type":"string","value":"unmodified"},"success":false}"#), Some(Ok(Saved::Unmodified)));
        assert!(matches!(save_outcome(r#"unocommandresult: {"commandName":".uno:Save","result":{"type":"string","value":"io"},"success":false}"#), Some(Err(_))));
        assert_eq!(save_outcome(r#"unocommandresult: {"commandName":".uno:Undo","success":true}"#), None);
    }

    #[test]
    fn selected_cells_are_rows_of_tab_separated_cells() {
        assert_eq!(cells_of_text("品目\t単価\nりんご\t120\n"), vec![vec!["品目", "単価"], vec!["りんご", "120"]]);
        assert_eq!(cells_of_text("\"a\tb\"\t\"say \"\"hi\"\"\"\n\"two\nlines\"\tx"), vec![vec!["a\tb", "say \"hi\""], vec!["two\nlines", "x"]]);
        assert_eq!(cells_of_text("\t\n"), vec![vec!["", ""]]);
    }
}
