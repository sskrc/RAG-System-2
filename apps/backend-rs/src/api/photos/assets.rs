//! Asset listing, detail and search — the surface the gallery reads.
//!
//! Split out of the former single `api/photos.rs` (5,364 lines).

use super::*;

pub async fn reindex_asset(
    headers: axum::http::HeaderMap,
    Path(asset_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    let asset = match state.photo_store.get_asset(asset_id) {
        Ok(Some(asset)) => asset,
        Ok(None) => return (StatusCode::NOT_FOUND, "Photo asset not found").into_response(),
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    if !asset_visible_in_photo_index(&state, &asset, uid) {
        return (StatusCode::NOT_FOUND, "Photo asset not found").into_response();
    }
    if queue_photo_index(&state, &asset).await {
        if let Ok(Some(updated)) = state.photo_store.get_asset(asset.id) {
            emit_photo_asset_changed(&state, &updated, "reindex_queued");
        }
        StatusCode::ACCEPTED.into_response()
    } else {
        (
            StatusCode::BAD_GATEWAY,
            "Failed to enqueue photo index task",
        )
            .into_response()
    }
}

pub async fn apply_asset_index_result(
    headers: axum::http::HeaderMap,
    Path(asset_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<PhotoIndexResult>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    if let Err(response) = ensure_internal_request(&headers, &state) {
        return response;
    }

    match state.photo_store.apply_index_result(asset_id, payload) {
        Ok(summary) => {
            emit_photo_asset_changed(&state, &summary.asset, "index_result");
            emit_photo_people_changed_for_asset(&state, Some(summary.asset.id), "index_result");
            queue_photo_similarity_refresh(&state, summary.asset.id);
            (StatusCode::OK, Json(summary)).into_response()
        }
        Err(e) => (StatusCode::BAD_REQUEST, e.to_string()).into_response(),
    }
}

pub async fn get_asset(
    headers: axum::http::HeaderMap,
    Path(asset_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    let asset = match state.photo_store.get_asset(asset_id) {
        Ok(Some(asset)) => asset,
        Ok(None) => return (StatusCode::NOT_FOUND, "Photo asset not found").into_response(),
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    if !asset_visible_in_photo_index(&state, &asset, uid) {
        return (StatusCode::NOT_FOUND, "Photo asset not found").into_response();
    }
    let faces = match state.photo_store.list_asset_faces(asset.id) {
        Ok(faces) => faces,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    (
        StatusCode::OK,
        Json(PhotoAssetDetailResponse {
            asset: asset_response(asset),
            faces,
        }),
    )
        .into_response()
}

pub async fn get_asset_by_file_uuid(
    headers: axum::http::HeaderMap,
    Path(file_uuid): Path<String>,
    State(state): State<Arc<crate::api::ApiState>>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    let assets = match state.photo_store.list_assets_by_file_uuid(&file_uuid) {
        Ok(assets) => assets,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    let Some(asset) = assets
        .into_iter()
        .find(|asset| asset_visible_in_photo_index(&state, asset, uid))
    else {
        return (StatusCode::NOT_FOUND, "Photo asset not found").into_response();
    };
    let faces = match state.photo_store.list_asset_faces(asset.id) {
        Ok(faces) => faces,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    (
        StatusCode::OK,
        Json(PhotoAssetDetailResponse {
            asset: asset_response(asset),
            faces,
        }),
    )
        .into_response()
}

pub async fn search_assets(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<SearchPhotosRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    let query_text = payload.query.clone().unwrap_or_default();
    let resolved_people = resolve_people_from_query(&state, &query_text);
    let mut person_ids = payload.person_ids;
    let mut cluster_keys = payload.cluster_keys;
    for person in &resolved_people {
        person_ids.push(person.id);
        cluster_keys.extend(person.cluster_keys.clone());
    }
    person_ids.sort_unstable();
    person_ids.dedup();
    cluster_keys.sort();
    cluster_keys.dedup();

    let page_size = payload.limit.unwrap_or(120).clamp(1, 500);
    let base_query = PhotoAssetQuery {
        media_type: payload.media_type,
        q: payload.query,
        file_uuids: Vec::new(),
        inos: Vec::new(),
        labels: Vec::new(),
        label_match_all: false,
        camera: payload.camera,
        cameras: payload.cameras,
        camera_match_all: is_match_all(payload.camera_match.as_deref()),
        place: payload.place,
        places: payload.places,
        place_match_all: is_match_all(payload.place_match.as_deref()),
        gps_bounds: payload.gps_bounds.map(PhotoGpsBounds::from),
        date_from: payload.date_from,
        date_to: payload.date_to,
        dir_prefixes: payload.dir_prefixes,
        person_ids,
        person_match_all: is_match_all(payload.person_match.as_deref()),
        person_id_groups: Vec::new(),
        cluster_ids: payload.cluster_ids,
        cluster_keys: cluster_keys.clone(),
        album_id: None,
        album_owner_uid: None,
        index_uid: Some(uid),
        limit: page_size,
        offset: 0,
    };

    // ACL visibility is decided per inode after the SQL query, so one DB page
    // can shrink below `page_size` after filtering and the client would read
    // the short page as end-of-list. Keep scanning further DB pages until the
    // response page is full or the rows run out, and report the consumed DB
    // offset so the next page continues from the right row.
    const MAX_SCAN_ROWS: i64 = 10_000;
    let mut next_offset = payload.offset.unwrap_or(0).max(0);
    let mut scanned: i64 = 0;
    let mut visible: Vec<PhotoAssetResponse> = Vec::new();
    let mut has_more = false;
    'scan: loop {
        let mut query = base_query.clone();
        query.offset = next_offset;
        let batch = match state.photo_store.list_assets(query) {
            Ok(batch) => batch,
            Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
        };
        let batch_len = batch.len() as i64;
        for (index, asset) in batch.into_iter().enumerate() {
            if !asset_visible(&state, &asset, uid) {
                continue;
            }
            visible.push(asset_response(asset));
            if visible.len() as i64 >= page_size {
                let consumed = index as i64 + 1;
                next_offset += consumed;
                has_more = consumed < batch_len || batch_len >= page_size;
                break 'scan;
            }
        }
        next_offset += batch_len;
        scanned += batch_len;
        if batch_len < page_size {
            break;
        }
        if scanned >= MAX_SCAN_ROWS {
            // Cap the per-request scan; the client resumes from next_offset.
            has_more = true;
            break;
        }
    }
    (
        StatusCode::OK,
        Json(PhotoSearchResponse {
            assets: visible,
            resolved_people,
            cluster_keys,
            next_offset,
            has_more,
        }),
    )
        .into_response()
}

pub(crate) fn semantic_filters_match(asset: &PhotoAsset, payload: &SemanticSearchPhotosRequest) -> bool {
    if let Some(camera) = payload
        .camera
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        let haystack = [
            asset.camera_make.as_deref(),
            asset.camera_model.as_deref(),
            asset.lens_model.as_deref(),
        ]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase();
        if !haystack.contains(&camera.to_lowercase()) {
            return false;
        }
    }
    if let Some(place) = payload
        .place
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        let haystack = [
            asset.place_label.as_deref(),
            Some(asset.virtual_path.as_str()),
        ]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase();
        if !haystack.contains(&place.to_lowercase()) {
            return false;
        }
    }
    if let Some(date_from) = payload
        .date_from
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        match asset.captured_at.as_deref() {
            Some(captured) if captured >= date_from => {}
            _ => return false,
        }
    }
    if let Some(date_to) = payload
        .date_to
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        match asset.captured_at.as_deref() {
            // captured_at is a full timestamp; compare on the date prefix so
            // photos taken during the last day stay included.
            Some(captured) if captured.get(..10).unwrap_or(captured) <= date_to => {}
            _ => return false,
        }
    }
    if let Some(bounds) = payload.gps_bounds.map(PhotoGpsBounds::from) {
        let (Some(lat), Some(lon)) = (asset.gps_lat, asset.gps_lon) else {
            return false;
        };
        if lat < bounds.min_lat || lat > bounds.max_lat {
            return false;
        }
        let lon_ok = if bounds.min_lon <= bounds.max_lon {
            lon >= bounds.min_lon && lon <= bounds.max_lon
        } else {
            lon >= bounds.min_lon || lon <= bounds.max_lon
        };
        if !lon_ok {
            return false;
        }
    }
    true
}

pub(crate) fn requested_ids_match(requested: &[i64], available: &HashSet<i64>, require_all: bool) -> bool {
    if requested.is_empty() {
        return true;
    }
    if require_all {
        requested.iter().all(|id| available.contains(id))
    } else {
        requested.iter().any(|id| available.contains(id))
    }
}

pub(crate) fn semantic_people_filters_match(
    state: &crate::api::ApiState,
    asset_id: i64,
    payload: &SemanticSearchPhotosRequest,
) -> Result<bool, String> {
    if payload.person_ids.is_empty() && payload.cluster_ids.is_empty() {
        return Ok(true);
    }

    let faces = state
        .photo_store
        .list_asset_faces(asset_id)
        .map_err(|error| error.to_string())?;
    let visible_faces = faces
        .iter()
        .filter(|face| face.manual_status != "not_a_face" && face.manual_status != "ignored");
    let mut person_ids = HashSet::new();
    let mut cluster_ids = HashSet::new();
    for face in visible_faces {
        if let Some(person_id) = face.person_id {
            person_ids.insert(person_id);
        }
        if let Some(cluster_id) = face.effective_cluster_id.or(face.cluster_id) {
            cluster_ids.insert(cluster_id);
        }
    }

    Ok(requested_ids_match(
        &payload.person_ids,
        &person_ids,
        is_match_all(payload.person_match.as_deref()),
    ) && requested_ids_match(&payload.cluster_ids, &cluster_ids, false))
}

pub async fn semantic_search_assets(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<SemanticSearchPhotosRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    let query = payload.query.trim().to_string();
    if query.is_empty() {
        return (StatusCode::BAD_REQUEST, "query is required").into_response();
    }
    let limit = payload.limit.unwrap_or(30).clamp(1, 60);

    // Over-fetch: RAG hits include non-photo files that map to no asset.
    let uuids =
        match crate::ai_chat::rag_search_photo_uuids(&state, uid, &query, limit.saturating_mul(3))
            .await
        {
            Ok(uuids) => uuids,
            Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e).into_response(),
        };

    let mut seen = HashSet::new();
    let mut assets = Vec::new();
    'outer: for uuid in uuids {
        let found = state
            .photo_store
            .list_assets_by_file_uuid(&uuid)
            .unwrap_or_default();
        for asset in found {
            if !seen.insert(asset.id) {
                continue;
            }
            if !asset_visible_in_photo_index(&state, &asset, uid) {
                continue;
            }
            if !semantic_filters_match(&asset, &payload) {
                continue;
            }
            match semantic_people_filters_match(&state, asset.id, &payload) {
                Ok(true) => {}
                Ok(false) => continue,
                Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e).into_response(),
            }
            assets.push(asset_response(asset));
            if assets.len() >= limit {
                break 'outer;
            }
        }
    }

    (StatusCode::OK, Json(PhotoAssetListResponse { assets })).into_response()
}

pub async fn list_directories(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<crate::api::ApiState>>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    // One row per distinct directory instead of per asset, and the visibility
    // check runs as a SQL predicate rather than a `get_inode` per asset
    // (remaining.md W-3). The ancestor chain depends only on the directory, so
    // expanding it per group and adding the group's count is the same sum.
    let grouped = match state
        .photo_store
        .group_catalog_directories(
            Some(uid),
            asset_visibility_filter(&state, uid),
            &CatalogScope::Everything,
        )
    {
        Ok(grouped) => grouped,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };

    let mut counts: BTreeMap<String, usize> = BTreeMap::new();
    for (directory, count) in grouped.rows {
        for dir in directory_ancestors(&directory) {
            *counts.entry(dir).or_insert(0) += count.max(0) as usize;
        }
    }
    // Assets whose inode belongs to another backend are counted the old way.
    for asset in &grouped.foreign {
        if !asset_visible(&state, asset, uid) {
            continue;
        }
        for dir in directory_ancestors(&asset.virtual_path) {
            *counts.entry(dir).or_insert(0) += 1;
        }
    }

    let nodes = counts
        .into_iter()
        .map(|(path, asset_count)| {
            let (parent_path, name, depth) = directory_node_parts(&path);
            PhotoDirectoryNode {
                path,
                parent_path,
                name,
                depth,
                asset_count,
            }
        })
        .collect::<Vec<_>>();
    (StatusCode::OK, Json(nodes)).into_response()
}

pub async fn get_summary(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<crate::api::ApiState>>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    // This handler returns one integer, so it counts in SQL. Loading the whole
    // catalog to `.filter(asset_visible).count()` it in Rust cost 36 columns
    // per asset plus one `get_inode()` (3 queries) each, on every mount of the
    // photo explorer (remaining.md W-3).
    let counted = match state
        .photo_store
        .count_assets_for_index_catalog(
            Some(uid),
            asset_visibility_filter(&state, uid),
            &CatalogScope::Everything,
        )
    {
        Ok(counted) => counted,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    // Assets whose inode belongs to another backend cannot be resolved in SQL;
    // normally there are none.
    let asset_count = counted.visible.max(0) as usize
        + counted
            .foreign
            .iter()
            .filter(|asset| asset_visible(&state, asset, uid))
            .count();
    (StatusCode::OK, Json(PhotoSummaryResponse { asset_count })).into_response()
}

/// 写真インデックスの全域スキャン。photo explorer が有効なら、
/// オブジェクトストレージ上の全メディアを (root 登録なしで) 対象にする。
/// uid 0 (システム) で走査し、ACL に関わらず全メディアを解析対象にする —
/// 表示時の可視性フィルタは従来どおりクエリ側で適用される。
/// 起動時に呼ばれ、サーバー停止中の追加/削除をイベント駆動の取りこぼしから回復する。
pub(crate) async fn run_photo_index_scan(state: Arc<crate::api::ApiState>) {
    if ensure_enabled(&state).is_err() {
        return;
    }
    let mut media_inodes = Vec::new();
    // VFS ルート (FUSE 慣習で ino 1) から再帰。オブジェクトストレージ以外の
    // バックエンド (FS パススルー/Google Drive) は collect_media_inodes が枝刈りする。
    collect_media_inodes(&state, 1, 0, true, 0, &mut media_inodes);
    let scanned = media_inodes.len();
    let existing_assets = state.photo_store.list_all_assets().unwrap_or_else(|e| {
        tracing::error!(error = %e, "photo index scan failed to list existing assets");
        Vec::new()
    });
    let mut seen_file_uuids = HashSet::new();
    let existing_by_ino: std::collections::HashMap<u64, &PhotoAsset> = existing_assets
        .iter()
        .map(|asset| (asset.ino, asset))
        .collect();

    let mut indexed = 0usize;
    let mut queued = 0usize;
    let mut skipped = 0usize;
    let mut unchanged = 0usize;
    for inode in media_inodes {
        // An asset whose file has not changed since it was indexed (or whose
        // index task is already queued) is left alone. Before this every
        // start re-upserted every asset with status "metadata" and queued a
        // fresh face/CLIP run for the whole library
        // (efficiency-fixes-2026-09-19.md 段 2).
        if let Some(existing) = existing_by_ino.get(&inode.id) {
            if photo_asset_is_current(&state, existing, &inode) {
                seen_file_uuids.insert(existing.file_uuid.clone());
                unchanged += 1;
                continue;
            }
        }
        match build_asset_upsert(&state, &inode).await {
            Some(asset) => {
                seen_file_uuids.insert(asset.file_uuid.clone());
                match state.photo_store.upsert_asset(asset) {
                    Ok(asset) => {
                        indexed += 1;
                        if queue_photo_index(&state, &asset).await {
                            queued += 1;
                        }
                        if let Ok(Some(updated)) = state.photo_store.get_asset(asset.id) {
                            emit_photo_asset_changed(&state, &updated, "index_scan");
                        }
                    }
                    Err(e) => {
                        skipped += 1;
                        tracing::error!(error = %e, "photo index scan failed to upsert an asset");
                    }
                }
            }
            None => skipped += 1,
        }
    }
    let mut deleted = 0usize;
    for asset in existing_assets {
        if seen_file_uuids.contains(&asset.file_uuid) {
            continue;
        }
        match state.photo_store.delete_asset(asset.id) {
            Ok(true) => {
                deleted += 1;
                emit_photo_asset_deleted(&state, &asset);
            }
            Ok(false) => {}
            Err(e) => tracing::error!(
                asset_id = asset.id,
                error = %e,
                "photo index scan failed to delete a stale asset"
            ),
        }
    }
    tracing::info!(
        indexed,
        queued,
        skipped,
        unchanged,
        deleted,
        "photo index scan complete"
    );
    emit_photo_event(
        &state,
        PhotoEvent::ScanCompleted {
            scanned,
            indexed,
            queued,
            skipped,
        },
    );
}

pub(crate) fn normalize_virtual_path(path: &str) -> String {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return "/".to_string();
    }
    if trimmed.starts_with('/') {
        trimmed.to_string()
    } else {
        format!("/{}", trimmed)
    }
}

pub(crate) fn directory_path(path: &str) -> String {
    let normalized = normalize_virtual_path(path);
    match normalized.rfind('/') {
        Some(0) | None => "/".to_string(),
        Some(index) => normalized[..index].to_string(),
    }
}

pub(crate) fn parent_dir_path(path: &str) -> Option<String> {
    if path == "/" {
        return None;
    }
    match path.rfind('/') {
        Some(0) | None => Some("/".to_string()),
        Some(index) => Some(path[..index].to_string()),
    }
}

pub(crate) fn resolve_people_from_query(state: &crate::api::ApiState, query: &str) -> Vec<PhotoPerson> {
    let query = query.trim();
    if query.is_empty() {
        return Vec::new();
    }
    let all_people = state.photo_store.list_people().unwrap_or_default();
    let normalized_query = query.to_lowercase();
    let mut resolved = Vec::new();
    for person in all_people {
        let name = person.display_name.to_lowercase();
        let alias_hit = person.aliases.iter().any(|alias| {
            !alias.trim().is_empty() && normalized_query.contains(&alias.to_lowercase())
        });
        if (!name.is_empty() && normalized_query.contains(&name)) || alias_hit {
            resolved.push(person);
        }
    }
    if resolved.is_empty() {
        state.photo_store.resolve_people(query).unwrap_or_default()
    } else {
        resolved
    }
}

pub(crate) fn is_match_all(value: Option<&str>) -> bool {
    matches!(
        value.map(str::trim).map(str::to_ascii_lowercase).as_deref(),
        Some("all" | "and")
    )
}

pub(crate) fn collect_media_inodes(
    state: &crate::api::ApiState,
    ino: u64,
    uid: u32,
    recursive: bool,
    depth: usize,
    out: &mut Vec<Arc<Inode>>,
) {
    let inode = match state.metadata.get_inode(ino) {
        Ok(Some(inode)) => inode,
        _ => return,
    };
    // Keep normal ACL visibility as a security boundary, but do not apply
    // Photo Explorer directory/extension filters here. Those filters only hide
    // items from lists; hidden media still needs background photo analysis.
    if !check_visible(state, &inode, uid) {
        return;
    }
    // 写真インデックスの対象はオブジェクトストレージのみ。
    // FS パススルー / Google Drive のマウント配下はここで枝刈りする。
    if state.metadata.get_storage_mode_ino(ino) != crate::common::inode::StorageMode::Object {
        return;
    }

    match inode.kind {
        FileKind::File => {
            if media_kind_for_name(&inode.name).is_some() {
                out.push(inode);
            }
        }
        FileKind::Directory => {
            if depth > 0 && !recursive {
                return;
            }
            for entry in state.metadata.readdir(inode.id).unwrap_or_default() {
                collect_media_inodes(state, entry.ino, uid, recursive, depth + 1, out);
            }
        }
        _ => {}
    }
}

/// Whether the boot scan can skip this asset: same blob, size and mtime as
/// when it was recorded, and either already analysed or still queued with a
/// live task. `error` is deliberately not terminal here so a transient
/// failure is retried on the next start, as before.
fn photo_asset_is_current(
    state: &crate::api::ApiState,
    existing: &PhotoAsset,
    inode: &Arc<Inode>,
) -> bool {
    let Some(file_uuid) = inode.file_uuid.as_deref() else {
        return false;
    };
    if existing.file_uuid != file_uuid || existing.size != inode.size {
        return false;
    }
    let mtime = inode
        .mtime
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .map(|d| d.as_secs() as i64);
    if existing.modified_at != mtime || existing.filename != inode.name {
        return false;
    }
    match existing.photo_index_status.as_str() {
        "ready" | "skipped" => true,
        "queued" | "metadata" => state
            .task_queue
            .is_active(&crate::workers::task_queue::photo_index_task_id(file_uuid))
            .unwrap_or(false),
        _ => false,
    }
}

pub(crate) async fn build_asset_upsert(
    state: &crate::api::ApiState,
    inode: &Arc<Inode>,
) -> Option<PhotoAssetUpsert> {
    let metadata = ensure_media_metadata(
        state.media_metadata_store.as_ref(),
        state.metadata.as_ref(),
        &state.storage,
        inode,
    )
    .await
    .ok()??;
    Some(PhotoAssetUpsert::from_media_metadata(&metadata))
}

pub(crate) async fn queue_photo_index(state: &Arc<crate::api::ApiState>, asset: &PhotoAsset) -> bool {
    if !state.ai_processing_enabled {
        return false;
    }
    let config = state.config_store.load().ok().flatten();
    let photo_explorer_enabled = config
        .as_ref()
        .and_then(|cfg| cfg.photo_explorer_enabled)
        .unwrap_or(true);
    if !photo_explorer_enabled {
        return false;
    }
    let face_enabled = config
        .as_ref()
        .and_then(|cfg| cfg.photo_face_detection_enabled)
        .unwrap_or(true);
    let similarity_enabled = config
        .as_ref()
        .and_then(|cfg| cfg.photo_similarity_detection_enabled)
        .unwrap_or(true);
    let video_enabled = config
        .as_ref()
        .and_then(|cfg| cfg.photo_video_analysis_enabled)
        .unwrap_or(true);
    let is_video = asset.media_type.eq_ignore_ascii_case("video");
    let is_image = asset.media_type.eq_ignore_ascii_case("image");
    let has_photo_work = if is_video {
        face_enabled && video_enabled
    } else if is_image {
        face_enabled || similarity_enabled
    } else {
        false
    };
    if !has_photo_work {
        return false;
    }

    // Folder and extension visibility rules only decide what the user sees in
    // Photo Explorer. Background photo analysis still runs for assets under a
    // photo root so face clusters, duplicate groups, and previews are ready if
    // the asset later becomes visible. RAG image/OCR indexing is handled by the
    // separate rag_index task and does not depend on Photo Explorer settings.
    let task_id = crate::workers::task_queue::photo_index_task_id(&asset.file_uuid);
    let task = crate::workers::task_queue::Task {
        id: task_id.clone(),
        task_type: "photo_index".to_string(),
        payload: serde_json::json!({
            "asset_id": asset.id,
            "uuid": asset.file_uuid,
            "ino": asset.ino,
            "filename": asset.filename,
            "path": asset.virtual_path,
            "media_type": asset.media_type,
            "extension": asset.extension,
            "size": asset.size,
            "modified_at": asset.modified_at,
            "captured_at": asset.captured_at,
        }),
    };
    match state.task_queue.enqueue(&task).await {
        Ok(()) => {
            if let Err(e) = state
                .photo_store
                .mark_asset_index_queued(asset.id, &task_id)
            {
                tracing::error!(asset_id = asset.id, error = %e, "failed to mark a photo asset queued");
            }
            true
        }
        Err(e) => {
            tracing::error!(error = %e, "failed to enqueue a photo index task");
            false
        }
    }
}

pub(crate) fn queue_photo_similarity_refresh(state: &Arc<crate::api::ApiState>, asset_id: i64) {
    if let Err(e) = state
        .photo_similarity_tx
        .try_send(PhotoSimilarityJob { asset_id })
    {
        tracing::error!(asset_id, error = %e, "failed to enqueue a photo similarity refresh");
    }
}
