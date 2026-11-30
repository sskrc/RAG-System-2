//! Live sessions following the tree's events: writes merged in, and access
//! asked again.

use super::*;

/// Live sessions follow the tree: any `FileModified` (an SMB write, a WOPI
/// save, an AI edit, an upload overwrite) is pulled into a live session
/// (`sync_disk_content` no-ops on echoes of the session's own saves), and
/// who may still write the file is asked again on each of its connections
/// (SR-52; chmod and chown come as `AclUpdated` too).
pub async fn follow_file_events(state: Arc<ApiState>) {
    /// What a session is told of.
    enum Followed {
        Modified(u64),
        Access(u64),
        Gone(String),
    }
    let (tx, mut rx) = crate::workers::fs_subscriber::queue::<Followed>();
    crate::workers::fs_subscriber::relay(
        &state.event_tx,
        state.catch_ups.clone(),
        |catch_ups| &catch_ups.collab,
        tx,
        |event| match event {
            crate::common::event::FsEvent::FileModified { ino, .. } => Some(Followed::Modified(ino)),
            crate::common::event::FsEvent::AclUpdated { ino, .. }
            | crate::common::event::FsEvent::AttributesChanged { ino, .. } => Some(Followed::Access(ino)),
            crate::common::event::FsEvent::FileDeleted { file_uuid: Some(file_uuid), .. } => Some(Followed::Gone(file_uuid)),
            _ => None,
        },
    );
    // A lag dropped events naming files a session may have open: every live
    // session reads its file again and asks again who may write it. Carrying
    // on past the lag, as this did, left a session on bytes the disk no
    // longer had, and a participant whose right to write had been taken
    // writing on (SR-52).
    {
        let state = state.clone();
        tokio::spawn(async move {
            loop {
                state.catch_ups.collab.requested(COLLAB_CATCH_UP_SETTLE).await;
                for file_uuid in state.editor_collab.live_files().await {
                    let _ = state.editor_collab.sync_from_disk(&state, &file_uuid, "external").await;
                    state.editor_collab.access_changed(&file_uuid).await;
                }
            }
        });
    }
    while let Some(followed) = rx.recv().await {
        match followed {
            Followed::Modified(ino) => handle_file_modified_event(state.clone(), ino).await,
            Followed::Access(ino) => handle_access_event(state.clone(), ino).await,
            Followed::Gone(file_uuid) => state.editor_collab.access_changed(&file_uuid).await,
        }
    }
}

/// Quiet time on the bus after dropped events before the live sessions are
/// checked again.
const COLLAB_CATCH_UP_SETTLE: Duration = Duration::from_secs(2);

/// An ACL, mode, owner or attribute change on `ino`: its open collaborative
/// session, if any, re-checks every participant (SR-52).
pub async fn handle_access_event(state: Arc<ApiState>, ino: u64) {
    let Ok(Some(inode)) = state.metadata.get_inode(ino) else {
        return;
    };
    state.editor_collab.access_changed(&inode.file_uuid).await;
}

pub async fn handle_file_modified_event(state: Arc<ApiState>, ino: u64) {
    let inode = match state.metadata.get_inode(ino) {
        Ok(Some(inode)) => inode,
        _ => return,
    };

    let _ = state
        .editor_collab
        .sync_from_disk(&state, &inode.file_uuid, "external")
        .await;
}
