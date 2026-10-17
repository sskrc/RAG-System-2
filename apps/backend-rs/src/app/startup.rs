//! What a stopped run left, cleared at the start in one place: inodes no
//! name reaches, chat turns that were streaming, the work directories and
//! half-written derivatives of jobs that died with the process, the
//! converters' workspaces and the code sandbox's containers. The workers do
//! not clear anything of their own when they start.

use crate::services::context::AppContext;

/// Before anything is served (the mount, the API): what decides what a
/// reader sees.
pub fn before_serving(app: &AppContext) {
    // Inodes no name reaches (a file that was open when its last name went,
    // then a crash) take space forever otherwise (PA-69, PA-78).
    match app.files.sources().native().remove_nameless_inodes() {
        Ok(0) => {}
        Ok(removed) => tracing::info!(removed, "removed inodes that no directory entry names"),
        Err(e) => tracing::warn!(error = %e, "failed to remove nameless inodes"),
    }
    // A turn that was streaming when the process died is never going to
    // finish; mark those rows so the UI shows them as interrupted.
    match app.ai_chat_store.sweep_orphan_streaming() {
        Ok(0) => {}
        Ok(swept) => tracing::info!(swept, "AI chat: marked interrupted turns as stopped"),
        Err(error) => tracing::warn!(%error, "AI chat: sweeping interrupted turns failed"),
    }
    // Conversations written before the search index existed, or while a
    // write to it failed, become findable here.
    match app.ai_chat_store.backfill_search_index() {
        Ok(0) => {}
        Ok(indexed) => tracing::info!(indexed, "AI chat: indexed messages for search"),
        Err(error) => tracing::warn!(%error, "AI chat: indexing messages for search failed"),
    }
    check_visibility_in_background(app.metadata.clone());
    // An http deployment's session cookie cannot be kept safe; say so (SR-10).
    crate::api::auth::warn_if_cookies_are_not_secure(app.config_store.app_config().auth_enabled);
}

/// On the runtime, before the workers start: the scratch of the jobs that
/// died with the process.
pub async fn on_runtime(app: &AppContext) {
    // Outputs and frames of the previous run's jobs: they lived in memory
    // and are gone, so nobody will take these any more.
    for kind in [
        crate::services::conversion_jobs::CONVERSION_WORK_KIND,
        crate::services::upscale_jobs::UPSCALE_WORK_KIND,
        crate::workers::photo_index_worker::PHOTO_INDEX_WORK_KIND,
        crate::ai_chat::CHAT_WORK_KIND,
    ] {
        crate::common::scratch::clear_work_dir(kind);
    }
    // A restart takes every running ffmpeg with it, leaving its half-written
    // temp file behind. Nothing would ever rename or remove those
    // (media-job-queue-2026-09-16.md).
    crate::services::photo_derivatives::sweep_stale_derivative_temp_files(&app.storage).await;
    // The converters' workspaces a restart left (security-review-2026-10-06.md
    // SR-44). Their removal runs processes, so off the runtime's threads; the
    // converters' cgroup is split off first, so those run in it too
    // (security-review-2026-10-07.md SC-17).
    let _ = tokio::task::spawn_blocking(|| {
        crate::common::converter::prepare_cgroup();
        crate::common::converter::sweep_workspaces();
    })
    .await;
    // run_code's containers and workspaces a restart left
    // (security-review-2026-10-07.md SC-49).
    crate::common::code_sandbox::sweep_containers(&std::env::temp_dir(), true).await;
    // The media-job gate here rather than on first use, so its slot count and
    // priority order are in the startup log.
    let _ = crate::common::media_jobs::gate();
}

/// The folders' visibility sets are kept right by each change to the tree;
/// this checks that they are, off the start's path, and rebuilds them when
/// they are not (a database written before, or around the store) (AR-16).
fn check_visibility_in_background(metadata: std::sync::Arc<crate::storage::tree::TreeStore>) {
    let spawned = std::thread::Builder::new().name("visibility-check".into()).spawn(move || {
        match metadata.verify_visibility() {
            Ok(wrong) if wrong.is_empty() => {}
            Ok(wrong) => {
                tracing::warn!(folders = wrong.len(), "the visibility sets were out of step with the tree; rebuilding them");
                match metadata.rebuild_visibility() {
                    Ok(rewritten) => tracing::info!(rewritten, "visibility sets rebuilt"),
                    Err(error) => tracing::error!(%error, "could not rebuild the visibility sets"),
                }
            }
            Err(error) => tracing::error!(%error, "could not check the visibility sets"),
        }
    });
    if let Err(error) = spawned {
        tracing::error!(%error, "could not start the visibility check");
    }
}
