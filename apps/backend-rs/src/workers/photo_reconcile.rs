//! Whether a photo asset still answers for its file, and the one way an asset
//! is queued for the photo index.
//!
//! The startup scan and the catch-up pass of the photo event worker both ask
//! "is this asset current?". They used to ask it two ways: only the startup
//! scan looked at the analysis (the model of the vector, a task still
//! queued), so an asset the catch-up pass met after a model change was left
//! as it was. And neither knew whether faces had been looked for, so turning
//! face detection on never reached the photos indexed while it was off.

use crate::common::config::Config;
use crate::common::inode::Inode;
use crate::stores::config_store::ConfigStore;
use crate::stores::photo_store::{PhotoAsset, PhotoStore};
use crate::workers::photo_index_worker::{
    photo_index_work_for_media_type, PhotoIndexSwitches, PhotoIndexWork,
};
use crate::stores::task_kind::{PhotoIndexPayload, TaskKind};
use crate::stores::task_kind::Task;
use crate::services::task_queue::TaskQueue;

/// What the photo index would do with an asset of `media_type` under
/// `config`: nothing while AI processing or the photo explorer is off.
pub(crate) fn wanted_work(config: Option<&Config>, media_type: &str) -> PhotoIndexWork {
    let nothing = PhotoIndexWork {
        face: false,
        clip: false,
    };
    if !crate::common::app_config::ai_processing_enabled(config) {
        return nothing;
    }
    if !config.and_then(|config| config.photo_explorer_enabled).unwrap_or(true) {
        return nothing;
    }
    photo_index_work_for_media_type(media_type, PhotoIndexSwitches::from_config(config))
}

/// The switches the photo index answers to, as one value: when it changes,
/// assets indexed before may lack what is asked of them now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct PhotoIndexSettings {
    ai_processing: bool,
    photo_explorer: bool,
    face: bool,
    similarity: bool,
    semantic_search: bool,
    video: bool,
}

impl PhotoIndexSettings {
    pub(crate) fn of(config: Option<&Config>) -> Self {
        let switches = PhotoIndexSwitches::from_config(config);
        Self {
            ai_processing: crate::common::app_config::ai_processing_enabled(config),
            photo_explorer: config.and_then(|config| config.photo_explorer_enabled).unwrap_or(true),
            face: switches.face,
            similarity: switches.similarity,
            semantic_search: switches.semantic_search,
            video: switches.video,
        }
    }
}

/// Whether `asset` was made from the content `inode` holds now (same blob,
/// size, modification time and name) and holds what the photo index would
/// produce for it today.
pub(crate) fn asset_is_current(
    config: Option<&Config>,
    photo_store: &PhotoStore,
    task_queue: &TaskQueue,
    asset: &PhotoAsset,
    inode: &Inode,
) -> bool {
    describes_content(asset, inode) && analysis_is_current(config, photo_store, task_queue, asset)
}

/// Whether the asset's media metadata was read from the file's content as
/// it is now, and still carries its date and name.
fn describes_content(asset: &PhotoAsset, inode: &Inode) -> bool {
    let mtime = inode
        .mtime
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .map(|d| d.as_secs() as i64);
    asset.source_version == inode.content_version as i64
        && asset.modified_at == mtime
        && asset.filename == inode.name
}

fn analysis_is_current(
    config: Option<&Config>,
    photo_store: &PhotoStore,
    task_queue: &TaskQueue,
    asset: &PhotoAsset,
) -> bool {
    let work = wanted_work(config, &asset.media_type);
    // Nothing would run: queueing it again would only mark it queued.
    if !work.any() {
        return true;
    }
    match asset.photo_index_status.as_str() {
        "ready" => outputs_are_current(photo_store, asset.id, work),
        "skipped" => true,
        "queued" | "metadata" => task_queue
            .is_active(&TaskKind::PhotoIndex.file_task_id(&asset.file_uuid))
            .unwrap_or(false),
        _ => false,
    }
}

/// Whether a ready asset has each output `work` asks for. A vector of another
/// model is not comparable to the ones the search asks about, and the
/// publisher skips it, so the asset would quietly leave vector search. An
/// asset indexed while face detection was off was never looked at for faces.
fn outputs_are_current(photo_store: &PhotoStore, asset_id: i64, work: PhotoIndexWork) -> bool {
    let record = match photo_store.analysis_on_record(asset_id) {
        Ok(Some(record)) => record,
        Ok(None) => return false,
        // A read failure is not evidence of staleness; re-queueing the whole
        // library because SQLite hiccuped would be the worse answer.
        Err(_) => return true,
    };
    let vector_current = !work.clip
        || record.image_embedding_model.as_deref()
            == Some(crate::common::photo_embedding::model_id().as_str());
    let faces_current = !work.face || record.faces_analyzed;
    vector_current && faces_current
}

/// Queue `asset` for the photo index, when there is anything to do for it.
/// Returns whether it was queued.
///
/// Per-user folder and extension rules decide only what the user sees; the
/// analysis runs for hidden assets too, so faces, groups and previews are
/// ready if the asset becomes visible later.
pub(crate) async fn queue_photo_index(
    config_store: &ConfigStore,
    photo_store: &PhotoStore,
    task_queue: &TaskQueue,
    asset: &PhotoAsset,
) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
    // As saved now, not at startup (PA-71).
    let config = config_store.load().ok().flatten();
    if !wanted_work(config.as_ref(), &asset.media_type).any() {
        return Ok(false);
    }
    let task = Task::new(
        TaskKind::PhotoIndex,
        TaskKind::PhotoIndex.file_task_id(&asset.file_uuid),
        &PhotoIndexPayload {
            asset_id: asset.id,
            uuid: asset.file_uuid.clone(),
            ino: asset.ino,
            filename: asset.filename.clone(),
            media_type: asset.media_type.clone(),
            extension: asset.extension.clone(),
            size: asset.size,
            modified_at: asset.modified_at,
        },
    );
    task_queue.enqueue(&task).await?;
    photo_store.mark_asset_index_queued(asset.id)?;
    Ok(true)
}
