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
    let task = tokio::task::spawn_blocking(move || {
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
    (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response()
}

/// The names of the file's ordinary tables — the only things a preview
/// reads. Views, virtual tables' shadow names and triggers are the
/// uploader's code, not data.
fn table_names(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    let mut stmt = conn
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")?;
    let names = stmt.query_map([], |row| row.get(0))?.collect();
    names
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
    // A view would run the uploader's SQL (PA-12); only ordinary tables are
    // read. 404 like an unknown table.
    if !table_names(conn).map_err(query_error)?.iter().any(|name| name == table) {
        return Err((StatusCode::NOT_FOUND, "No such table").into_response());
    }
    // Table names come from sqlite_master (any identifier is legal there);
    // quoting makes reserved words and digit-leading names work and keeps the
    // identifier position from ever being interpreted as SQL.
    let quoted_table = quote_identifier(table);
    let mut stmt = conn
        .prepare(&format!("SELECT * FROM {} LIMIT 100", quoted_table))
        .map_err(query_error)?;

    let col_count = stmt.column_count();
    let col_names: Vec<String> = stmt
        .column_names()
        .into_iter()
        .map(|s| s.to_string())
        .collect();

    let rows = stmt
        .query_map([], |row| {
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
        })
        .map_err(query_error)?
        // An interrupted step is an error row: stop there rather than
        // answering with the rows read so far as if that were the table.
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(query_error)?;
    Ok(TableContent {
        columns: col_names,
        rows,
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
}
