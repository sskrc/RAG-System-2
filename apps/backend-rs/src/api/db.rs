use axum::{
    extract::{Path, State},
    http::StatusCode,
    response::IntoResponse,
    Json,
};
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use std::sync::Arc;

#[derive(Serialize)]
pub struct TableList {
    pub tables: Vec<String>,
}

#[derive(Serialize)]
pub struct TableContent {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<serde_json::Value>>,
}

pub async fn list_tables(
    _headers: axum::http::HeaderMap,
    Path(uuid): Path<String>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    println!("SQLite: Listing tables for uuid={}", uuid);
    let db_path = match state.storage.get_read_path(&uuid) {
        Some(path) => {
            println!("SQLite: Resolved path: {:?}", path);
            path
        }
        None => {
            println!("SQLite: Path not found for uuid={}", uuid);
            return (StatusCode::NOT_FOUND, "File not found").into_response();
        }
    };

    // Open connection in read-only mode
    let conn = match Connection::open_with_flags(
        &db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) {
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
        Err(e) => {
            println!("SQLite: Query error: {}", e);
            return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response();
        }
    };

    println!("SQLite: Found {} tables", table_names.len());

    (
        StatusCode::OK,
        Json(TableList {
            tables: table_names,
        }),
    )
        .into_response()
}

pub async fn get_table_data(
    _headers: axum::http::HeaderMap,
    Path((uuid, table)): Path<(String, String)>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    let db_path = match state.storage.get_read_path(&uuid) {
        Some(path) => path,
        None => return (StatusCode::NOT_FOUND, "File not found").into_response(),
    };

    let conn = match Connection::open_with_flags(
        &db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) {
        Ok(c) => c,
        Err(e) => {
            return (
                StatusCode::BAD_REQUEST,
                format!("Failed to open database: {}", e),
            )
                .into_response()
        }
    };

    // Secure table name: ensure it only contains alpha-numeric or underscore
    if !table.chars().all(|c| c.is_alphanumeric() || c == '_') {
        return (StatusCode::BAD_REQUEST, "Invalid table name").into_response();
    }

    let mut stmt = match conn.prepare(&format!("SELECT * FROM {} LIMIT 100", table)) {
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
