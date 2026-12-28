//! Folders made, access changed, entries deleted, renamed, moved and
//! copied (one at a time and in batches).

use super::*;

pub async fn create_directory(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<CreateDirectoryRequest>,
) -> axum::response::Response {
    let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::Web);
    match create_directory_as(&state, &ctx, payload).await {
        // As any listing shows it to this caller (SR-53): a folder may be
        // made where its maker does not read.
        Ok(folder) => (StatusCode::CREATED, Json(inode_for_viewer(&state, &folder, uid))).into_response(),
        Err(error) => error.into_response(),
    }
}

/// The folder [`create_directory`] makes, for `ctx` (a share's visitor makes
/// folders with the creator's rights). What the caller is shown of it is the
/// caller's route's to say.
pub(crate) async fn create_directory_as(
    state: &Arc<crate::api::ApiState>,
    ctx: &crate::fsops::OpCtx,
    payload: CreateDirectoryRequest,
) -> Result<Arc<Inode>, AppError> {
    crate::common::names::validate_component_name(&payload.name).map_err(AppError::bad_request)?;
    if payload.overwrite.unwrap_or(false) {
        clear_name_for_folder(state, ctx, payload.parent_id, &payload.name).await?;
    }
    Ok(state.files.mkdir(ctx, payload.parent_id, &payload.name, None)?)
}

/// Overwriting with a folder deletes what holds the name, contents and all
/// (PA-8), with the same rights a delete asks for.
async fn clear_name_for_folder(
    state: &Arc<crate::api::ApiState>,
    ctx: &crate::fsops::OpCtx,
    parent_id: u64,
    name: &str,
) -> Result<(), AppError> {
    let internal = |e: Box<dyn std::error::Error + Send + Sync>| AppError::internal(e.to_string());
    let Some(existing_ino) = state.metadata.lookup(parent_id, name).map_err(internal)? else {
        return Ok(());
    };
    let Some(existing) = state.metadata.get_inode(existing_ino).map_err(internal)? else {
        return Ok(());
    };
    let named = Inode { parent_id, name: name.to_string(), ..(*existing).clone() };
    Ok(state.files.delete(ctx, &named).await?)
}

/// The Web's ACL editor: the change is FileOps' ([`crate::fsops::FileOps::change_access`]).
pub async fn update_acl(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    State(state): State<Arc<crate::api::ApiState>>,
    Path(ino): Path<u64>,
    Json(payload): Json<UpdateAclRequest>,
) -> impl IntoResponse {
    let inode = match state.metadata.get_inode(ino) {
        Ok(Some(inode)) => inode,
        Ok(None) => return AppError::not_found("Inode not found").into_response(),
        Err(e) => return AppError::internal(e.to_string()).into_response(),
    };

    // A user name in the entries is resolved to its uid.
    let mut entries = std::collections::HashMap::new();
    for (key, perms) in payload.entries {
        let principal = if key == "*" || key.parse::<u32>().is_ok() {
            key
        } else {
            match uzers::get_user_by_name(&key) {
                Some(user) => user.uid().to_string(),
                None => return AppError::bad_request(format!("User '{}' not found", key)).into_response(),
            }
        };
        entries.insert(principal, perms);
    }

    // The owner fields count only when they change: the ACL editor sends the
    // current owner every time, and a recursive update used to write it over
    // everything below - every other user's file became the target owner's
    // (PA-6).
    let change = crate::fsops::attributes::AccessChange {
        acl: crate::common::inode::Acl {
            entries,
            inherit: payload.inherit,
            inherit_owner: payload.inherit_owner.unwrap_or(inode.acl.inherit_owner),
        },
        owner_uid: payload.owner_uid.filter(|new_uid| *new_uid != inode.owner_uid),
        owner_gid: payload.owner_gid.filter(|new_gid| *new_gid != inode.owner_gid),
        recursive: payload.recursive.unwrap_or(false),
        owner_below: payload.recursive_owner.unwrap_or(false),
    };
    let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::Web);
    let files = state.files.clone();
    match tokio::task::spawn_blocking(move || files.change_access(&ctx, ino, &change)).await {
        Ok(Ok(outcome)) => {
            (StatusCode::OK, Json(serde_json::json!({ "status": "updated", "skipped": outcome.skipped }))).into_response()
        }
        Ok(Err(crate::common::fs_error::FsError::NotFound)) => AppError::not_found("Inode not found").into_response(),
        Ok(Err(crate::common::fs_error::FsError::NotPermitted(_))) => {
            AppError::forbidden("Only system administrators can change ownership").into_response()
        }
        Ok(Err(error)) => AppError::from(error).into_response(),
        Err(error) => AppError::internal(error.to_string()).into_response(),
    }
}

pub async fn delete_file(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(ino): Path<u64>,
    State(state): State<Arc<crate::api::ApiState>>,
) -> impl IntoResponse {
    let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::Web);
    let inode = match state.metadata.get_inode(ino) {
        Ok(Some(i)) => i,
        Ok(None) => return AppError::not_found("Inode not found").into_response(),
        Err(e) => return AppError::internal(e.to_string()).into_response(),
    };
    delete_named_inode(&state, &ctx, &inode).await
}

/// [`delete_file`] for `inode` under its `parent_id` and `name`: the name that
/// is taken out. An inode read from the store carries its first name, so a
/// caller that reached the entry by another name (a public share's walk, SE-2)
/// passes a copy with that name set.
pub(crate) async fn delete_named_inode(
    state: &Arc<crate::api::ApiState>,
    ctx: &crate::fsops::OpCtx,
    inode: &Inode,
) -> axum::response::Response {
    match state.files.delete(ctx, inode).await {
        Ok(()) => (StatusCode::OK, "Deleted").into_response(),
        Err(error) => AppError::from(error).into_response(),
    }
}

/// How many entries one batch copy takes. Every entry is a whole copy of a
/// file's bytes, or of a folder's tree, from one small request.
pub const MAX_BATCH_COPY_INOS: usize = 1000;

/// How many entries one batch move takes. A move is a rename in the tree,
/// cheap on its own, but a request of the default 16 MiB body named about two
/// million of them, and ran them on an async thread (github-issues-2-13-2026-11-24.md A4).
/// The screen sends a larger selection in parts (`batchCopy.ts`).
pub const MAX_BATCH_MOVE_INOS: usize = 1000;

pub async fn rename_file(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(ino): Path<u64>,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<RenameFileRequest>,
) -> impl IntoResponse {
    let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::Web);
    let inode = match state.metadata.get_inode(ino) {
        Ok(Some(i)) => i,
        _ => return AppError::not_found("File not found").into_response(),
    };
    rename_named_inode(&state, &ctx, &inode, &payload.new_name)
}

/// [`rename_file`] for `inode` under its `parent_id` and `name`: the name
/// that is renamed. A caller that reached the entry by a name other than the
/// first one the store keeps (a public share's walk, SE-2) passes a copy with
/// that name set.
pub(crate) fn rename_named_inode(
    state: &Arc<crate::api::ApiState>,
    ctx: &crate::fsops::OpCtx,
    inode: &Inode,
    new_name: &str,
) -> axum::response::Response {
    match state.files.rename(ctx, inode, inode.parent_id, new_name) {
        Ok(()) => StatusCode::OK.into_response(),
        Err(error) => AppError::from(error).into_response(),
    }
}

/// An item a batch move or copy left out, and why (feature-gaps-2026-12-28.md 18).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct SkippedItem {
    pub ino: u64,
    /// `None` for an item the caller does not see, which answers as one that
    /// is not there does.
    pub name: Option<String>,
    pub reason: SkipReason,
}

/// Why an item was left out: what the screen has words for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum SkipReason {
    NameTaken,
    Denied,
    IntoItself,
    Other,
}

impl From<&crate::common::fs_error::FsError> for SkipReason {
    fn from(error: &crate::common::fs_error::FsError) -> Self {
        use crate::common::fs_error::FsError;
        match error {
            FsError::AlreadyExists { .. } => Self::NameTaken,
            FsError::Denied(_) | FsError::NotPermitted(_) => Self::Denied,
            FsError::IntoItself => Self::IntoItself,
            _ => Self::Other,
        }
    }
}

/// The answer's entry for `ino`. Of an item `uid` does not see, neither the
/// name nor the reason is told: the ino in the request is the caller's guess.
fn skipped_item(state: &crate::api::ApiState, uid: u32, ino: u64, reason: SkipReason) -> SkippedItem {
    match state.metadata.get_inode(ino) {
        Ok(Some(inode)) if state.files.policy().may_see(&inode, uid) => {
            SkippedItem { ino, name: Some(inode.name.clone()), reason }
        }
        _ => SkippedItem { ino, name: None, reason: SkipReason::Other },
    }
}

/// What a batch move did. An item that was in the folder already is in
/// neither.
#[derive(Serialize)]
pub struct BatchMoveResponse {
    pub moved_count: usize,
    pub skipped: Vec<SkippedItem>,
}

pub async fn batch_move_files(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<BatchMoveRequest>,
) -> impl IntoResponse {
    let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::Web);
    let dest_parent_ino = payload.destination_parent_ino;
    // The destination as a whole: one the caller cannot see is as invalid
    // as a missing one (SR-54). Each item is asked again by the move.
    match state.files.inode(dest_parent_ino) {
        Ok(dest) if dest.kind == crate::common::inode::FileKind::Directory => {
            match state.files.policy().require_write(&dest, ctx.actor.authority()) {
                Ok(()) => {}
                Err(crate::common::fs_error::FsError::Denied(_)) => {
                    return AppError::forbidden("Destination forbidden").into_response()
                }
                Err(_) => return AppError::bad_request("Invalid destination").into_response(),
            }
        }
        _ => return AppError::bad_request("Invalid destination").into_response(),
    }

    if payload.inos.len() > MAX_BATCH_MOVE_INOS {
        return AppError::new(StatusCode::PAYLOAD_TOO_LARGE, format!("At most {MAX_BATCH_MOVE_INOS} items can be moved at once"))
            .into_response();
    }

    // An item that cannot go is left where it is (not visible, not the
    // caller's to take out, a taken name, a folder into itself), and the answer
    // names it. The tree and the disk are written synchronously, so the loop
    // runs off the async threads.
    let inos = payload.inos;
    let moved = {
        let state = state.clone();
        tokio::task::spawn_blocking(move || {
            let mut answer = BatchMoveResponse { moved_count: 0, skipped: Vec::new() };
            for ino in inos {
                let inode = match state.metadata.get_inode(ino) {
                    // Asked before anything else is: "already there" would
                    // tell where an item the caller does not see is.
                    Ok(Some(inode)) if state.files.policy().may_see(&inode, uid) => inode,
                    _ => {
                        answer.skipped.push(skipped_item(&state, uid, ino, SkipReason::Other));
                        continue;
                    }
                };
                if inode.parent_id == dest_parent_ino {
                    continue;
                }
                match state.files.rename(&ctx, &inode, dest_parent_ino, &inode.name) {
                    Ok(()) => answer.moved_count += 1,
                    Err(error) => answer.skipped.push(skipped_item(&state, uid, ino, SkipReason::from(&error))),
                }
            }
            answer
        })
        .await
    };
    match moved {
        Ok(answer) => (StatusCode::OK, Json(answer)).into_response(),
        Err(_) => AppError::internal("the move did not finish").into_response(),
    }
}

pub async fn batch_copy_files(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<BatchCopyRequest>,
) -> impl IntoResponse {
    let dest_parent_ino = payload.destination_parent_ino;

    let dest_parent_arc = match state.metadata.get_inode(dest_parent_ino) {
        Ok(Some(i)) if i.kind == crate::common::inode::FileKind::Directory => i,
        _ => return AppError::bad_request("Invalid destination").into_response(),
    };

    match crate::api::util::write_denial(&state, &dest_parent_arc, uid) {
        None => {}
        Some(StatusCode::FORBIDDEN) => {
            return AppError::forbidden("Destination forbidden").into_response()
        }
        Some(_) => return AppError::bad_request("Invalid destination").into_response(),
    }

    // One copy of each: the same ino named again was copied again under
    // another name, so a request of a few bytes made as many copies as it
    // had room for, and the number of entries is held (SE-59).
    if payload.inos.len() > MAX_BATCH_COPY_INOS {
        return AppError::new(StatusCode::PAYLOAD_TOO_LARGE, format!("At most {MAX_BATCH_COPY_INOS} items can be copied at once"))
            .into_response();
    }
    let inos: Vec<u64> = {
        let mut seen = std::collections::HashSet::new();
        payload.inos.iter().copied().filter(|ino| seen.insert(*ino)).collect()
    };

    // Each copy runs off the async threads (PA-43), one after another. An
    // item that cannot be copied is skipped (not visible, the root, a folder
    // into itself); once the disk is at its floor the rest would be refused
    // too, and measuring again for each is no use.
    let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::Web);
    let mut copied = Vec::new();
    let mut skipped = Vec::new();
    let mut full = false;
    let mut pending = inos.into_iter();
    while let Some(ino) = pending.next() {
        use crate::common::fs_error::FsError;
        match state
            .files
            .copy(&ctx, ino, dest_parent_ino, crate::fsops::CopyName::Free, crate::fsops::CopyDepth::Tree)
            .await
        {
            Ok(inode) => copied.push(inode_for_viewer(&state, &inode, uid)),
            Err(FsError::NoSpace) => {
                full = true;
                skipped.push(skipped_item(&state, uid, ino, SkipReason::Other));
                skipped.extend(pending.by_ref().map(|ino| skipped_item(&state, uid, ino, SkipReason::Other)));
            }
            Err(error) => {
                if !matches!(error, FsError::NotFound | FsError::IntoItself | FsError::Denied(_)) {
                    crate::api::util::log_api_error(ino, None, None, &format!("Batch copy skipped inode {ino}: {error}"));
                }
                skipped.push(skipped_item(&state, uid, ino, SkipReason::from(&error)));
            }
        }
    }
    // Nothing was copied because the disk is at its floor: say so, instead
    // of a 200 that skipped every entry. A batch that copied some answers
    // with what it copied, and the rest is in `skipped`.
    if full && copied.is_empty() {
        return AppError::new(StatusCode::INSUFFICIENT_STORAGE, "Not enough free disk space to copy").into_response();
    }

    (
        StatusCode::OK,
        Json(BatchCopyResponse {
            copied_count: copied.len(),
            copied,
            skipped,
        }),
    )
        .into_response()
}
