//! What changes in a share, for its visitor's page (`GET …/events`): a word to
//! read again, and nothing of what changed (live-sync B4,
//! share-live-2026-12-28.md). The page read its folder once and never heard of
//! a file added or taken out after that. A conversation has its own stream
//! (`chat_shares::public_chat_events`), and so has the gallery
//! (`photo::shared_gallery_events`).

use super::*;
use tokio::sync::broadcast::{self, error::RecvError, error::TryRecvError};

/// How long what changes is gathered before the visitor is told: a copy of a
/// thousand files is a read of the folder a second, not a thousand.
const GATHER: std::time::Duration = std::time::Duration::from_secs(1);

/// Whether `event` changes what the visitor of a share of `root` sees: it is
/// one the share's creator hears of (the visitor sees what they see), in the
/// shared folder or below it, or of the shared file.
pub(super) fn tree_event_in_share(state: &ApiState, root: u64, creator: u32, event: &FsEvent) -> bool {
    let Some(event) = crate::api::system::fs_event_for_viewer(state, creator, event, &mut HashMap::new()) else {
        return false;
    };
    let within = |ino: u64| state.files.is_within(ino, root).unwrap_or(false);
    match event {
        FsEvent::FileCreated { parent_ino, .. }
        | FsEvent::FileDeleted { parent_ino, .. }
        | FsEvent::DirectoryCreated { parent_ino, .. }
        | FsEvent::DirectoryDeleted { parent_ino, .. } => within(parent_ino),
        FsEvent::Renamed { ino, old_parent_ino, new_parent_ino, .. } => ino == root || within(old_parent_ino) || within(new_parent_ino),
        FsEvent::FileModified { ino, .. } | FsEvent::AclUpdated { ino, .. } | FsEvent::AttributesChanged { ino, .. } => within(ino),
        FsEvent::SummaryUpdate { .. } | FsEvent::PhotoUpdate { .. } => false,
    }
}

/// Waits for something on `bus` that `concerns` the share, gathering what comes
/// with it, or for events that were lost. `false` once the bus is closed.
/// `concerns` reads the database, on a blocking thread.
async fn changed<T, F>(bus: &mut broadcast::Receiver<T>, concerns: F) -> bool
where
    T: Clone + Send + 'static,
    F: Fn(&T) -> bool + Clone + Send + 'static,
{
    loop {
        let mut batch = Vec::new();
        let mut lost = false;
        match bus.recv().await {
            Ok(event) => batch.push(event),
            Err(RecvError::Lagged(_)) => lost = true,
            Err(RecvError::Closed) => return false,
        }
        tokio::time::sleep(GATHER).await;
        loop {
            match bus.try_recv() {
                Ok(event) => batch.push(event),
                Err(TryRecvError::Lagged(_)) => lost = true,
                Err(TryRecvError::Empty | TryRecvError::Closed) => break,
            }
        }
        let concerns = concerns.clone();
        if lost || tokio::task::spawn_blocking(move || batch.iter().any(concerns)).await.unwrap_or(true) {
            return true;
        }
    }
}

/// `GET /api/v1/public/shares/:token/events`: `{"type":"resync"}` when what the
/// share shows changed. It ends when the share stops letting the visitor in,
/// and is counted by the share and the address, as the gallery's stream is.
pub(super) async fn public_share_events(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    headers: axum::http::HeaderMap,
) -> Result<axum::response::Response, AppError> {
    let (share, root) = load_public_share(&state, &token, Some(&headers))?;
    let slot = state.share_streams.take(&token, &headers)?;
    let creator = share.created_by;
    let told = |()| Ok::<Event, Infallible>(crate::api::util::resync_event());
    let stream: std::pin::Pin<Box<dyn futures::Stream<Item = Result<Event, Infallible>> + Send>> = match root {
        ShareNode::Inode(inode) => {
            let judge = state.clone();
            let concerns = move |event: &FsEvent| tree_event_in_share(&judge, inode.id, creator, event);
            Box::pin(futures::StreamExt::map(
                futures::stream::unfold((state.event_tx.subscribe(), concerns), |(mut bus, concerns)| async move {
                    changed(&mut bus, concerns.clone()).await.then_some(((), (bus, concerns)))
                }),
                told,
            ))
        }
        ShareNode::Album(album) => {
            let concerns = move |news: &(u32, crate::common::user_news::UserNewsItem)| album_news_reads_again(creator, album.id, &Ok(news.clone()));
            Box::pin(futures::StreamExt::map(
                futures::stream::unfold((state.user_news.subscribe(), concerns), |(mut bus, concerns)| async move {
                    changed(&mut bus, concerns.clone()).await.then_some(((), (bus, concerns)))
                }),
                told,
            ))
        }
        // Its own stream (`chat_shares::public_chat_events`).
        ShareNode::Chat(_) => return Err(AppError::not_found("Share not found".to_string())),
    };
    let response = (
        [("X-Accel-Buffering", "no")],
        Sse::new(stream).keep_alive(axum::response::sse::KeepAlive::default()),
    )
        .into_response();
    Ok(end_stream_with_share(response, state, token, headers, slot, StreamOf::Share))
}
