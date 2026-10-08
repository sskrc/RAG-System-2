use axum::{
    extract::{Path, State},
    http::StatusCode,
    response::IntoResponse,
    Json,
};
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use std::sync::Arc;

use super::util::{check_visible, extract_uid};

#[derive(Serialize)]
pub struct TableList {
    pub tables: Vec<String>,
}

#[derive(Serialize)]
pub struct TableContent {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<serde_json::Value>>,
    /// Columns or rows were left out to keep the answer small.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub truncated: bool,
}

// What a preview of a user's SQLite file may cost. A small crafted file could
// make SQLite build values of any size (a computed column, a value read
// whole), copied again into the answer, with nothing bounding the answer or
// how many ran at once (security-review-2026-10-07.md SC-7).

/// SQLite's own limit on one value (`SQLITE_LIMIT_LENGTH`): a larger value
/// fails the query instead of being built.
const USER_DATABASE_MAX_VALUE: i32 = 16 * 1024 * 1024;
/// The most of one text cell a preview shows.
const PREVIEW_CELL_BYTES: usize = 4 * 1024;
/// The most text an answer carries in all; the rows after that are left out.
const PREVIEW_MAX_BYTES: usize = 8 * 1024 * 1024;
/// The most columns previewed. Each costs two result columns, and SQLite
/// allows 2000 in a result.
const PREVIEW_MAX_COLUMNS: usize = 500;
/// The most table names listed.
const PREVIEW_MAX_TABLES: usize = 10_000;

/// Resolve `uuid` to a readable on-disk path, enforcing the same visibility
/// rules as the regular file download endpoint. Returns a ready-made error
/// response when the caller may not see the file (404 rather than 403 so the
/// existence of other users' files is not revealed).
fn resolve_visible_db_path(
    headers: &axum::http::HeaderMap,
    state: &super::ApiState,
    uuid: &str,
) -> Result<crate::storage::local_read::LocalRead, axum::response::Response> {
    let uid = extract_uid(headers);
    let inode = match state.metadata.get_inode_by_uuid(uuid) {
        Ok(Some(inode)) => inode,
        Ok(None) => return Err((StatusCode::NOT_FOUND, "File not found").into_response()),
        Err(e) => return Err((StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response()),
    };
    if !check_visible(state, &inode, uid) {
        return Err((StatusCode::NOT_FOUND, "File not found").into_response());
    }
    // As its backend opened it (security-review-2026-10-06.md SR-91).
    crate::storage::local_read::local_read(&state.storage, state.metadata.as_ref(), Some(uuid), inode.id)
        .ok_or_else(|| (StatusCode::NOT_FOUND, "File not found").into_response())
}

/// Open a user-supplied SQLite file for preview. Besides read-only, the
/// connection is `immutable`: SQLite then skips locking and journal/WAL
/// handling entirely, which removes a whole class of attack surface (hostile
/// `-wal` / `-journal` sidecars, lock files) and never writes next to the file.
fn open_user_database_readonly(db_path: &std::path::Path) -> rusqlite::Result<Connection> {
    let path = db_path.to_string_lossy();
    // file: URIs percent-encode `?` and `#` so a path containing them is not
    // parsed as query/fragment.
    let encoded = path.replace('%', "%25").replace('?', "%3F").replace('#', "%23");
    let uri = format!("file:{encoded}?immutable=1&mode=ro");
    let conn = Connection::open_with_flags(
        uri,
        OpenFlags::SQLITE_OPEN_READ_ONLY
            | OpenFlags::SQLITE_OPEN_NO_MUTEX
            | OpenFlags::SQLITE_OPEN_URI,
    )?;
    // The file's schema is the uploader's: no value larger than this, no
    // function in it that is not marked harmless, and the defensive mode that
    // keeps a hostile schema from corrupting what SQLite reads (SC-7).
    conn.set_limit(rusqlite::limits::Limit::SQLITE_LIMIT_LENGTH, USER_DATABASE_MAX_VALUE);
    conn.set_db_config(rusqlite::config::DbConfig::SQLITE_DBCONFIG_DEFENSIVE, true)?;
    conn.pragma_update(None, "trusted_schema", "OFF")?;
    Ok(conn)
}

/// Quote an SQL identifier with double quotes (`"` doubled inside).
fn quote_identifier(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

/// How long one preview request may run SQL against a user's file. The
/// file's schema is the uploader's: a view over an endless recursive CTE
/// (or an expensive generated column) otherwise kept a tokio worker thread
/// spinning forever, and a share link let anyone start more (PA-12).
const USER_DATABASE_BUDGET: std::time::Duration = std::time::Duration::from_secs(2);

/// Run `work` against the user's database on a blocking thread, interrupted
/// once [`USER_DATABASE_BUDGET`] runs out. SQL errors (including the
/// interrupt) come back as ready responses.
async fn with_user_database<T: Send + 'static>(
    db_path: std::path::PathBuf,
    work: impl FnOnce(&Connection) -> Result<T, axum::response::Response> + Send + 'static,
) -> Result<T, axum::response::Response> {
    let (handle_tx, handle_rx) = tokio::sync::oneshot::channel();
    // One of a few heavy reads at a time (SC-7), held by the thread that
    // reads, so a client that goes away does not free the slot early.
    let Some(slot) = crate::common::heavy_read::enter().await else {
        return Err(crate::common::heavy_read::busy());
    };
    let task = tokio::task::spawn_blocking(move || {
        let _slot = slot;
        let conn = open_user_database_readonly(&db_path).map_err(|e| {
            (StatusCode::BAD_REQUEST, format!("Failed to open database: {e}")).into_response()
        })?;
        let _ = handle_tx.send(conn.get_interrupt_handle());
        work(&conn)
    });
    let watchdog = tokio::spawn(async move {
        if let Ok(handle) = handle_rx.await {
            tokio::time::sleep(USER_DATABASE_BUDGET).await;
            // A no-op once the connection is closed.
            handle.interrupt();
        }
    });
    let outcome = task.await;
    watchdog.abort();
    outcome.unwrap_or_else(|e| {
        Err((StatusCode::INTERNAL_SERVER_ERROR, format!("database preview failed: {e}")).into_response())
    })
}

/// A query error as a response: running out of budget is the uploader's
/// file, not the server, so it is 422 and says so.
fn query_error(error: rusqlite::Error) -> axum::response::Response {
    if error.sqlite_error_code() == Some(rusqlite::ErrorCode::OperationInterrupted) {
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            "The query took too long and was stopped",
        )
            .into_response();
    }
    if error.sqlite_error_code() == Some(rusqlite::ErrorCode::TooBig) {
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            "A value in the table is too large to preview",
        )
            .into_response();
    }
    (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response()
}

/// The names of the file's ordinary tables — the only things a preview
/// reads. Views, virtual tables' shadow names and triggers are the
/// uploader's code, not data.
fn table_names(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' LIMIT {PREVIEW_MAX_TABLES}"
    ))?;
    let names = stmt.query_map([], |row| row.get(0))?.collect();
    names
}

/// The columns `SELECT *` would give, each with whether SQLite computes it on
/// every read (a virtual generated column). A computed column is the
/// uploader's expression, so a preview names it but does not run it.
fn table_columns(conn: &Connection, table: &str) -> rusqlite::Result<Vec<(String, bool)>> {
    let mut stmt = conn.prepare("SELECT name, hidden FROM pragma_table_xinfo(?1)")?;
    let rows = stmt.query_map([table], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)))?;
    let mut columns = Vec::new();
    for row in rows {
        let (name, hidden) = row?;
        match hidden {
            // A virtual table's hidden column: not in `SELECT *`.
            1 => continue,
            2 => columns.push((name, true)),
            _ => columns.push((name, false)),
        }
    }
    Ok(columns)
}

/// A text cell as the preview shows it: at most [`PREVIEW_CELL_BYTES`].
fn preview_text(bytes: &[u8]) -> String {
    if bytes.len() <= PREVIEW_CELL_BYTES {
        return String::from_utf8_lossy(bytes).into_owned();
    }
    let mut text = String::from_utf8_lossy(&bytes[..PREVIEW_CELL_BYTES]).into_owned();
    text.push('…');
    text
}

pub async fn list_tables(
    headers: axum::http::HeaderMap,
    Path(uuid): Path<String>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    let db = match resolve_visible_db_path(&headers, &state, &uuid) {
        Ok(db) => db,
        Err(response) => return response,
    };
    match with_user_database(db.path().to_path_buf(), |conn| table_names(conn).map_err(query_error)).await {
        Ok(tables) => (StatusCode::OK, Json(TableList { tables })).into_response(),
        Err(response) => response,
    }
}

pub async fn get_table_data(
    headers: axum::http::HeaderMap,
    Path((uuid, table)): Path<(String, String)>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    let db = match resolve_visible_db_path(&headers, &state, &uuid) {
        Ok(db) => db,
        Err(response) => return response,
    };
    if table.is_empty() || table.contains('\0') {
        return (StatusCode::BAD_REQUEST, "Invalid table name").into_response();
    }
    match with_user_database(db.path().to_path_buf(), move |conn| read_table(conn, &table)).await {
        Ok(content) => (StatusCode::OK, Json(content)).into_response(),
        Err(response) => response,
    }
}

/// The first 100 rows of `table`, which has to be one of [`table_names`].
fn read_table(conn: &Connection, table: &str) -> Result<TableContent, axum::response::Response> {
    read_table_within(conn, table, PREVIEW_MAX_BYTES)
}

fn read_table_within(
    conn: &Connection,
    table: &str,
    max_bytes: usize,
) -> Result<TableContent, axum::response::Response> {
    // A view would run the uploader's SQL (PA-12); only ordinary tables are
    // read. 404 like an unknown table.
    if !table_names(conn).map_err(query_error)?.iter().any(|name| name == table) {
        return Err((StatusCode::NOT_FOUND, "No such table").into_response());
    }
    let mut columns = table_columns(conn, table).map_err(query_error)?;
    let mut truncated = columns.len() > PREVIEW_MAX_COLUMNS;
    columns.truncate(PREVIEW_MAX_COLUMNS);
    if columns.is_empty() {
        return Ok(TableContent { columns: Vec::new(), rows: Vec::new(), truncated });
    }
    // Two results per column: its type, and its value - except a blob, which
    // is only measured (SQLite reads a blob's length without its bytes), and
    // a computed column, which is not run. Table and column names come from
    // the file (any identifier is legal there); quoting keeps them from ever
    // being read as SQL.
    let select: Vec<String> = columns
        .iter()
        .map(|(name, computed)| {
            if *computed {
                "'generated', NULL".to_string()
            } else {
                let column = quote_identifier(name);
                format!("typeof({column}), CASE WHEN typeof({column}) = 'blob' THEN length({column}) ELSE {column} END")
            }
        })
        .collect();
    let mut stmt = conn
        .prepare(&format!("SELECT {} FROM {} LIMIT 100", select.join(", "), quote_identifier(table)))
        .map_err(query_error)?;

    let mut rows = Vec::new();
    let mut text_bytes = 0usize;
    let mut cursor = stmt.query([]).map_err(query_error)?;
    // An interrupted step is an error: stop there rather than answering with
    // the rows read so far as if that were the table.
    while let Some(row) = cursor.next().map_err(query_error)? {
        if text_bytes > max_bytes {
            truncated = true;
            break;
        }
        let mut values = Vec::with_capacity(columns.len());
        for index in 0..columns.len() {
            let kind: String = row.get(index * 2).unwrap_or_default();
            let value = match (kind.as_str(), row.get_ref(index * 2 + 1)) {
                ("generated", _) => serde_json::Value::String("<generated>".to_string()),
                ("blob", Ok(rusqlite::types::ValueRef::Integer(length))) => {
                    serde_json::Value::String(format!("<Blob {length} bytes>"))
                }
                (_, Ok(rusqlite::types::ValueRef::Integer(value))) => serde_json::Value::Number(value.into()),
                (_, Ok(rusqlite::types::ValueRef::Real(value))) => serde_json::Number::from_f64(value)
                    .map(serde_json::Value::Number)
                    .unwrap_or(serde_json::Value::Null),
                (_, Ok(rusqlite::types::ValueRef::Text(text))) => {
                    let text = preview_text(text);
                    text_bytes += text.len();
                    serde_json::Value::String(text)
                }
                _ => serde_json::Value::Null,
            };
            values.push(value);
        }
        rows.push(values);
    }
    Ok(TableContent {
        columns: columns.into_iter().map(|(name, _)| name).collect(),
        rows,
        truncated,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn database_with(sql: &str) -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!("rag-db-preview-{}.sqlite", uuid::Uuid::new_v4()));
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(sql).unwrap();
        path
    }

    /// PA-12: a view is not previewed (it would run the uploader's SQL), and
    /// even a table whose rows are expensive is stopped by the budget.
    #[tokio::test]
    async fn a_preview_only_reads_tables_and_stops_at_the_budget() {
        let path = database_with(
            "CREATE TABLE t(x); INSERT INTO t VALUES (1), (2);
             CREATE VIEW v AS WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c) SELECT x FROM c WHERE x < 0;",
        );
        let tables = with_user_database(path.clone(), |conn| table_names(conn).map_err(query_error))
            .await
            .unwrap();
        assert_eq!(tables, ["t"]);
        let content = with_user_database(path.clone(), |conn| read_table(conn, "t")).await.unwrap();
        assert_eq!(content.rows.len(), 2);
        let refused = with_user_database(path.clone(), |conn| read_table(conn, "v")).await.err().unwrap();
        assert_eq!(refused.status(), StatusCode::NOT_FOUND);

        // The budget itself: the same endless CTE, run directly.
        let started = std::time::Instant::now();
        let stopped = with_user_database(path.clone(), |conn| {
            conn.query_row(
                "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c) SELECT x FROM c WHERE x < 0",
                [],
                |row| row.get::<_, i64>(0),
            )
            .map_err(query_error)
        })
        .await
        .err()
        .unwrap();
        assert_eq!(stopped.status(), StatusCode::UNPROCESSABLE_ENTITY);
        assert!(started.elapsed() < USER_DATABASE_BUDGET * 3, "{:?}", started.elapsed());
        let _ = std::fs::remove_file(&path);
    }

    /// security-review-2026-10-07.md SC-7: a computed column is named but not
    /// run, a blob is measured but not read, and a long text is cut.
    #[tokio::test]
    async fn a_preview_runs_no_computed_column_and_reads_no_blob() {
        let path = database_with(
            "CREATE TABLE t(a, b BLOB, c TEXT, g GENERATED ALWAYS AS (zeroblob(200000000)) VIRTUAL);
             INSERT INTO t(a, b, c) VALUES (1, zeroblob(20000000), replace(hex(zeroblob(5000)), '0', 'x'));
             INSERT INTO t(a, b, c) VALUES (NULL, x'0102', 'short');",
        );
        let content = with_user_database(path.clone(), |conn| read_table(conn, "t")).await.unwrap();
        assert_eq!(content.columns, ["a", "b", "c", "g"]);
        assert!(!content.truncated);
        let first = &content.rows[0];
        assert_eq!(first[0], serde_json::json!(1));
        // Larger than SQLite's value limit, and still fine: never read.
        assert_eq!(first[1], serde_json::json!("<Blob 20000000 bytes>"));
        let text = first[2].as_str().unwrap();
        assert!(text.ends_with('…') && text.len() <= PREVIEW_CELL_BYTES + '…'.len_utf8(), "{}", text.len());
        assert_eq!(first[3], serde_json::json!("<generated>"));
        let second = &content.rows[1];
        assert_eq!(second[0], serde_json::Value::Null);
        assert_eq!(second[1], serde_json::json!("<Blob 2 bytes>"));
        assert_eq!(second[2], serde_json::json!("short"));
        let _ = std::fs::remove_file(&path);
    }

    /// A text larger than SQLite's value limit is refused, not built.
    #[tokio::test]
    async fn a_value_past_the_limit_is_refused() {
        let path = database_with(&format!(
            "CREATE TABLE big(x TEXT); INSERT INTO big VALUES (replace(hex(zeroblob({})), '0', 'y'));",
            USER_DATABASE_MAX_VALUE / 2 + 1
        ));
        let refused = with_user_database(path.clone(), |conn| read_table(conn, "big")).await.err().unwrap();
        assert_eq!(refused.status(), StatusCode::UNPROCESSABLE_ENTITY);
        let _ = std::fs::remove_file(&path);
    }

    /// The answer stops taking rows once its text passes the budget.
    #[tokio::test]
    async fn rows_past_the_budget_are_left_out() {
        let path = database_with(
            "CREATE TABLE t(x TEXT);
             WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 10)
             INSERT INTO t SELECT replace(hex(zeroblob(2048)), '0', 'z') FROM n;",
        );
        let content = with_user_database(path.clone(), |conn| read_table_within(conn, "t", 9000)).await.unwrap();
        assert!(content.truncated);
        assert!(content.rows.len() < 10 && !content.rows.is_empty(), "{}", content.rows.len());
        let whole = with_user_database(path.clone(), |conn| read_table(conn, "t")).await.unwrap();
        assert_eq!(whole.rows.len(), 10);
        assert!(!whole.truncated);
        let _ = std::fs::remove_file(&path);
    }
}
