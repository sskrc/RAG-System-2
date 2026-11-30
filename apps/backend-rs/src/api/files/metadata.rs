//! An inode's metadata (by number and by uuid) and whether it or a folder
//! above it is shared or published.

use super::*;

fn metadata_response(
    state: &crate::api::ApiState,
    inode_arc: &Arc<Inode>,
    uid: u32,
) -> InodeMetadataResponse {
    let inode = inode_for_viewer(state, inode_arc, uid);
    let virtual_path = state.metadata.full_path(inode.id)
        .unwrap_or_else(|_| {
            if inode.name.is_empty() {
                "/".to_string()
            } else {
                format!("/{}", inode.name)
            }
        });
    let rag_index_state = state.system.get_rag_index_state(&inode.file_uuid).ok().flatten();
    InodeMetadataResponse {
        inode,
        virtual_path,
        rag_index_state,
    }
}

pub async fn get_link_status(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(ino): Path<u64>,
    State(state): State<Arc<crate::api::ApiState>>,
) -> impl IntoResponse {
    let inode = match state.metadata.get_inode(ino) {
        Ok(Some(i)) => i,
        Ok(None) => return AppError::not_found("File not found").into_response(),
        Err(e) => return AppError::internal(e.to_string()).into_response(),
    };
    // 404 like a missing inode: the number is sequential (SR-54).
    if !check_visible(&state, &inode, uid) {
        return AppError::not_found("File not found").into_response();
    }

    let allow_sharing = state
        .settings
        .current().allow_sharing;
    let allow_publishing = state
        .settings
        .current().allow_publishing;

    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();

    // The inode and its ancestors, each with whether the caller sees it
    // for real (not only as a folder on the way to something visible below
    // it). A link on a folder the caller cannot read is not told of unless
    // the caller made it (SD-52).
    let admin = state.is_admin_uid(uid);
    let mut chain: Vec<(u64, bool)> = Vec::new();
    let mut cur = Some((*inode).clone());
    while let Some(node) = cur {
        let sees = check_visible(&state, &node, uid)
            && !crate::services::access::seen_only_through_descendants(&state, &node, uid);
        chain.push((node.id, sees));
        if node.parent_id == 0 || node.parent_id == node.id {
            break;
        }
        cur = match state.metadata.get_inode(node.parent_id) {
            Ok(Some(p)) => Some((*p).clone()),
            _ => None,
        };
    }

    let mut direct_shared = false;
    let mut inherited_shared = false;
    if allow_sharing {
        for (ancestor, sees) in &chain {
            let shares = state.system.list_shares_for_inode(*ancestor)
                .unwrap_or_default();
            let active = shares.iter().any(|s| {
                s.expires_at.map(|exp| exp > now).unwrap_or(true)
                    && (*sees || admin || s.created_by == uid)
            });
            if active {
                if *ancestor == ino {
                    direct_shared = true;
                } else {
                    inherited_shared = true;
                }
            }
        }
    }

    let mut direct_published = false;
    let mut inherited_published = false;
    if allow_publishing {
        let pages = state.system.list_pages().unwrap_or_default();
        for page in pages {
            let Some((_, sees)) = chain.iter().find(|(id, _)| *id == page.inode_id) else {
                continue;
            };
            if !(*sees || admin || page.owner_uid == uid) {
                continue;
            }
            if page.expires_at.map(|exp| exp > now).unwrap_or(true) {
                if page.inode_id == ino {
                    direct_published = true;
                } else {
                    inherited_published = true;
                }
            }
        }
    }

    Json(LinkStatusResponse {
        direct_shared,
        inherited_shared,
        direct_published,
        inherited_published,
    })
    .into_response()
}

pub async fn get_metadata(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(ino): Path<u64>,
    State(state): State<Arc<crate::api::ApiState>>,
) -> impl IntoResponse {
    match state.metadata.get_inode(ino) {
        Ok(Some(inode_arc)) => {
            if check_visible(&state, &inode_arc, uid) {
                (StatusCode::OK, Json(metadata_response(&state, &inode_arc, uid))).into_response()
            } else {
                AppError::not_found("Inode not found").into_response()
            }
        }
        Ok(None) => AppError::not_found("Inode not found").into_response(),
        Err(e) => AppError::internal(e.to_string()).into_response(),
    }
}

pub async fn get_metadata_by_uuid(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(uuid): Path<String>,
    State(state): State<Arc<crate::api::ApiState>>,
) -> impl IntoResponse {
    match state.metadata.get_inode_by_uuid(&uuid) {
        Ok(Some(inode_arc)) => {
            if check_visible(&state, &inode_arc, uid) {
                (StatusCode::OK, Json(metadata_response(&state, &inode_arc, uid))).into_response()
            } else {
                AppError::not_found("Inode not found").into_response()
            }
        }
        Ok(None) => AppError::not_found("Inode not found").into_response(),
        Err(e) => AppError::internal(e.to_string()).into_response(),
    }
}
