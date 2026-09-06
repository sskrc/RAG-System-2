use super::*;
use std::sync::Mutex;
use std::time::SystemTime;

// ---------------------------------------------------------------------------
// サーバー側 pending operation ストア
//
// AI が作成した確認待ち操作はここに登録し、承認エンドポイントは
// クライアントが送ってきた operation JSON ではなく、登録済みの内容だけを
// 実行する。expected_sha256 等の安全項目をクライアント側で改変できない
// ようにするための仕組み。
// ---------------------------------------------------------------------------

const MAX_PENDING_OPERATIONS: usize = 1000;

struct PendingRecord {
    operation: Value,
    uid: u32,
    created_at: Instant,
}

fn pending_store() -> &'static Mutex<HashMap<String, PendingRecord>> {
    static STORE: OnceLock<Mutex<HashMap<String, PendingRecord>>> = OnceLock::new();
    STORE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn pending_operation_ttl() -> Duration {
    let secs = std::env::var("AI_PENDING_OPERATION_TTL_SECS")
        .ok()
        .and_then(|value| value.trim().parse::<u64>().ok())
        .filter(|value| *value > 0)
        .unwrap_or(6 * 60 * 60);
    Duration::from_secs(secs)
}

fn prune_pending_locked(store: &mut HashMap<String, PendingRecord>) {
    let ttl = pending_operation_ttl();
    store.retain(|_, record| record.created_at.elapsed() < ttl);
    while store.len() >= MAX_PENDING_OPERATIONS {
        let Some(oldest) = store
            .iter()
            .min_by_key(|(_, record)| record.created_at)
            .map(|(key, _)| key.clone())
        else {
            break;
        };
        store.remove(&oldest);
    }
}

pub(super) fn register_pending_operation(pending: &Value, uid: u32) {
    let Some(operation_id) = field_str(pending, "operation_id").map(str::to_string) else {
        return;
    };
    let Ok(mut store) = pending_store().lock() else {
        return;
    };
    prune_pending_locked(&mut store);
    store.insert(
        operation_id,
        PendingRecord {
            operation: pending.clone(),
            uid,
            created_at: Instant::now(),
        },
    );
}

/// 登録済みの pending operation を取り出す(取り出した時点でストアから消える)。
/// 実行に失敗した場合は `restore_pending_operation` で戻せる。
pub(super) fn take_pending_operation(operation_id: &str, uid: u32) -> Result<Value, String> {
    let operation_id = operation_id.trim();
    if operation_id.is_empty() {
        return Err("operation_id がありません。".to_string());
    }
    let mut store = pending_store()
        .lock()
        .map_err(|_| "pending operation store is unavailable".to_string())?;
    prune_pending_locked(&mut store);
    let Some(record) = store.get(operation_id) else {
        return Err(
            "この確認待ち操作はサーバーに存在しないか期限切れです。AI に再度依頼して新しい確認待ち操作を作成してください。"
                .to_string(),
        );
    };
    if record.uid != uid {
        return Err("この確認待ち操作を実行する権限がありません。".to_string());
    }
    Ok(store
        .remove(operation_id)
        .map(|record| record.operation)
        .unwrap_or(Value::Null))
}

pub(super) fn restore_pending_operation(operation: Value, uid: u32) {
    register_pending_operation(&operation, uid);
}

// ---------------------------------------------------------------------------
// read 追跡ストア (編集前読み込みの強制)
//
// read_file / open_original_file がテキストを読んだ時点で
// (uid, 正規化パス) → 全文 SHA-256 を記録する。編集提案時に
// 「読んでいる」かつ「読んだ時から内容が変わっていない」ことを検証する。
// ---------------------------------------------------------------------------

const MAX_READ_RECORDS: usize = 5000;

struct ReadRecord {
    sha256: String,
    recorded_at: Instant,
}

fn read_store() -> &'static Mutex<HashMap<(u32, String), ReadRecord>> {
    static STORE: OnceLock<Mutex<HashMap<(u32, String), ReadRecord>>> = OnceLock::new();
    STORE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn read_record_ttl() -> Duration {
    let secs = std::env::var("AI_EDIT_READ_RECORD_TTL_SECS")
        .ok()
        .and_then(|value| value.trim().parse::<u64>().ok())
        .filter(|value| *value > 0)
        .unwrap_or(6 * 60 * 60);
    Duration::from_secs(secs)
}

pub(super) fn edit_require_read_enabled() -> bool {
    env_flag_enabled("AI_EDIT_REQUIRE_READ", true)
}

pub(super) fn record_file_read(uid: u32, path: &str, sha256: &str) {
    let Ok(mut store) = read_store().lock() else {
        return;
    };
    let ttl = read_record_ttl();
    store.retain(|_, record| record.recorded_at.elapsed() < ttl);
    while store.len() >= MAX_READ_RECORDS {
        let Some(oldest) = store
            .iter()
            .min_by_key(|(_, record)| record.recorded_at)
            .map(|(key, _)| key.clone())
        else {
            break;
        };
        store.remove(&oldest);
    }
    store.insert(
        (uid, normalize_virtual_path(path)),
        ReadRecord {
            sha256: sha256.to_string(),
            recorded_at: Instant::now(),
        },
    );
}

pub(super) fn forget_file_read(uid: u32, path: &str) {
    if let Ok(mut store) = read_store().lock() {
        store.remove(&(uid, normalize_virtual_path(path)));
    }
}

pub(super) fn verify_read_before_edit(
    uid: u32,
    path: &str,
    current_sha256: &str,
) -> Result<(), String> {
    if !edit_require_read_enabled() {
        return Ok(());
    }
    let key = (uid, normalize_virtual_path(path));
    let store = read_store()
        .lock()
        .map_err(|_| "read record store is unavailable".to_string())?;
    let Some(record) = store
        .get(&key)
        .filter(|record| record.recorded_at.elapsed() < read_record_ttl())
    else {
        return Err(format!(
            "編集の前に read_file で {} を読んでください。読まずに編集提案はできません。",
            key.1
        ));
    };
    if record.sha256 != current_sha256 {
        return Err(format!(
            "{} は最後に read_file した時点から内容が変わっています。read_file で再読込してから編集を作成し直してください。",
            key.1
        ));
    }
    Ok(())
}

/// Require that a destructive op (delete/move) target a file the model has
/// actually read this session. Unlike `verify_read_before_edit` this does not
/// hash-compare, so it also applies to binary files; callers skip directories
/// (which cannot be `read_file`'d). Gated by the same `AI_EDIT_REQUIRE_READ`
/// flag so prompt-injection can't delete/move files the model never inspected.
pub(super) fn verify_read_before_destructive(
    uid: u32,
    path: &str,
    action: &str,
) -> Result<(), String> {
    if !edit_require_read_enabled() {
        return Ok(());
    }
    let key = (uid, normalize_virtual_path(path));
    let store = read_store()
        .lock()
        .map_err(|_| "read record store is unavailable".to_string())?;
    let seen = store
        .get(&key)
        .map(|record| record.recorded_at.elapsed() < read_record_ttl())
        .unwrap_or(false);
    if !seen {
        return Err(format!(
            "{action} の前に read_file で {} を読んでください。未読のまま {action} は提案できません。",
            key.1
        ));
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 編集・削除前バックアップ
//
// 上書き・削除の直前に物理ファイルをバックアップディレクトリへコピーする。
// バックアップ先: AI_EDIT_BACKUP_DIR > 最初のストレージプール/ai_backups > tempdir。
// uuid ごとに直近 N 世代 (AI_EDIT_BACKUP_KEEP, 既定 5) を保持し、
// index.jsonl に「いつ・どのパスを・どこへ」を追記して復元可能にする。
// ---------------------------------------------------------------------------

pub(super) fn edit_backup_enabled() -> bool {
    env_flag_enabled("AI_EDIT_BACKUP_ENABLED", true)
}

fn edit_backup_keep() -> usize {
    std::env::var("AI_EDIT_BACKUP_KEEP")
        .ok()
        .and_then(|value| value.trim().parse::<usize>().ok())
        .filter(|value| *value > 0)
        .unwrap_or(5)
}

fn edit_backup_max_file_bytes() -> u64 {
    std::env::var("AI_EDIT_BACKUP_MAX_FILE_BYTES")
        .ok()
        .and_then(|value| value.trim().parse::<u64>().ok())
        .filter(|value| *value > 0)
        .unwrap_or(100 * 1024 * 1024)
}

fn edit_backup_max_total_bytes() -> u64 {
    std::env::var("AI_EDIT_BACKUP_MAX_TOTAL_BYTES")
        .ok()
        .and_then(|value| value.trim().parse::<u64>().ok())
        .filter(|value| *value > 0)
        .unwrap_or(500 * 1024 * 1024)
}

pub(super) fn edit_backup_root(state: &ApiState) -> std::path::PathBuf {
    if let Some(dir) = std::env::var("AI_EDIT_BACKUP_DIR")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
    {
        return std::path::PathBuf::from(dir);
    }
    if let Some(pool) = state.storage.get_pools().first() {
        return std::path::PathBuf::from(&pool.path).join("ai_backups");
    }
    std::env::temp_dir().join("rag_ai_edit_backups")
}

fn unix_millis() -> u128 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

fn append_backup_index(root: &FsPath, entry: &Value) {
    let index_path = root.join("index.jsonl");
    if let Ok(line) = serde_json::to_string(entry) {
        use std::io::Write;
        if let Ok(mut file) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&index_path)
        {
            let _ = writeln!(file, "{line}");
        }
    }
}

fn prune_backups(dir: &FsPath, keep: usize) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut files = entries
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.path())
        .filter(|path| path.is_file())
        .collect::<Vec<_>>();
    if files.len() <= keep {
        return;
    }
    files.sort();
    let excess = files.len() - keep;
    for path in files.into_iter().take(excess) {
        let _ = std::fs::remove_file(path);
    }
}

/// 単一ファイルの物理実体をバックアップする。
/// バックアップ対象がない(uuid なし・物理ファイルなし)場合は Ok(None)。
/// サイズ上限超過は Ok(None)(バックアップなしで続行し、呼び出し側が注記する)。
/// コピー失敗はErr(操作を中断する)。
pub(super) fn backup_inode_file(
    state: &ApiState,
    inode: &Inode,
    virtual_path: &str,
    action: &str,
) -> Result<Option<String>, String> {
    if !edit_backup_enabled() {
        return Ok(None);
    }
    let Some(uuid) = inode.file_uuid.as_deref() else {
        return Ok(None);
    };
    let Some(source) = state
        .storage
        .get_read_path(uuid)
        .or_else(|| state.metadata.get_local_path(inode.id))
    else {
        return Ok(None);
    };
    let size = std::fs::metadata(&source).map(|m| m.len()).unwrap_or(0);
    if size > edit_backup_max_file_bytes() {
        return Ok(None);
    }
    let root = edit_backup_root(state);
    let uuid_dir = root.join(uuid);
    std::fs::create_dir_all(&uuid_dir)
        .map_err(|e| format!("バックアップディレクトリを作成できません: {e}"))?;
    let backup_path = uuid_dir.join(format!("{}.bak", unix_millis()));
    std::fs::copy(&source, &backup_path)
        .map_err(|e| format!("編集前バックアップに失敗したため操作を中断しました: {e}"))?;
    prune_backups(&uuid_dir, edit_backup_keep());
    append_backup_index(
        &root,
        &json!({
            "ts_ms": unix_millis() as u64,
            "action": action,
            "uuid": uuid,
            "path": virtual_path,
            "name": inode.name,
            "size": size,
            "backup_path": backup_path.to_string_lossy(),
        }),
    );
    Ok(Some(backup_path.to_string_lossy().into_owned()))
}

#[derive(Debug, Default)]
pub(super) struct TreeBackupSummary {
    pub backed_up: usize,
    pub skipped: usize,
}

/// 削除対象ツリー内のファイルを再帰的にバックアップする。
/// 合計サイズ上限を超えた分はスキップし、件数だけ報告する。
pub(super) fn backup_tree_for_delete(
    state: &ApiState,
    root_inode: &Inode,
    virtual_path: &str,
) -> Result<TreeBackupSummary, String> {
    let mut summary = TreeBackupSummary::default();
    if !edit_backup_enabled() {
        return Ok(summary);
    }
    let mut total: u64 = 0;
    let max_total = edit_backup_max_total_bytes();
    let mut queue = VecDeque::from([(root_inode.clone(), virtual_path.to_string())]);
    while let Some((inode, path)) = queue.pop_front() {
        if inode.kind == FileKind::Directory {
            for child in state.metadata.get_children_metadata(inode.id).unwrap_or_default() {
                let name = &child.name;
                {
                    let child_path = if path == "/" {
                        format!("/{name}")
                    } else {
                        format!("{}/{}", path.trim_end_matches('/'), name)
                    };
                    queue.push_back((child.as_ref().clone(), child_path));
                }
            }
            continue;
        }
        if total.saturating_add(inode.size) > max_total {
            summary.skipped += 1;
            continue;
        }
        match backup_inode_file(state, &inode, &path, "delete")? {
            Some(_) => {
                total = total.saturating_add(inode.size);
                summary.backed_up += 1;
            }
            None => summary.skipped += 1,
        }
    }
    Ok(summary)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pending_store_round_trip_enforces_uid_and_consumes() {
        let pending = json!({
            "operation_id": "test-op-safety-1",
            "kind": "delete_file",
            "arguments": {"target": "/tmp.txt"},
            "expected_sha256": "abc",
        });
        register_pending_operation(&pending, 42);

        // 別 uid では実行できない
        assert!(take_pending_operation("test-op-safety-1", 7).is_err());

        let stored = take_pending_operation("test-op-safety-1", 42).unwrap();
        assert_eq!(
            stored.get("expected_sha256").and_then(Value::as_str),
            Some("abc")
        );
        // 取り出し後は消えている(再実行不可)
        assert!(take_pending_operation("test-op-safety-1", 42).is_err());

        // 失敗時は戻せる
        restore_pending_operation(stored, 42);
        assert!(take_pending_operation("test-op-safety-1", 42).is_ok());
    }

    #[test]
    fn unknown_pending_operation_is_rejected() {
        let error = take_pending_operation("does-not-exist", 1).unwrap_err();
        assert!(error.contains("存在しないか期限切れ"));
        assert!(take_pending_operation("", 1).is_err());
    }

    #[test]
    fn read_tracking_verifies_hash_and_staleness() {
        let uid = 9001;
        let path = "/docs/read-check.txt";
        let sha_before = sha256_text("before");
        let sha_after = sha256_text("after");

        // 未読は拒否
        let error = verify_read_before_edit(uid, path, &sha_before).unwrap_err();
        assert!(error.contains("read_file"));

        record_file_read(uid, path, &sha_before);
        assert!(verify_read_before_edit(uid, path, &sha_before).is_ok());

        // 読んだ後に内容が変わったら再読込を要求
        let error = verify_read_before_edit(uid, path, &sha_after).unwrap_err();
        assert!(error.contains("再読込"));

        forget_file_read(uid, path);
        assert!(verify_read_before_edit(uid, path, &sha_before).is_err());
    }

    #[test]
    fn read_tracking_normalizes_paths() {
        let uid = 9002;
        let sha = sha256_text("content");
        record_file_read(uid, "/docs//note.md/", &sha);
        assert!(verify_read_before_edit(uid, "/docs/note.md", &sha).is_ok());
        forget_file_read(uid, "/docs/note.md");
    }
}
