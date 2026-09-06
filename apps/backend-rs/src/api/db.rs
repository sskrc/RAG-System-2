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
}

/// Resolve `uuid` to a readable on-disk path, enforcing the same visibility
/// rules as the regular file download endpoint. Returns a ready-made error
/// response when the caller may not see the file (404 rather than 403 so the
/// existence of other users' files is not revealed).
fn resolve_visible_db_path(
    headers: &axum::http::HeaderMap,
    state: &super::ApiState,
    uuid: &str,
) -> Result<std::path::PathBuf, axum::response::Response> {
    let uid = extract_uid(headers);
    let inode = match state.metadata.get_inode_by_uuid(uuid) {
        Ok(Some(inode)) => inode,
        Ok(None) => return Err((StatusCode::NOT_FOUND, "File not found").into_response()),
        Err(e) => return Err((StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response()),
    };
    if !check_visible(state, &inode, uid) {
        return Err((StatusCode::NOT_FOUND, "File not found").into_response());
    }
    state
        .storage
        .get_read_path(uuid)
        .or_else(|| state.metadata.get_local_path(inode.id))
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
    Connection::open_with_flags(
        uri,
        OpenFlags::SQLITE_OPEN_READ_ONLY
            | OpenFlags::SQLITE_OPEN_NO_MUTEX
            | OpenFlags::SQLITE_OPEN_URI,
    )
}

/// Quote an SQL identifier with double quotes (`"` doubled inside).
fn quote_identifier(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

pub async fn list_tables(
    headers: axum::http::HeaderMap,
    Path(uuid): Path<String>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    let db_path = match resolve_visible_db_path(&headers, &state, &uuid) {
        Ok(path) => path,
        Err(response) => return response,
    };

    let conn = match open_user_database_readonly(&db_path) {
        Ok(c) => c,
        Err(e) => {
            return (
                StatusCode::BAD_REQUEST,
                format!("Failed to open database: {}", e),
            )
                .into_response()
        }
    };

    let mut stmt = match conn
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    {
        Ok(s) => s,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };

    let table_names: Vec<String> = match stmt.query_map([], |row| row.get(0)) {
        Ok(iter) => iter.filter_map(|r| r.ok()).collect(),
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };

    (
        StatusCode::OK,
        Json(TableList {
            tables: table_names,
        }),
    )
        .into_response()
}

pub async fn get_table_data(
    headers: axum::http::HeaderMap,
    Path((uuid, table)): Path<(String, String)>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    let db_path = match resolve_visible_db_path(&headers, &state, &uuid) {
        Ok(path) => path,
        Err(response) => return response,
    };

    let conn = match open_user_database_readonly(&db_path) {
        Ok(c) => c,
        Err(e) => {
            return (
                StatusCode::BAD_REQUEST,
                format!("Failed to open database: {}", e),
            )
                .into_response()
        }
    };

    // Table names come from sqlite_master (any identifier is legal there);
    // quoting makes reserved words and digit-leading names work and keeps the
    // identifier position from ever being interpreted as SQL.
    if table.is_empty() || table.contains('\0') {
        return (StatusCode::BAD_REQUEST, "Invalid table name").into_response();
    }
    let quoted_table = quote_identifier(&table);

    let mut stmt = match conn.prepare(&format!("SELECT * FROM {} LIMIT 100", quoted_table)) {
        Ok(s) => s,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };

    let col_count = stmt.column_count();
    let col_names: Vec<String> = stmt
        .column_names()
        .into_iter()
        .map(|s| s.to_string())
        .collect();

    let rows_iter = match stmt.query_map([], |row| {
        let mut row_data = Vec::with_capacity(col_count);
        for i in 0..col_count {
            let val = match row.get_ref(i) {
                Ok(rusqlite::types::ValueRef::Null) => serde_json::Value::Null,
                Ok(rusqlite::types::ValueRef::Integer(val)) => {
                    serde_json::Value::Number(val.into())
                }
                Ok(rusqlite::types::ValueRef::Real(f)) => serde_json::Number::from_f64(f)
                    .map(serde_json::Value::Number)
                    .unwrap_or(serde_json::Value::Null),
                Ok(rusqlite::types::ValueRef::Text(t)) => {
                    serde_json::Value::String(String::from_utf8_lossy(t).into_owned())
                }
                Ok(rusqlite::types::ValueRef::Blob(b)) => {
                    serde_json::Value::String(format!("<Blob {} bytes>", b.len()))
                }
                Err(_) => serde_json::Value::Null,
            };
            row_data.push(val);
        }
        Ok(row_data)
    }) {
        Ok(iter) => iter,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };

    let rows: Vec<Vec<serde_json::Value>> = rows_iter.filter_map(|r| r.ok()).collect();
    (
        StatusCode::OK,
        Json(TableContent {
            columns: col_names,
            rows,
        }),
    )
        .into_response()
}
