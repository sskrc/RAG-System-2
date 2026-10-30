use super::*;
use crate::common::env::{env_optional_string, env_positive_u64, env_positive_usize};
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

/// Cards one user may have waiting at once. Counted per user, so one user's
/// cards never push out anyone else's (security-review-fixes-2026-10-06.md SR-65);
/// past it, the user's own oldest go.
const MAX_PENDING_OPERATIONS_PER_USER: i64 = 200;

fn pending_operation_ttl() -> Duration {
    let secs = env_positive_u64("AI_PENDING_OPERATION_TTL_SECS", 6 * 60 * 60);
    Duration::from_secs(secs)
}

fn pending_operation_ttl_secs() -> i64 {
    pending_operation_ttl().as_secs().min(i64::MAX as u64) as i64
}

/// 確認待ち操作を登録する。SQLite の `ai_chat_pending_operations` に置くので、
/// バックエンドを再起動しても、開き直した会話のカードから実行できる
/// (ai-chat-session-storage-remaining-2026-09-28.md)。
pub(super) fn register_pending_operation(
    state: &ChatContext,
    pending: &Value,
    uid: u32,
    session_id: Option<&str>,
) {
    let Some(operation_id) = field_str(pending, "operation_id") else {
        return;
    };
    if let Err(error) = state.ai_chat_store.put_pending_operation(
        operation_id,
        uid,
        session_id,
        pending,
        pending_operation_ttl_secs(),
        MAX_PENDING_OPERATIONS_PER_USER,
    ) {
        tracing::warn!(%error, operation_id, "AI chat: registering an approval card failed");
    }
}

/// 取り出した確認待ち操作と、それを出した会話 (会話に結び付かないものは None)。
#[derive(Debug, Clone)]
pub(super) struct TakenOperation {
    pub operation: Value,
    pub session_id: Option<String>,
}

/// 登録済みの pending operation を取り出す(取り出した時点でストアから消える)。
/// 実行に失敗した場合は `restore_pending_operation` で戻せる。
pub(super) fn take_pending_operation(
    state: &ChatContext,
    operation_id: &str,
    uid: u32,
) -> Result<TakenOperation, String> {
    let operation_id = operation_id.trim();
    if operation_id.is_empty() {
        return Err("operation_id がありません。".to_string());
    }
    use crate::stores::ai_chat_store::PendingTake;
    match state
        .ai_chat_store
        .take_pending_operation(operation_id, uid, pending_operation_ttl_secs())
    {
        Ok(PendingTake::Found { operation, session_id }) => Ok(TakenOperation { operation, session_id }),
        Ok(PendingTake::Missing) => Err(
            "この確認待ち操作はサーバーに存在しないか期限切れです。AI に再度依頼して新しい確認待ち操作を作成してください。"
                .to_string(),
        ),
        Ok(PendingTake::Forbidden) => Err("この確認待ち操作を実行する権限がありません。".to_string()),
        Err(error) => {
            tracing::warn!(%error, operation_id, "AI chat: reading an approval card failed");
            Err("pending operation store is unavailable".to_string())
        }
    }
}

/// 実行に失敗した操作を、取り出したときの会話に結び付けたまま戻す
/// (会話を消せば一緒に消える。chat-ui-feedback-2026-10-29.md U3b)。
pub(super) fn restore_pending_operation(state: &ChatContext, taken: TakenOperation, uid: u32) {
    register_pending_operation(state, &taken.operation, uid, taken.session_id.as_deref());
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

/// What the model read: (uid, normalized path) → the text's SHA-256 and
/// when. In the chat's state.
#[derive(Default)]
pub(super) struct ReadRecords(Mutex<HashMap<(u32, String), ReadRecord>>);

fn read_record_ttl() -> Duration {
    let secs = env_positive_u64("AI_EDIT_READ_RECORD_TTL_SECS", 6 * 60 * 60);
    Duration::from_secs(secs)
}

pub(super) fn edit_require_read_enabled() -> bool {
    env_opt_out("AI_EDIT_REQUIRE_READ")
}

impl ReadRecords {
    pub(super) fn record(&self, uid: u32, path: &str, sha256: &str) {
        let Ok(mut store) = self.0.lock() else {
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

    pub(super) fn forget(&self, uid: u32, path: &str) {
        if let Ok(mut store) = self.0.lock() {
            store.remove(&(uid, normalize_virtual_path(path)));
        }
    }

    pub(super) fn verify_before_edit(&self, uid: u32, path: &str, current_sha256: &str) -> Result<(), String> {
        if !edit_require_read_enabled() {
            return Ok(());
        }
        let key = (uid, normalize_virtual_path(path));
        let store = self.0.lock().map_err(|_| "read record store is unavailable".to_string())?;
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

    /// Require that a destructive op (delete) target a file the model has
    /// actually read this session. Unlike `verify_before_edit` this does not
    /// hash-compare, so it also applies to binary files; callers skip
    /// directories (which cannot be `read_file`'d). Gated by the same
    /// `AI_EDIT_REQUIRE_READ` flag so prompt-injection can't delete files the
    /// model never inspected. `move_file` deliberately does not call this: a
    /// move keeps the content and is reversible, and typical move targets
    /// (video/image) cannot be read_file'd
    /// (ai-chat-move-without-read-2026-09-20.md).
    pub(super) fn verify_before_destructive(&self, uid: u32, path: &str, action: &str) -> Result<(), String> {
        if !edit_require_read_enabled() {
            return Ok(());
        }
        let key = (uid, normalize_virtual_path(path));
        let store = self.0.lock().map_err(|_| "read record store is unavailable".to_string())?;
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
}

// ---------------------------------------------------------------------------
// 編集・削除前バックアップ
//
// 上書き・削除の直前に物理ファイルをバックアップディレクトリへコピーする。
// バックアップ先: AI_EDIT_BACKUP_DIR > 最初のストレージプール/ai_backups > $RAG_DATA_DIR/ai_backups。
// uuid ごとに直近 N 世代 (AI_EDIT_BACKUP_KEEP, 既定 5) を保持し、
// index.jsonl に「いつ・どのパスを・どこへ」を追記して復元可能にする。
// ---------------------------------------------------------------------------

pub(super) fn edit_backup_enabled() -> bool {
    env_opt_out("AI_EDIT_BACKUP_ENABLED")
}

fn edit_backup_keep() -> usize {
    env_positive_usize("AI_EDIT_BACKUP_KEEP", 5)
}

fn edit_backup_max_file_bytes() -> u64 {
    env_positive_u64("AI_EDIT_BACKUP_MAX_FILE_BYTES", 100 * 1024 * 1024)
}

fn edit_backup_max_total_bytes() -> u64 {
    env_positive_u64("AI_EDIT_BACKUP_MAX_TOTAL_BYTES", 500 * 1024 * 1024)
}

/// The directory backups go to. `own_fallback`: it is the fallback below the
/// data directory, which the backend makes its own ([`prepare_backup_root`]).
/// One named by the operator, or the first online pool's, is made as before.
/// `operator_chosen`: it came from `AI_EDIT_BACKUP_DIR`, whose path (and every
/// directory on the way to it) must not be a link ([`refuse_link_in_path`]).
#[derive(Debug, PartialEq, Eq)]
pub(super) struct BackupRoot {
    pub(super) path: std::path::PathBuf,
    pub(super) own_fallback: bool,
    pub(super) operator_chosen: bool,
}

pub(super) fn edit_backup_root(state: &ChatContext) -> BackupRoot {
    backup_root_choice(
        env_optional_string("AI_EDIT_BACKUP_DIR"),
        state.storage.online_pool_paths().into_iter().next(),
        crate::common::data_dir::configured(),
    )
}

/// [`edit_backup_root`] over what it reads: the operator's directory, the
/// first online pool's path, the data directory.
fn backup_root_choice(
    configured: Option<String>,
    pool: Option<std::path::PathBuf>,
    data: Option<std::path::PathBuf>,
) -> BackupRoot {
    if let Some(dir) = configured {
        return BackupRoot { path: std::path::PathBuf::from(dir), own_fallback: false, operator_chosen: true };
    }
    if let Some(pool) = pool {
        return BackupRoot { path: pool.join("ai_backups"), own_fallback: false, operator_chosen: false };
    }
    BackupRoot { path: fallback_backup_root(data), own_fallback: true, operator_chosen: false }
}

/// Refuse `root` when it, or a directory on the way to it, is a link:
/// `create_dir_all` would follow it, and the backups (copies of other people's
/// files, with their paths in the index) would go where the link points. A
/// path that does not exist yet is checked as far as it does (46e).
fn refuse_link_in_path(root: &FsPath) -> Result<(), String> {
    let mut walked = std::path::PathBuf::new();
    for part in root.components() {
        walked.push(part);
        match std::fs::symlink_metadata(&walked) {
            Ok(meta) if meta.file_type().is_symlink() => {
                return Err(format!(
                    "バックアップディレクトリ {} の途中の {} がシンボリックリンクのため、操作を中断しました",
                    root.display(),
                    walked.display()
                ));
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => break,
            Err(error) => return Err(format!("バックアップディレクトリを確かめられません: {error}")),
        }
    }
    Ok(())
}

/// `<data directory>/ai_backups`, or a directory in the temp dir without one
/// (tests, a run by hand). It was `/tmp/rag_ai_edit_backups` whenever there
/// was no object pool, a name anyone on the machine could make first in a
/// /tmp the backend shares with them (security-review-fixes-2026-10-12.md SE-42;
/// SR-46 and SC-21 moved the Drive cache and the photo previews).
fn fallback_backup_root(data: Option<std::path::PathBuf>) -> std::path::PathBuf {
    data.map(|data| data.join("ai_backups"))
        .unwrap_or_else(|| std::env::temp_dir().join("rag-ai-backups"))
}

/// Makes the fallback directory the backend's own: a directory it owns, 0700,
/// below directories nobody else may swap it out of. One someone else made
/// first is refused, and the operation stops instead of writing, appending
/// and removing in it as root.
fn prepare_backup_root(root: &FsPath) -> std::io::Result<()> {
    crate::common::scratch::prepare_private_dir(root)
}

fn unix_millis() -> u128 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

fn append_backup_index(root: &FsPath, entry: &Value) {
    use std::io::Write;
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
    let index_path = root.join("index.jsonl");
    let Ok(line) = serde_json::to_string(entry) else {
        return;
    };
    // Not through a link, and only a file of this process's own: the index
    // names the paths of other people's files.
    let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(&index_path)
    else {
        return;
    };
    // SAFETY: geteuid takes nothing and cannot fail.
    let own_uid = unsafe { libc::geteuid() };
    if !file.metadata().is_ok_and(|meta| meta.is_file() && meta.uid() == own_uid) {
        return;
    }
    let _ = writeln!(file, "{line}");
}

fn prune_backups(dir: &FsPath, keep: usize) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    // By what the entry is, not what a link in its place points at.
    let mut files = entries
        .filter_map(|entry| entry.ok())
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_file()))
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "bak"))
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

/// `source` を `root/<uuid>/<ミリ秒>.bak` へコピーし、古い世代を `keep` 件に刈る。
///
/// `<uuid>` は、リンクでも他人のものでもない、自分の 0700 のディレクトリに限る。
/// `.bak` は新しく作り (O_EXCL・O_NOFOLLOW・0600)、既にある名前には書かない
/// (SE-42)。
fn write_backup_file(root: &FsPath, uuid: &str, source: &FsPath, keep: usize) -> Result<std::path::PathBuf, String> {
    use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt};
    if uuid.is_empty() || uuid == "." || uuid == ".." || uuid.contains('/') || uuid.contains('\0') {
        return Err("バックアップの名前が不正です".to_string());
    }
    std::fs::create_dir_all(root).map_err(|e| format!("バックアップディレクトリを作成できません: {e}"))?;
    let uuid_dir = root.join(uuid);
    match std::fs::DirBuilder::new().mode(0o700).create(&uuid_dir) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(format!("バックアップディレクトリを作成できません: {error}")),
    }
    // SAFETY: geteuid takes nothing and cannot fail.
    let own_uid = unsafe { libc::geteuid() };
    let meta = std::fs::symlink_metadata(&uuid_dir)
        .map_err(|e| format!("バックアップディレクトリを確かめられません: {e}"))?;
    if !meta.is_dir() || meta.uid() != own_uid {
        return Err(format!(
            "バックアップディレクトリ {} がこのプロセス自身のものではないため、操作を中断しました",
            uuid_dir.display()
        ));
    }
    let mut input = std::fs::File::open(source)
        .map_err(|e| format!("編集前バックアップに失敗したため操作を中断しました: {e}"))?;
    // バックアップはデータディスクへの書き込みなので、アップロードと同じ空き容量の下限を
    // 書く前に通す (SE-59)。コピーが終わるまで予約を持つ。
    let _reserved = crate::common::disk_floor::admit_server_write(
        uuid_dir.clone(),
        input.metadata().map(|meta| meta.len()).unwrap_or(0),
    )
    .map_err(|_| "ディスクの空きが足りないため、編集前バックアップを作れず操作を中断しました".to_string())?;
    let mut millis = unix_millis();
    for _ in 0..100 {
        let backup_path = uuid_dir.join(format!("{millis}.bak"));
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW)
            .open(&backup_path)
        {
            Ok(mut output) => {
                if let Err(error) = std::io::copy(&mut input, &mut output) {
                    drop(output);
                    let _ = std::fs::remove_file(&backup_path);
                    return Err(format!("編集前バックアップに失敗したため操作を中断しました: {error}"));
                }
                prune_backups(&uuid_dir, keep);
                return Ok(backup_path);
            }
            // The name is taken (a backup a millisecond ago, or something put
            // there): leave it as it is and use the next.
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => millis += 1,
            Err(error) => return Err(format!("編集前バックアップに失敗したため操作を中断しました: {error}")),
        }
    }
    Err("編集前バックアップの名前を決められなかったため操作を中断しました".to_string())
}

/// 単一ファイルの物理実体をバックアップする。
/// バックアップ対象がない(物理ファイルなし)場合は Ok(None)。
/// サイズ上限超過は Ok(None)(バックアップなしで続行し、呼び出し側が注記する)。
/// コピー失敗はErr(操作を中断する)。
pub(super) fn backup_inode_file(
    state: &ChatContext,
    inode: &Inode,
    virtual_path: &str,
    action: &str,
) -> Result<Option<String>, String> {
    if !edit_backup_enabled() {
        return Ok(None);
    }
    let uuid = inode.file_uuid.as_str();
    // As its backend opened it (security-review-fixes-2026-10-06.md SR-91).
    let Some(readable) = state.files.read_uuid(uuid).ok() else {
        return Ok(None);
    };
    let source = readable.path();
    let size = std::fs::metadata(source).map(|m| m.len()).unwrap_or(0);
    if size > edit_backup_max_file_bytes() {
        return Ok(None);
    }
    let BackupRoot { path: root, own_fallback, operator_chosen } = edit_backup_root(state);
    if operator_chosen {
        refuse_link_in_path(&root)?;
    }
    if own_fallback {
        prepare_backup_root(&root).map_err(|e| format!("バックアップディレクトリを作成できません: {e}"))?;
    }
    let backup_path = write_backup_file(&root, uuid, source, edit_backup_keep())?;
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
    state: &ChatContext,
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
        let state = crate::api::test_support::test_chat();
        let pending = json!({
            "operation_id": "test-op-safety-1",
            "kind": "delete_file",
            "arguments": {"target": "/tmp.txt"},
            "expected_sha256": "abc",
        });
        register_pending_operation(&state, &pending, 42, None);

        // 別 uid では実行できない (しかも取り出されない)
        assert!(take_pending_operation(&state, "test-op-safety-1", 7).is_err());

        let stored = take_pending_operation(&state, "test-op-safety-1", 42).unwrap();
        assert_eq!(
            stored.operation.get("expected_sha256").and_then(Value::as_str),
            Some("abc")
        );
        // 取り出し後は消えている(再実行不可)
        assert!(take_pending_operation(&state, "test-op-safety-1", 42).is_err());

        // 失敗時は戻せる
        restore_pending_operation(&state, stored, 42);
        assert!(take_pending_operation(&state, "test-op-safety-1", 42).is_ok());
    }

    #[test]
    fn unknown_pending_operation_is_rejected() {
        let state = crate::api::test_support::test_chat();
        let error = take_pending_operation(&state, "does-not-exist", 1).unwrap_err();
        assert!(error.contains("存在しないか期限切れ"));
        assert!(take_pending_operation(&state, "", 1).is_err());
    }

    #[test]
    fn an_approval_card_outlives_the_process_that_made_it() {
        // The store is the database, so a second state over the same file —
        // what a restarted backend is — still finds the card.
        let db = std::sync::Arc::new(crate::stores::db::Database::open_temp().unwrap());
        let first = crate::stores::ai_chat_store::AiChatStore::new(db.clone()).unwrap();
        let session = first.create_session(42, None, None).unwrap();
        let pending = json!({"operation_id": "op-restart", "kind": "move_file"});
        first
            .put_pending_operation("op-restart", 42, Some(&session.id), &pending, 3600, 1000)
            .unwrap();
        drop(first);

        let second = crate::stores::ai_chat_store::AiChatStore::new(db).unwrap();
        assert_eq!(
            second.take_pending_operation("op-restart", 42, 3600).unwrap(),
            crate::stores::ai_chat_store::PendingTake::Found { operation: pending, session_id: Some(session.id) }
        );
    }

    #[test]
    fn read_tracking_verifies_hash_and_staleness() {
        let reads = ReadRecords::default();
        let uid = 9001;
        let path = "/docs/read-check.txt";
        let sha_before = sha256_text("before");
        let sha_after = sha256_text("after");

        // 未読は拒否
        let error = reads.verify_before_edit(uid, path, &sha_before).unwrap_err();
        assert!(error.contains("read_file"));

        reads.record(uid, path, &sha_before);
        assert!(reads.verify_before_edit(uid, path, &sha_before).is_ok());

        // 読んだ後に内容が変わったら再読込を要求
        let error = reads.verify_before_edit(uid, path, &sha_after).unwrap_err();
        assert!(error.contains("再読込"));

        reads.forget(uid, path);
        assert!(reads.verify_before_edit(uid, path, &sha_before).is_err());
    }

    #[test]
    fn read_tracking_normalizes_paths() {
        let reads = ReadRecords::default();
        let uid = 9002;
        let sha = sha256_text("content");
        reads.record(uid, "/docs//note.md/", &sha);
        assert!(reads.verify_before_edit(uid, "/docs/note.md", &sha).is_ok());
        reads.forget(uid, "/docs/note.md");
    }

    /// SE-59: a backup is a write on the data disk, so it keeps the free-space
    /// floor: on a disk at it, the backup is not made and the operation stops.
    #[test]
    fn a_backup_is_not_written_on_a_disk_at_its_floor() {
        let base = std::env::temp_dir().join(format!("rag-se59-backup-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&base).unwrap();
        let source = base.join("source.txt");
        std::fs::write(&source, b"their file").unwrap();
        let root = base.join("backups");
        {
            let _floor = crate::common::disk_floor::FloorUnderForTest::set(&base, u64::MAX);
            let error = write_backup_file(&root, "u1", &source, 5).unwrap_err();
            assert!(error.contains("ディスクの空き"), "{error}");
            assert_eq!(std::fs::read_dir(root.join("u1")).unwrap().count(), 0, "nothing was written");
        }
        let _floor = crate::common::disk_floor::FloorUnderForTest::set(&base, 0);
        assert!(write_backup_file(&root, "u1", &source, 5).is_ok());
        let _ = std::fs::remove_dir_all(&base);
    }

    /// SE-42: the backup directory is the backend's own, and nothing in it is
    /// written, appended to or removed through a link someone else planted.
    #[test]
    fn backups_are_not_written_through_a_link_or_into_someone_elses_directory() {
        use std::os::unix::fs::{symlink, MetadataExt, PermissionsExt};
        let base = std::env::temp_dir().join(format!("rag-se42-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&base).unwrap();
        let source = base.join("source.txt");
        std::fs::write(&source, b"their file").unwrap();
        let root = base.join("backups");
        let victim = base.join("victim");
        std::fs::create_dir(&victim).unwrap();
        std::fs::write(victim.join("1.bak"), b"keep me").unwrap();
        std::fs::write(victim.join("index.jsonl"), b"theirs\n").unwrap();

        // <root>/<uuid> is a link to a directory of someone else's.
        std::fs::create_dir(&root).unwrap();
        symlink(&victim, root.join("u1")).unwrap();
        assert!(write_backup_file(&root, "u1", &source, 0).is_err());
        assert_eq!(std::fs::read(victim.join("1.bak")).unwrap(), b"keep me");
        assert_eq!(std::fs::read_dir(&victim).unwrap().count(), 2);

        // <root>/index.jsonl is a link to a file of someone else's.
        let target = base.join("target.txt");
        std::fs::write(&target, b"theirs\n").unwrap();
        symlink(&target, root.join("index.jsonl")).unwrap();
        append_backup_index(&root, &json!({"path": "/a"}));
        assert_eq!(std::fs::read(&target).unwrap(), b"theirs\n");

        // A directory of someone else's, made first, is not used.
        if unsafe { libc::geteuid() } == 0 {
            let theirs = base.join("theirs");
            std::fs::create_dir(&theirs).unwrap();
            std::fs::set_permissions(&theirs, std::fs::Permissions::from_mode(0o777)).unwrap();
            std::os::unix::fs::chown(&theirs, Some(65534), Some(65534)).unwrap();
            assert!(prepare_backup_root(&theirs).is_err());
            std::fs::create_dir(theirs.join("u2")).unwrap();
            std::os::unix::fs::chown(theirs.join("u2"), Some(65534), Some(65534)).unwrap();
            assert!(write_backup_file(&theirs, "u2", &source, 5).is_err());
            assert_eq!(std::fs::read_dir(theirs.join("u2")).unwrap().count(), 0);
        }

        // Its own: 0700, with the backup and the index at 0600.
        let own = base.join("own");
        prepare_backup_root(&own).unwrap();
        assert_eq!(std::fs::metadata(&own).unwrap().mode() & 0o777, 0o700);
        let backup = write_backup_file(&own, "u3", &source, 5).unwrap();
        assert_eq!(std::fs::read(&backup).unwrap(), b"their file");
        assert_eq!(std::fs::metadata(&backup).unwrap().mode() & 0o777, 0o600);
        append_backup_index(&own, &json!({"path": "/a"}));
        assert_eq!(std::fs::metadata(own.join("index.jsonl")).unwrap().mode() & 0o777, 0o600);

        // Pruning goes by the name of what it finds: a link is left alone.
        let dir = own.join("u3");
        for n in 1..=3 {
            std::fs::write(dir.join(format!("{n}.bak")), b"x").unwrap();
        }
        symlink(&target, dir.join("0.bak")).unwrap();
        prune_backups(&dir, 2);
        assert!(target.exists());
        // The link is not counted (so not removed in the place of an older
        // file either), and the two newest regular ones are what is left.
        assert!(std::fs::symlink_metadata(dir.join("0.bak")).is_ok());
        let left: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|entry| entry.ok())
            .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_file()))
            .map(|entry| entry.file_name().to_string_lossy().to_string())
            .collect();
        assert_eq!(left.len(), 2, "{left:?}");
        assert!(left.contains(&"2.bak".to_string()) && left.contains(&"3.bak".to_string()), "{left:?}");
        let _ = std::fs::remove_dir_all(&base);
    }

    /// SE-42: with no pool the backups are below the data directory, not a
    /// fixed name in /tmp.
    #[test]
    fn the_fallback_backup_root_is_below_the_data_directory() {
        let data = std::path::PathBuf::from("/srv/rag-data");
        assert_eq!(
            fallback_backup_root(Some(data)),
            std::path::PathBuf::from("/srv/rag-data/ai_backups")
        );
        // Without a data directory it is in the temp dir, under a name of its own.
        let temp = fallback_backup_root(None);
        assert!(temp.starts_with(std::env::temp_dir()) && temp != std::path::Path::new("/tmp/rag_ai_edit_backups"), "{temp:?}");
    }

    /// SE-42: only the fallback below the data directory is made the
    /// backend's own; the operator's directory and a pool's are made as
    /// before, so a swap of these flags would take the fallback back to
    /// being written to without a check.
    #[test]
    fn only_the_fallback_backup_root_is_made_private() {
        use std::path::PathBuf;
        let data = Some(PathBuf::from("/srv/rag-data"));
        let pool = Some(PathBuf::from("/srv/pool"));
        let root = |path: &str, own_fallback, operator_chosen| BackupRoot { path: PathBuf::from(path), own_fallback, operator_chosen };
        assert_eq!(backup_root_choice(Some("/srv/chosen".into()), pool.clone(), data.clone()), root("/srv/chosen", false, true));
        assert_eq!(backup_root_choice(None, pool, data.clone()), root("/srv/pool/ai_backups", false, false));
        assert_eq!(backup_root_choice(None, None, data), root("/srv/rag-data/ai_backups", true, false));
        assert!(backup_root_choice(None, None, None).own_fallback);
    }

    /// 46e: a backup directory named by the operator is refused when it, or a
    /// directory on the way, is a link, and nothing is made where it points.
    #[test]
    fn a_linked_backup_directory_is_refused() {
        use std::os::unix::fs::symlink;
        let base = std::env::temp_dir().join(format!("rag-46e-{}", uuid::Uuid::new_v4()));
        let elsewhere = base.join("elsewhere");
        std::fs::create_dir_all(&elsewhere).unwrap();
        // A plain path, also one that does not exist yet.
        assert!(refuse_link_in_path(&base.join("backups")).is_ok());
        std::fs::create_dir(base.join("real")).unwrap();
        assert!(refuse_link_in_path(&base.join("real").join("more").join("deeper")).is_ok());
        // The directory itself is a link.
        symlink(&elsewhere, base.join("linked")).unwrap();
        assert!(refuse_link_in_path(&base.join("linked")).is_err());
        // A directory on the way is a link, and what is below it is not made.
        let below = base.join("linked").join("a").join("b");
        assert!(refuse_link_in_path(&below).is_err());
        assert!(!elsewhere.join("a").exists());
        // The source says where the check is made: the operator's path only.
        let source = include_str!("safety.rs");
        let backup = &source[source.find("pub(super) fn backup_inode_file(").unwrap()..];
        assert!(backup[..backup.find("write_backup_file(&root").unwrap()].contains("refuse_link_in_path(&root)"));
        let _ = std::fs::remove_dir_all(&base);
    }
}
