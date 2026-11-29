//! Every task the backend runs besides the mount, in one table: the API, the
//! workers that follow the event bus and the queues, the periodic sweeps
//! and the start-up scans. Adding one is a row here.

use super::build::Built;
use super::supervisor::{Kind, WorkerSpec};
use crate::workers;

pub(super) fn specs(built: &Built) -> Vec<WorkerSpec> {
    let app = built.app.clone();
    let api = built.api.clone();
    let port = built.port;
    let photo_search_index = built.queues.photo_search_index.clone();
    let similarity_tx = built.queues.similarity_tx.clone();
    let similarity = built.queues.similarity.clone();
    macro_rules! with {
        ($handle:expr, |$name:ident| $body:expr) => {{
            let handle = $handle.clone();
            move || {
                let $name = handle.clone();
                $body
            }
        }};
    }
    vec![
        // The API: the process does not go on without it.
        WorkerSpec::new("api", Kind::Critical, {
            let api = api.clone();
            move || {
                let api = api.clone();
                async move {
                    if let Err(error) = crate::api::serve(api, port).await {
                        tracing::error!(%error, "the API server failed");
                    }
                }
            }
        }),
        // The followers of the event bus.
        WorkerSpec::new("media-metadata", Kind::Restartable, with!(app, |app| {
            workers::media_metadata_event_worker::start_media_metadata_event_worker(app)
        })),
        WorkerSpec::new("photo-events", Kind::Restartable, with!(app, |app| {
            workers::photo_event_worker::start_photo_event_worker(app)
        })),
        WorkerSpec::new("photo-preview", Kind::Restartable, with!(app, |app| {
            workers::photo_preview_worker::start_photo_preview_worker(app)
        })),
        WorkerSpec::new("thumbnails", Kind::Restartable, with!(app, |app| {
            workers::thumbnail_worker::start_thumbnail_worker(app)
        })),
        WorkerSpec::new("storyboards", Kind::Restartable, with!(app, |app| {
            workers::storyboard_worker::start_storyboard_worker(app)
        })),
        WorkerSpec::new("rag-events", Kind::Restartable, with!(app, |app| {
            workers::rag_event_worker::start_rag_event_worker(app)
        })),
        // FUSE / SMB writes reach one pool of a mirror group; this copies
        // them to the rest.
        WorkerSpec::new("mirror-sync", Kind::Restartable, with!(app, |app| {
            workers::rebuild_worker::start_mirror_sync_worker(app)
        })),
        WorkerSpec::new("editor-collab", Kind::Restartable, with!(api, |api| {
            crate::api::editor_collab::follow_file_events(api)
        })),
        // The queues.
        WorkerSpec::new("photo-index", Kind::Restartable, {
            let (app, similarity_tx) = (app.clone(), similarity_tx.clone());
            move || workers::photo_index_worker::start_photo_index_worker(app.clone(), similarity_tx.clone())
        }),
        WorkerSpec::new("photo-similarity", Kind::Restartable, {
            let (app, similarity) = (app.clone(), similarity.clone());
            move || workers::photo_similarity_worker::start_photo_similarity_worker(app.clone(), similarity.clone())
        }),
        WorkerSpec::new("photo-search-index", Kind::Restartable, {
            let (app, queue) = (app.clone(), photo_search_index.clone());
            move || workers::photo_search_index_worker::start_photo_search_index_worker(app.clone(), queue.clone())
        }),
        // The catch-up passes: the event bus is lossy. One walk of the tree
        // for the followers that find lost work by looking at the files.
        WorkerSpec::new("tree-recovery", Kind::Restartable, with!(app, |app| {
            workers::fs_subscriber::start_tree_recovery_worker(app)
        })),
        WorkerSpec::new("thumbnail-reconcile", Kind::Restartable, with!(app, |app| {
            workers::thumbnail_worker::start_thumbnail_reconcile_worker(app)
        })),
        WorkerSpec::new("rag-reconcile", Kind::Restartable, with!(app, |app| {
            workers::rag_reconcile_worker::start_rag_reconcile_worker(app)
        })),
        // What the host changed in the folders the settings mount.
        WorkerSpec::new("mount-reconcile", Kind::Restartable, with!(app, |app| {
            workers::mount_reconcile_worker::start_mount_reconcile_worker(app)
        })),
        WorkerSpec::new("mirror-sweep", Kind::Restartable, with!(app, |app| {
            workers::rebuild_worker::start_mirror_sweep_worker(app)
        })),
        // Whether each service answers, every 15 s (the requests read it).
        WorkerSpec::new("liveness", Kind::Restartable, with!(app, |app| {
            crate::services::liveness::run(app)
        })),
        // The chat's browsers: what the last run left, and the ones idle a while, stopped.
        WorkerSpec::new("chat-browsers", Kind::Restartable, with!(app, |app| {
            crate::services::browser::run_sweeper(app)
        })),
        // The periodic sweeps.
        WorkerSpec::new("user-jobs-cleanup", Kind::Restartable, with!(app, |app| {
            app.user_jobs.clone().run_cleanup()
        })),
        // Abandoned chunked-upload sessions would otherwise accumulate forever.
        WorkerSpec::new("upload-cleanup", Kind::Restartable, with!(app, |app| {
            crate::api::upload::run_upload_temp_cleanup(app.share_uploads.clone())
        })),
        WorkerSpec::new("chat-upload-sweep", Kind::Restartable, with!(api, |api| {
            crate::ai_chat::run_staged_upload_sweeper(api.chat_context())
        })),
        // The chat's schedules, run at their times (chat-design-memory-schedule-2026-11-23.md S1).
        WorkerSpec::new("chat-schedules", Kind::Restartable, with!(api, |api| {
            crate::ai_chat::run_schedules(api.chat_context())
        })),
        // What a deleted conversation left behind in the attachment pools.
        WorkerSpec::new("chat-orphan-attachments", Kind::Restartable, with!(api, |api| {
            crate::api::ai_chat::run_orphan_attachment_sweeper(api)
        })),
        // The turns the last process left running on the chat server are stopped
        // (the rows they were writing were marked at the start).
        // The turns are listed now, before the API serves: the ones it starts
        // are not the ones to stop.
        WorkerSpec::new("chat-interrupted-turns", Kind::Once, {
            let (chat, left) = (api.chat_context(), crate::ai_chat::turns_left_running(&api.chat_context()));
            move || crate::ai_chat::stop_interrupted_turns(chat.clone(), left.clone())
        }),
        // Users the directory no longer has are logged out (SC-33).
        WorkerSpec::new("departed-sessions", Kind::Restartable, with!(api, |api| {
            crate::api::auth::sweep_departed_sessions(api)
        })),
        // Place names resolved in the background, into the lexical index too.
        WorkerSpec::new("place-geocode", Kind::Restartable, with!(api, |api| {
            crate::api::photos::run_place_geocode_backfill(api)
        })),
        // The start-up passes. (The photos' is the catch-up walk the photo
        // event worker asks for when it starts.)
        // What ffmpeg writes, for a conversion's advanced mode: asked here,
        // never in a request (ffmpeg-advanced-conversion-mode-2026-10-23.md).
        WorkerSpec::new("ffmpeg-capabilities", Kind::Once, || async {
            let _ = tokio::task::spawn_blocking(crate::common::ffmpeg_capabilities::warm).await;
        }),
    ]
}
