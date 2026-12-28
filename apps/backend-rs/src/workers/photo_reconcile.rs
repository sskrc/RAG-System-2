//! Whether a photo asset still answers for its file, and the one way an asset
//! is queued for the photo index.
//!
//! One pass asks "is this asset current?": the tree walk of the photo event
//! worker's catch-up, which the start of the backend requests too
//! (architecture-review-photo-reconcile-2026-10-18.md). A startup scan of its
//! own walked the tree again, decided its own deletions and announced less
//! of them. The answer is [`freshness`], a function of values: what the walk
//! read ([`AnalysisFactsOfAll`]) is passed in.

use crate::common::settings::Settings;
use crate::common::inode::Inode;
use crate::stores::settings_store::SettingsStore;
use crate::stores::photo_store::{AnalysisOnRecord, PhotoAsset, PhotoStore};
use crate::workers::photo_index_worker::{
    photo_index_work_for_media_type, PhotoIndexSwitches, PhotoIndexWork,
};
use crate::stores::task_kind::{PhotoIndexPayload, TaskKind};
use crate::stores::task_kind::Task;
use crate::services::task_queue::TaskQueue;
use std::collections::{HashMap, HashSet};

/// What the photo index would do with an asset of `media_type` under
/// `settings` (the ones in effect, `SettingsStore::in_effect`): nothing while
/// AI processing or the photo explorer is off.
pub(crate) fn wanted_work(settings: &Settings, media_type: &str) -> PhotoIndexWork {
    if !settings.ai_processing_enabled || !settings.photo_explorer_enabled {
        return PhotoIndexWork { face: false, clip: false };
    }
    photo_index_work_for_media_type(media_type, PhotoIndexSwitches::from_settings(settings))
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
    /// Of `settings` in effect (`SettingsStore::in_effect`, or `Settings::in_effect`).
    pub(crate) fn of(settings: &Settings) -> Self {
        let switches = PhotoIndexSwitches::from_settings(settings);
        Self {
            ai_processing: settings.ai_processing_enabled,
            photo_explorer: settings.photo_explorer_enabled,
            face: switches.face,
            similarity: switches.similarity,
            semantic_search: switches.semantic_search,
            video: switches.video,
        }
    }
}

/// What the photo index has on record for an asset beside its row, read by
/// the caller so that [`freshness`] is a function of values.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct AnalysisFacts {
    pub(crate) record: Recorded,
    /// Its index task is queued or running.
    pub(crate) task_active: bool,
    /// The model the router's picture embedding makes vectors with now; none
    /// until it has said, and then a vector is not judged by it.
    pub(crate) clip_model: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Recorded {
    Known(AnalysisOnRecord),
    Missing,
    /// A read failure is not evidence of staleness: re-queueing the whole
    /// library because SQLite hiccuped would be the worse answer.
    Unreadable,
}

/// The [`AnalysisFacts`] of every photo, read at once for a walk: asked for
/// each photo they were two statements a photo
/// (project-review-fixes-2026-12-26.md).
pub(crate) struct AnalysisFactsOfAll {
    /// `None`: they could not be read.
    records: Option<HashMap<i64, AnalysisOnRecord>>,
    active_tasks: HashSet<String>,
    clip_model: Option<String>,
}

impl AnalysisFactsOfAll {
    pub(crate) fn read(photo_store: &PhotoStore, task_queue: &TaskQueue, clip_model: Option<String>) -> Self {
        Self {
            records: photo_store.analyses_on_record().ok(),
            active_tasks: task_queue.active_ids(TaskKind::PhotoIndex).unwrap_or_default(),
            clip_model,
        }
    }

    pub(crate) fn of(&self, asset: &PhotoAsset) -> AnalysisFacts {
        AnalysisFacts {
            record: match self.records.as_ref().map(|records| records.get(&asset.id)) {
                Some(Some(record)) => Recorded::Known(record.clone()),
                Some(None) => Recorded::Missing,
                None => Recorded::Unreadable,
            },
            task_active: self.active_tasks.contains(&TaskKind::PhotoIndex.file_task_id(&asset.file_uuid)),
            clip_model: self.clip_model.clone(),
        }
    }
}

/// Whether `asset` was made from the content `inode` holds now (the same
/// content version and name) and holds what the photo index would
/// produce for it today under `settings`.
pub(crate) fn freshness(settings: &Settings, asset: &PhotoAsset, inode: &Inode, facts: &AnalysisFacts) -> bool {
    describes_content(asset, inode) && analysis_is_current(settings, asset, inode, facts)
}

/// Whether the asset's media metadata was read from the file's content as
/// it is now, and still carries its name.
fn describes_content(asset: &PhotoAsset, inode: &Inode) -> bool {
    asset.source_version == inode.content_version as i64
        && asset.filename == inode.name
}

fn analysis_is_current(settings: &Settings, asset: &PhotoAsset, inode: &Inode, facts: &AnalysisFacts) -> bool {
    let work = wanted_work(settings, &asset.media_type);
    // Nothing would run: queueing it again would only mark it queued.
    if !work.any() {
        return true;
    }
    match asset.photo_index_status.as_str() {
        "ready" => is_of_content(&facts.record, inode) && outputs_are_current(&facts.record, work, facts.clip_model.as_deref()),
        "skipped" => is_of_content(&facts.record, inode),
        "queued" | "metadata" => facts.task_active,
        _ => false,
    }
}

/// Whether the analysis on record is of the content `inode` holds now
/// (metadata-architecture-fixes-2026-12-28.md M4).
fn is_of_content(record: &Recorded, inode: &Inode) -> bool {
    match record {
        Recorded::Known(record) => record.analyzed_version == Some(inode.content_version as i64),
        Recorded::Missing => false,
        Recorded::Unreadable => true,
    }
}

/// Whether a ready asset has each output `work` asks for. A vector of another
/// model is not comparable to the ones the search asks about, and the
/// publisher skips it, so the asset would quietly leave vector search. An
/// asset indexed while face detection was off was never looked at for faces.
fn outputs_are_current(record: &Recorded, work: PhotoIndexWork, clip_model: Option<&str>) -> bool {
    let record = match record {
        Recorded::Known(record) => record,
        Recorded::Missing => return false,
        Recorded::Unreadable => return true,
    };
    // Until the router has said which model its picture embedding is, a vector
    // is not called stale (the way an unreadable record is not).
    let vector_current = !work.clip || clip_model.is_none_or(|model| record.image_embedding_model.as_deref() == Some(model));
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
    settings_store: &SettingsStore,
    photo_store: &PhotoStore,
    task_queue: &TaskQueue,
    asset: &PhotoAsset,
) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
    // As saved now, not at startup (PA-71).
    if !wanted_work(&settings_store.in_effect(), &asset.media_type).any() {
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
            source_version: asset.source_version,
        },
    );
    task_queue.enqueue(&task).await?;
    photo_store.mark_asset_index_queued(asset.id)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// architecture-review-photo-reconcile-2026-10-18.md: whether an asset is
    /// current is decided by the values passed in: the content, the
    /// analysis on record and whether its task is waiting.
    #[test]
    fn freshness_is_decided_by_the_facts_passed_in() {
        let state = crate::api::test_support::test_state();
        crate::api::test_support::seed_photo_asset(&state, 40, "a.jpg", "image", None);
        let mut asset = state.photo_store.get_asset(40).unwrap().unwrap();
        let inode = state.metadata.get_inode(40).unwrap().unwrap();
        // The row as read from the content the inode holds now.
        asset.source_version = inode.content_version as i64;
        let mut settings = (*state.settings.current()).clone();
        settings.ai_processing_enabled = true;
        settings.photo_explorer_enabled = true;
        settings.photo_face_detection_enabled = true;
        settings.photo_semantic_search_enabled = true;
        let model = crate::common::photo_embedding::TEST_MODEL.to_string();
        let known = |model: &str, faces: bool| AnalysisFacts {
            clip_model: Some(crate::common::photo_embedding::TEST_MODEL.to_string()),
            record: Recorded::Known(AnalysisOnRecord { image_embedding_model: Some(model.to_string()), faces_analyzed: faces, analyzed_version: Some(inode.content_version as i64) }),
            task_active: false,
        };

        asset.photo_index_status = "ready".to_string();
        assert!(freshness(&settings, &asset, &inode, &known(&model, true)));
        assert!(!freshness(&settings, &asset, &inode, &known("another-model", true)), "a vector of another model");
        assert!(!freshness(&settings, &asset, &inode, &known(&model, false)), "faces never looked for");
        let unreadable = AnalysisFacts { record: Recorded::Unreadable, task_active: false, clip_model: None };
        assert!(freshness(&settings, &asset, &inode, &unreadable), "a failed read is not staleness");

        let mut of_older = known(&model, true);
        of_older.record = Recorded::Known(AnalysisOnRecord { image_embedding_model: Some(model.clone()), faces_analyzed: true, analyzed_version: Some(-1) });
        assert!(!freshness(&settings, &asset, &inode, &of_older), "the analysis is of an earlier content");
        asset.photo_index_status = "skipped".to_string();
        assert!(!freshness(&settings, &asset, &inode, &of_older));
        assert!(freshness(&settings, &asset, &inode, &known(&model, true)));

        asset.photo_index_status = "queued".to_string();
        assert!(!freshness(&settings, &asset, &inode, &known(&model, true)));
        assert!(freshness(&settings, &asset, &inode, &AnalysisFacts { task_active: true, ..known(&model, true) }));

        asset.photo_index_status = "ready".to_string();
        let mut renamed = (*inode).clone();
        renamed.name = "b.jpg".to_string();
        assert!(!freshness(&settings, &asset, &renamed, &known(&model, true)), "the content row names another file");
        settings.ai_processing_enabled = false;
        assert!(freshness(&settings, &asset, &inode, &known("another-model", false)), "nothing would run");
        // Until the router has said which model its picture embedding is, a vector is not called stale.
        let unsaid = |facts: AnalysisFacts| AnalysisFacts { clip_model: None, ..facts };
        asset.photo_index_status = "ready".to_string();
        assert!(freshness(&settings, &asset, &inode, &unsaid(known("another-model", true))), "no model to judge it by");
    }
}
