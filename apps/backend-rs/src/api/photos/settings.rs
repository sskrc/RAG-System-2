//! The photo-index directory and extension rules.
//!
//! Split out of the former single `api/photos.rs` (5,364 lines).

use crate::api::error::AppError;
use super::*;

pub async fn get_index_settings(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    State(state): State<Arc<crate::api::ApiState>>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    index_settings_answer(move || build_index_settings_response(&state, uid)).await
}

/// The settings as `work` answers them, off the async runtime's threads and
/// in the heavy-read gate: they count every photo of the library.
async fn index_settings_answer(
    work: impl FnOnce() -> Result<PhotoIndexSettingsResponse, Box<dyn std::error::Error + Send + Sync>> + Send + 'static,
) -> axum::response::Response {
    match crate::api::shares::share_heavy_read(move || work().map_err(|e| AppError::internal(e.to_string()))).await {
        Ok(response) => (StatusCode::OK, Json(response)).into_response(),
        Err(error) => error.into_response(),
    }
}

pub async fn patch_index_settings(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<PatchPhotoIndexSettingsRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    index_settings_answer(move || {
        save_index_settings(&state, uid, payload)?;
        build_index_settings_response(&state, uid)
    })
    .await
}

fn save_index_settings(
    state: &crate::api::ApiState,
    uid: u32,
    payload: PatchPhotoIndexSettingsRequest,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let current = state.photo_store.get_user_index_settings(uid)?;
    let mode = payload.mode.unwrap_or(current.mode);
    let directory_paths = payload
        .directories
        .map(|items| {
            items
                .into_iter()
                .map(|item| (item.path, item.enabled))
                .collect::<Vec<_>>()
        })
        .unwrap_or_else(|| {
            current
                .directory_rules
                .into_iter()
                .collect::<Vec<(String, bool)>>()
        });
    // Rules are stored by directory inode so they survive renames; paths that
    // no longer resolve are dropped.
    let directories: Vec<(u64, bool)> = directory_paths
        .into_iter()
        .filter_map(|(path, enabled)| {
            resolve_directory_ino(state.metadata.as_ref(), &path).map(|ino| (ino, enabled))
        })
        .collect();
    let extensions = payload
        .extensions
        .map(|items| {
            items
                .into_iter()
                .map(|item| (item.extension, item.enabled))
                .collect::<Vec<_>>()
        })
        .unwrap_or_else(|| {
            current
                .extension_rules
                .into_iter()
                .collect::<Vec<(String, bool)>>()
        });

    state
        .photo_store
        .save_user_index_settings(uid, mode, directories, extensions)?;
    Ok(())
}

pub(crate) fn directory_ancestors(path: &str) -> Vec<String> {
    let normalized = normalize_virtual_path(path);
    let dir = directory_path(&normalized);
    let mut out = vec!["/".to_string()];
    if dir == "/" {
        return out;
    }
    let mut current = String::new();
    for part in dir.trim_matches('/').split('/') {
        if part.is_empty() {
            continue;
        }
        current.push('/');
        current.push_str(part);
        out.push(current.clone());
    }
    out
}

pub(crate) fn directory_node_parts(path: &str) -> (Option<String>, String, usize) {
    let parent_path = parent_dir_path(path);
    let name = if path == "/" {
        "/".to_string()
    } else {
        path.rsplit('/').next().unwrap_or(path).to_string()
    };
    let depth = if path == "/" {
        0
    } else {
        path.trim_matches('/').split('/').count()
    };
    (parent_path, name, depth)
}

/// Resolve a virtual directory path to its inode by walking the tree.
pub(crate) fn resolve_directory_ino(
    metadata: &crate::storage::tree::TreeStore,
    path: &str,
) -> Option<u64> {
    let mut current = crate::common::metadata::ROOT_INODE;
    for part in path.split('/').filter(|part| !part.is_empty()) {
        current = metadata.lookup(current, part).ok().flatten()?;
    }
    let inode = metadata.get_inode(current).ok().flatten()?;
    (inode.kind == FileKind::Directory).then_some(current)
}

pub(crate) fn build_index_settings_response(
    state: &crate::api::ApiState,
    uid: u32,
) -> Result<PhotoIndexSettingsResponse, Box<dyn std::error::Error + Send + Sync>> {
    let settings = state.photo_store.get_user_index_settings(uid)?;
    // Not grouped in SQL: the media type shown next to an extension is the one
    // of the first asset with it in path order, which a GROUP BY would have to
    // reproduce with a tie-break. The `get_inode` per asset is gone all the
    // same — visibility is a SQL predicate now. This is the
    // admin settings screen, and it deliberately counts the whole catalog
    // (index_uid = None) rather than the user's indexed subset.
    let assets = state
        .photo_store
        .list_index_catalog_entries(asset_visibility_filter(state, uid))?;

    let mut directory_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut extension_counts: BTreeMap<String, (String, usize)> = BTreeMap::new();
    for asset in assets {
        for dir in directory_ancestors(&asset.virtual_path) {
            *directory_counts.entry(dir).or_insert(0) += 1;
        }
        let extension = asset
            .extension
            .trim()
            .trim_start_matches('.')
            .to_ascii_lowercase();
        if extension.is_empty() {
            continue;
        }
        let entry = extension_counts
            .entry(extension)
            .or_insert_with(|| (asset.media_type.clone(), 0));
        entry.1 += 1;
    }

    let directories = directory_counts
        .into_iter()
        .map(|(path, asset_count)| {
            let (parent_path, name, depth) = directory_node_parts(&path);
            let enabled = crate::stores::photo_store::PhotoStore::effective_index_dir_enabled(
                &settings.mode,
                &settings.directory_rules,
                &path,
            );
            PhotoIndexDirectorySetting {
                path,
                parent_path,
                name,
                depth,
                asset_count,
                enabled,
            }
        })
        .collect::<Vec<_>>();

    let extensions = extension_counts
        .into_iter()
        .map(|(extension, (media_type, asset_count))| {
            let enabled = crate::stores::photo_store::PhotoStore::effective_index_extension_enabled(
                &settings.mode,
                &settings.extension_rules,
                &extension,
            );
            PhotoIndexExtensionSetting {
                extension,
                media_type,
                asset_count,
                enabled,
            }
        })
        .collect::<Vec<_>>();

    Ok(PhotoIndexSettingsResponse {
        mode: settings.mode,
        directories,
        extensions,
    })
}
