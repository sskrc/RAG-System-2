//! Finding a share from its token and walking inside it: the record, the
//! gate and cookie, an album's entries, a path or a uuid narrowed to what the
//! share covers, and the names a visitor is shown.

use super::*;

pub(super) fn is_share_valid(share: &Share) -> Result<(), AppError> {
    if crate::api::util::is_expired(share.expires_at) {
        return Err(AppError::new(StatusCode::GONE, "Share link has expired".to_string()));
    }
    Ok(())
}

/// The share's lock (`api::link_gate`).
pub(super) fn share_gate<'a>(share: &'a Share) -> crate::api::link_gate::LinkGate<'a> {
    crate::api::link_gate::LinkGate::new(crate::api::link_gate::LinkScope::Share, &share.token, share.password_hash.as_deref())
}

pub(super) fn ensure_share_cookie(
    share: &Share,
    headers: &axum::http::HeaderMap,
) -> Result<(), AppError> {
    share_gate(share).require_unlocked(headers)
}

pub(crate) fn load_public_share_record(
    state: &Arc<ApiState>,
    token: &str,
    headers: Option<&axum::http::HeaderMap>,
) -> Result<Share, AppError> {
    // A drawing's grant, only inside the server's own call for it: no share of the
    // store's, whether sharing is on or not (chat-view-file-as-image-2026-12-01.md).
    if token.starts_with(crate::common::view_grant::TOKEN_PREFIX) {
        return crate::common::view_grant::share_of(token).ok_or(AppError::not_found("Share not found".to_string()));
    }
    if !sharing_enabled(state) {
        return Err(AppError::not_found("Share not found".to_string()));
    }

    let share = state.system.get_share(token)
        .map_err(|e| AppError::internal(e.to_string()))?
        .ok_or(AppError::not_found("Share not found".to_string()))?;
    // The heavy-read gate counts the share by this token, the one it is
    // stored under, not by how the path spelled it (SE-68).
    crate::common::heavy_read::settle_share(&share.token);
    // A link acts as the account that made it. One whose creator the identity
    // provider no longer has is not served, whatever it was set to allow
    // (security-review-2026-10-10.md SD-43).
    if state.directory.account_is_gone(share.created_by) {
        return Err(AppError::not_found("Share not found".to_string()));
    }
    is_share_valid(&share)?;

    if let Some(headers) = headers {
        ensure_share_cookie(&share, headers)?;
    }

    Ok(share)
}

pub(super) fn unique_album_child_name(
    children: &std::collections::BTreeMap<String, u64>,
    filename: &str,
    asset_id: i64,
) -> String {
    if !children.contains_key(filename) {
        return filename.to_string();
    }
    let path = std::path::Path::new(filename);
    let stem = path
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or(filename);
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| format!(".{value}"))
        .unwrap_or_default();
    let candidate = format!("{stem} ({asset_id}){extension}");
    if !children.contains_key(&candidate) {
        return candidate;
    }

    let mut suffix = 2_u32;
    loop {
        let candidate = format!("{stem} ({asset_id}-{suffix}){extension}");
        if !children.contains_key(&candidate) {
            return candidate;
        }
        suffix = suffix.saturating_add(1);
    }
}

/// The photos of an album share that its owner may see, as a directory
/// listing would name them: `(name, inode)`, in the album's order, with the
/// names made unique. One query (the owner's index rules and visibility are
/// in its SQL), then names in memory; it used to read each photo's row,
/// inode, ACL and index rules in turn on every request (SD-14).
pub(super) fn album_share_entries(
    state: &Arc<ApiState>,
    owner_uid: u32,
    album_id: i64,
) -> Result<Vec<(String, u64)>, AppError> {
    let gate = album_share_gate(state, owner_uid, album_id);
    let rows = state
        .photo_store
        .album_share_rows(album_id, &gate)
        .map_err(|e| AppError::internal(e.to_string()))?;
    let mut names: std::collections::BTreeMap<String, u64> = std::collections::BTreeMap::new();
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let child_name = unique_album_child_name(&names, &row.filename, row.asset_id);
        names.insert(child_name.clone(), row.ino);
        out.push((child_name, row.ino));
    }
    Ok(out)
}

/// What `owner_uid` may see of an album, as SQL (`asset_gate` with the album
/// as its scope).
pub(super) fn album_share_gate(
    state: &Arc<ApiState>,
    owner_uid: u32,
    album_id: i64,
) -> crate::stores::photo_store::AssetGate {
    crate::services::photo_visibility::asset_gate(state, owner_uid, CatalogScope::Album { album_id, owner_uid })
}

/// The sum of the sizes of an album share's photos: one aggregate query.
pub(super) fn album_share_total_size(
    state: &Arc<ApiState>,
    owner_uid: u32,
    album_id: i64,
) -> Result<u64, AppError> {
    let gate = album_share_gate(state, owner_uid, album_id);
    state
        .photo_store
        .album_share_total_size(&gate)
        .map_err(|e| AppError::internal(e.to_string()))
}

/// The entries of a folder of a share: a folder's in the tree, an album's
/// from the photo store.
pub(crate) fn share_children(
    state: &Arc<ApiState>,
    folder: &ShareNode,
) -> Result<Vec<(String, u64)>, AppError> {
    let inode = match folder {
        ShareNode::Album(album) => return album_share_entries(state, album.owner, album.id),
        ShareNode::Inode(inode) => inode,
        ShareNode::Chat(_) => return Ok(Vec::new()),
    };
    Ok(state
        .metadata
        .readdir(inode.id)
        .map_err(|e| AppError::internal(e.to_string()))?
        .into_iter()
        .map(|entry| (entry.name, entry.ino))
        .collect())
}

/// Run a scan of a share's directory (`work`) on a blocking thread rather
/// than on an async worker. An album's scan (a listing with one inode read
/// per photo, a ZIP's entries) is also one of the few heavy reads at a time,
/// the slot held by the thread that scans (`gated`; SD-14).
pub(crate) async fn scan_share<T: Send + 'static>(
    gated: bool,
    work: impl FnOnce() -> Result<T, AppError> + Send + 'static,
) -> Result<T, AppError> {
    let slot = if gated {
        match crate::common::heavy_read::enter().await {
            Some(slot) => Some(slot),
            None => {
                return Err(AppError::new(StatusCode::SERVICE_UNAVAILABLE, "Too many large reads at once; try again shortly".to_string()))
            }
        }
    } else {
        None
    };
    tokio::task::spawn_blocking(move || {
        let _slot = slot;
        work()
    })
    .await
    .map_err(|e| AppError::internal(e.to_string()))?
}

pub(super) fn share_lookup(
    state: &Arc<ApiState>,
    folder: &ShareNode,
    name: &str,
) -> Result<Option<u64>, AppError> {
    let inode = match folder {
        ShareNode::Album(_) => {
            return Ok(share_children(state, folder)?
                .into_iter()
                .find(|(child_name, _)| child_name == name)
                .map(|(_, ino)| ino))
        }
        ShareNode::Inode(inode) => inode,
        ShareNode::Chat(_) => return Ok(None),
    };
    state
        .metadata
        .lookup(inode.id, name)
        .map_err(|e| AppError::internal(e.to_string()))
}

/// The album `share` was made on, as its creator has it.
pub(super) fn load_shared_album(
    state: &Arc<ApiState>,
    share: &Share,
    album_id: i64,
) -> Result<Arc<SharedAlbum>, AppError> {
    let album = state
        .photo_store
        .get_album(album_id, share.created_by)
        .map_err(|e| AppError::internal(e.to_string()))?
        .ok_or(AppError::not_found("Photo album not found".to_string()))?;
    Ok(Arc::new(SharedAlbum {
        id: album.id,
        owner: share.created_by,
        title: album.title,
        updated_at: album.updated_at,
    }))
}

/// A share by its token, and what it opens on. `headers` carries the
/// browser cookies for the password check; `None` only for a caller that
/// authorised the request otherwise.
pub(crate) fn load_public_share(
    state: &Arc<ApiState>,
    token: &str,
    headers: Option<&axum::http::HeaderMap>,
) -> Result<(Share, ShareNode), AppError> {
    let share = load_public_share_record(state, token, headers)?;
    let root_ino = match &share.target {
        &ShareTarget::Album(album_id) => {
            let album = load_shared_album(state, &share, album_id)?;
            return Ok((share, ShareNode::Album(album)));
        }
        ShareTarget::Chat(session_id) => {
            // The creator's conversation, while it is still theirs.
            let session = state
                .ai_chat_store
                .get_session(session_id, share.created_by)
                .map_err(|e| AppError::internal(e.to_string()))?
                .ok_or(AppError::not_found("Share not found".to_string()))?;
            let chat = SharedChat {
                session_id: session.id,
                owner: share.created_by,
                title: session.title,
                updated_at: session.updated_at,
            };
            return Ok((share, ShareNode::Chat(Arc::new(chat))));
        }
        &ShareTarget::Tree(ino) => ino,
    };
    let root_inode = state
        .metadata
        .get_inode(root_ino)
        .map_err(|e| AppError::internal(e.to_string()))?
        .ok_or(AppError::not_found("Target file not found or deleted".to_string()))?;

    // A root that lost its last name (unlinked while a handle is open, or
    // waiting in the removal queue) is gone: it is nowhere in the tree to
    // be walked from, and its path is nothing, not `/`
    // (security-review-2026-10-12.md SE-24).
    if share_root_path(state, root_inode.id)?.is_none() {
        return Err(AppError::not_found("Target file not found or deleted".to_string()));
    }

    let root_inode = Arc::new(crate::api::files::inode_for_response(
        state.as_ref(),
        &root_inode,
        share.created_by,
    ));

    if !crate::services::access::check_visible(state, &root_inode, share.created_by) {
        return Err(AppError::not_found("Share not found".to_string()));
    }

    Ok((share, ShareNode::Inode(root_inode)))
}

/// The path of a share's root inode: `/` for the root folder, `None` for an
/// inode with no name in the tree. `util::get_full_path` answers `/` for
/// both, which is right for a label and wrong for a confinement.
pub(super) fn share_root_path(
    state: &Arc<ApiState>,
    ino: u64,
) -> Result<Option<String>, AppError> {
    state
        .metadata
        .get_path(ino)
        .map_err(|e| AppError::internal(e.to_string()))
}

/// What a `path` below the share root names.
pub(super) fn resolve_shared_path(
    state: &Arc<ApiState>,
    root: &ShareNode,
    query_path: Option<&String>,
    uid: u32,
) -> Result<ShareNode, AppError> {
    walk_shared_path(state, root, query_path, uid).map(|(_, target)| target)
}

/// The inode a `path` below the share root names: not the album of an album
/// share.
pub(super) fn resolve_shared_inode(
    state: &Arc<ApiState>,
    root: &ShareNode,
    query_path: Option<&String>,
    uid: u32,
) -> Result<Arc<crate::common::inode::Inode>, AppError> {
    resolve_shared_path(state, root, query_path, uid)?.into_inode()
}

/// The inode a `path` below the share root names, and the folder and name the
/// walk found it by (`None` for the root itself).
///
/// The target is returned as the store read it, which for a file with more
/// than one name is its first name, not the one the walk used (`load_inodes`
/// orders by parent and name). What an endpoint that changes a name needs is
/// [`named_by_the_walk`] of this pair.
pub(super) fn walk_shared_path(
    state: &Arc<ApiState>,
    root: &ShareNode,
    query_path: Option<&String>,
    uid: u32,
) -> Result<(Option<WalkedName>, ShareNode), AppError> {
    let mut parent: Option<WalkedName> = None;
    let mut current = root.clone();
    if let Some(req_path) = query_path {
        for part in req_path.split('/') {
            if part.is_empty() {
                continue;
            }
            if part == "." || part == ".." {
                return Err(AppError::bad_request("Invalid path".to_string()));
            }
            if !current.is_dir() {
                return Err(AppError::bad_request("Cannot navigate into a file".to_string()));
            }
            let child_ino = share_lookup(state, &current, part)?.ok_or(AppError::not_found(format!("Path part not found: {}", part)))?;
            let child = state
                .metadata
                .get_inode(child_ino)
                .map_err(|e| AppError::internal(e.to_string()))?
                .ok_or(AppError::not_found("File not found".to_string()))?;
            if !crate::services::access::check_visible(state, &child, uid) {
                return Err(AppError::not_found("File not found".to_string()));
            }
            parent = Some((current, part.to_string()));
            current = ShareNode::Inode(child);
        }
    }

    Ok((parent, current))
}

/// `target` under the name the walk reached it by: a copy whose `parent_id`
/// and `name` are `parent`'s id and `name` (SE-2).
///
/// An inode with hard links has a name in each of several folders, and the
/// store keeps only the first (`parent_id` / `name`, ordered by folder number
/// and name). The walk proved the name it used lies in the share; the first
/// name may be in the owner's tree outside it. A delete or a rename that went
/// by the first name took out, or renamed, a name the share does not cover,
/// and the next delete of the name inside then took the file and its content.
/// An album is no folder of the tree, so it leaves the inode as it was.
pub(super) fn named_by_the_walk(
    (parent, name): &WalkedName,
    target: &crate::common::inode::Inode,
) -> crate::common::inode::Inode {
    let mut named = target.clone();
    if let ShareNode::Inode(parent) = parent {
        named.parent_id = parent.id;
        named.name = name.clone();
    }
    named
}

/// Whether `candidate` is the share root or lives under it, with every step of
/// the way visible to the share's owner.
///
/// Two shapes, because an album's photos have their real parents elsewhere
/// in the tree: the chain walk would never reach the album, so a photo is
/// matched against its items instead.
pub(super) fn ensure_under_share_root(
    state: &Arc<ApiState>,
    root: &ShareNode,
    candidate: &Arc<crate::common::inode::Inode>,
    uid: u32,
) -> Result<(), AppError> {
    let missing = || AppError::not_found("File not found".to_string());

    // Only an album is matched against its items. A folder share read its
    // whole root for every `?uuid=` request first, before the walk up that
    // decides it (security-review-fixes-2026-10-06.md SR-58).
    let root_inode = match root {
        ShareNode::Inode(inode) => inode,
        // A file the conversation showed (its messages' `presented_files`
        // and `sources`, a card's `uploaded`), as its owner sees it now: a
        // file they lost the sight of is not served (chat-share-link-2026-11-22.md).
        // A folder it showed is its name in the message only: through it the
        // download's ZIP and the walks would reach every file below.
        ShareNode::Chat(chat) => {
            if candidate.kind == crate::common::inode::FileKind::Directory {
                return Err(missing());
            }
            let shown = state
                .ai_chat_store
                .session_shows_file(&chat.session_id, &candidate.file_uuid)
                .map_err(|e| AppError::internal(e.to_string()))?;
            if shown && crate::services::access::check_visible(state, candidate, uid) {
                return Ok(());
            }
            return Err(missing());
        }
        ShareNode::Album(album) => {
            // One lookup in the album's items, then the owner's view of that
            // one photo: not the whole album's listing on every request
            // (SD-14).
            let listed = state
                .photo_store
                .album_has_asset(album.id, album.owner, candidate.id as i64)
                .map_err(|e| AppError::internal(e.to_string()))?;
            let in_index = state
                .photo_store
                .get_asset(candidate.id as i64)
                .map_err(|e| AppError::internal(e.to_string()))?
                .is_some_and(|asset| {
                    state
                        .photo_store
                        .asset_index_visible_for_user(uid, &asset)
                        .unwrap_or(true)
                });
            if listed && in_index && crate::services::access::check_visible(state, candidate, uid) {
                return Ok(());
            }
            return Err(missing());
        }
    };

    let by_parents = (|| {
        let mut current_inode = candidate.clone();
        loop {
            if !crate::services::access::check_visible(state, &current_inode, uid) {
                return Err(missing());
            }

            if current_inode.id == root_inode.id {
                return Ok(());
            }

            if current_inode.parent_id == 0 || current_inode.parent_id == current_inode.id {
                return Err(missing());
            }

            current_inode = state
                .metadata
                .get_inode(current_inode.parent_id)
                .map_err(|e| AppError::internal(e.to_string()))?
                .ok_or_else(missing)?;
        }
    })();
    // A hard-linked file has a parent for its first name only: with that one
    // outside the share, the walk up never meets the root. Its other names
    // are looked at too, and the file is in the share when one of them is
    // below the root and each folder down to it is visible to the creator.
    if by_parents.is_err() && candidate.kind == crate::common::inode::FileKind::File {
        if let Some(path) = state.metadata.get_path_below(candidate.id, root_inode.id).map_err(|e| AppError::internal(e.to_string()))? {
            if name_below_is_visible(state, root_inode, &path, candidate.id, uid)? {
                return Ok(());
            }
        }
    }
    by_parents
}

/// Whether the first name of `inode` (the parent the store keeps for it) is
/// below the share's `root`: the walk up its parents meets the root.
pub(super) fn first_name_is_below(
    state: &Arc<ApiState>,
    root: &Arc<crate::common::inode::Inode>,
    inode: &Arc<crate::common::inode::Inode>,
) -> Result<bool, AppError> {
    let mut current = inode.clone();
    for _ in 0..=crate::common::names::MAX_PATH_BYTES {
        if current.id == root.id {
            return Ok(true);
        }
        if current.parent_id == 0 || current.parent_id == current.id {
            return Ok(false);
        }
        current = match state.metadata.get_inode(current.parent_id).map_err(|e| AppError::internal(e.to_string()))? {
            Some(parent) => parent,
            None => return Ok(false),
        };
    }
    Ok(false)
}

/// Whether `path` (a name below `root`, `a/b/file`) leads to the file `ino`
/// through folders the creator `uid` may see, root and file included.
pub(super) fn name_below_is_visible(
    state: &Arc<ApiState>,
    root: &Arc<crate::common::inode::Inode>,
    path: &str,
    ino: u64,
    uid: u32,
) -> Result<bool, AppError> {
    let internal = |e: Box<dyn std::error::Error + Send + Sync>| AppError::internal(e.to_string());
    let mut current = root.clone();
    if !crate::services::access::check_visible(state, &current, uid) {
        return Ok(false);
    }
    for segment in path.split('/').filter(|segment| !segment.is_empty()) {
        let Some(child) = state.metadata.lookup(current.id, segment).map_err(internal)? else {
            return Ok(false);
        };
        let Some(inode) = state.metadata.get_inode(child).map_err(internal)? else {
            return Ok(false);
        };
        if !crate::services::access::check_visible(state, &inode, uid) {
            return Ok(false);
        }
        current = inode;
    }
    Ok(current.id == ino)
}

/// The name a file is shown by through a share: its last name below the
/// share's root, not the first name the store keeps, which a hard link may
/// have in a folder outside the share (open-research-priority-fixes-2026-10-26.md).
/// The root itself is shown by its own name.
pub(crate) fn share_shown_name(
    state: &Arc<ApiState>,
    root: &ShareNode,
    inode: &Arc<crate::common::inode::Inode>,
) -> Result<String, AppError> {
    let relative = share_relative_path(state, root, inode)?;
    Ok(relative.rsplit('/').next().unwrap_or(&relative).to_string())
}

pub(crate) fn resolve_shared_inode_by_uuid(
    state: &Arc<ApiState>,
    root: &ShareNode,
    query_uuid: &str,
    uid: u32,
) -> Result<Arc<crate::common::inode::Inode>, AppError> {
    let candidate = state
        .metadata
        .get_inode_by_uuid(query_uuid)
        .map_err(|e| AppError::internal(e.to_string()))?
        .ok_or(AppError::not_found("File not found".to_string()))?;

    ensure_under_share_root(state, root, &candidate, uid)?;
    Ok(candidate)
}

/// A reference written inside a shared file (`tex/body.png` in a PMX,
/// `images/a.png` in a markdown file), resolved against the directory holding
/// that file.
///
/// The base is the file rather than the share root because a viewer knows the
/// uuid it was handed and not its path below the root - `?path=` alone cannot
/// serve a model in a subfolder. A file share is refused: it says "this one
/// file", and resolving from its parent would hand out the neighbours.
///
/// `..` is allowed (OBJ/MTL and PMX write it), but the walk keeps the folders
/// it is in as a stack that starts at the share root, and a `..` at the root
/// has nowhere to go. The walk never reads a folder the share does not cover,
/// and every way it can fail - a name that is not there, a name the owner
/// cannot see, a file entered as if it were a folder, a step above the root -
/// is the same 404. Held only to a check on the result, the status code of a
/// walk that went out and came back told a visitor which names exist in the
/// owner's folders, and whether each is a file (SE-36). An album share is one
/// folder whose entries are its photos, so its walk starts there and not in
/// the photo's real folder.
pub(crate) fn resolve_shared_relative(
    state: &Arc<ApiState>,
    root: &ShareNode,
    query_uuid: &str,
    relative: &str,
    uid: u32,
) -> Result<Arc<crate::common::inode::Inode>, AppError> {
    let missing = || AppError::not_found("File not found".to_string());
    let internal = |e: Box<dyn std::error::Error + Send + Sync>| AppError::internal(e.to_string());
    if !root.is_dir() {
        return Err(AppError::bad_request("Share is a single file".to_string()));
    }
    // The shape of the reference says nothing about the tree, so its refusals
    // may stay 400.
    let steps = crate::api::files::relative_steps(relative)?;

    let base = resolve_shared_inode_by_uuid(state, root, query_uuid, uid)?;

    // The folders from the share root down to the one the base is in.
    let mut folders: Vec<ShareNode> = Vec::new();
    if let ShareNode::Inode(root_inode) = root {
        let mut folder = if base.kind == crate::common::inode::FileKind::Directory {
            base.clone()
        } else {
            state
                .metadata
                .get_inode(base.parent_id)
                .map_err(internal)?
                .ok_or_else(missing)?
        };
        while folder.id != root_inode.id {
            let parent_id = folder.parent_id;
            folders.push(ShareNode::Inode(folder));
            if parent_id == 0 || folders.len() > crate::common::names::MAX_PATH_BYTES {
                return Err(missing());
            }
            folder = state
                .metadata
                .get_inode(parent_id)
                .map_err(internal)?
                .ok_or_else(missing)?;
        }
        folders.reverse();
    }
    folders.insert(0, root.clone());

    let visible = |inode: &crate::common::inode::Inode| crate::services::access::check_visible(state, inode, uid);
    let mut current = folders.last().cloned().ok_or_else(missing)?;
    let last = steps.len() - 1;
    for (n, part) in steps.into_iter().enumerate() {
        if part == ".." {
            // The share root is the floor.
            if folders.len() <= 1 {
                return Err(missing());
            }
            folders.pop();
            current = folders.last().cloned().ok_or_else(missing)?;
            continue;
        }
        let child_ino = share_lookup(state, &current, part)?.ok_or_else(missing)?;
        let child = state
            .metadata
            .get_inode(child_ino)
            .map_err(internal)?
            .ok_or_else(missing)?;
        if !visible(&child) {
            return Err(missing());
        }
        let child = ShareNode::Inode(child);
        if child.is_dir() {
            folders.push(child.clone());
        } else if n != last {
            return Err(missing());
        }
        current = child;
    }

    // A walk that ends on the album (`a/..`) names no file.
    let current = current.into_inode().map_err(|_| missing())?;
    // The walk is by names below the root; this is the first name of the
    // result, which a request that changes a name (resolve_named_entry) acts
    // on, so it has to be inside the share as well.
    ensure_under_share_root(state, root, &current, uid)?;
    Ok(current)
}

/// The path of `inode` inside the share, for what a visitor is shown (the AI
/// report's path, a selection ZIP's entry names). `inode` is already known to
/// be in the share; 404 when none of its names is below the share root.
pub(crate) fn share_relative_path(
    state: &Arc<ApiState>,
    root: &ShareNode,
    inode: &Arc<crate::common::inode::Inode>,
) -> Result<String, AppError> {
    let root_inode = match root {
        ShareNode::Album(_) => {
            return share_children(state, root)?
                .into_iter()
                .find_map(|(name, child_ino)| (child_ino == inode.id).then_some(name))
                .ok_or(AppError::not_found("File not found".to_string()))
        }
        ShareNode::Inode(root_inode) => root_inode,
        // A file a conversation showed is named by its own name: the row the
        // visitor reads already says where it is.
        ShareNode::Chat(_) => return Ok(inode.name.clone()),
    };
    if inode.id == root_inode.id {
        return Ok(inode.name.clone());
    }

    // A hard-linked file has a name for each folder it is in. The one shown
    // is one of the names below the share root: the first name the store
    // keeps may be in a folder outside the share, and showing that is
    // showing the creator's folders (SE-6).
    state
        .metadata
        .get_path_below(inode.id, root_inode.id)
        .map_err(|e| AppError::internal(e.to_string()))?
        .ok_or(AppError::not_found("File not found".to_string()))
}

/// Resolve a share token to its file. `headers` carries the browser cookies
/// for the password check; pass `None` only after the caller has authorised
/// the request by other means (WOPI share tokens).
pub(crate) async fn verify_and_get_inode_uuid(
    state: &Arc<ApiState>,
    token: &str,
    headers: Option<&axum::http::HeaderMap>,
    query_path: Option<&String>,
) -> Result<(String, crate::common::inode::Inode), AppError> {
    let (share, root) = load_public_share(state, token, headers)?;
    let inode = resolve_shared_inode(state, &root, query_path, share.created_by)?;

    if inode.kind == crate::common::inode::FileKind::Directory {
        return Err(AppError::bad_request("Item is a directory".to_string()));
    }

    Ok((inode.file_uuid.clone(), (*inode).clone()))
}
