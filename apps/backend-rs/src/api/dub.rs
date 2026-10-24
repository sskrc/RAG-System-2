//! `POST files/:uuid/dub`: start the instrumental of a video's sound for a
//! dub (`services::user_jobs::dubbing`, chat-features-2026-10-22.md I). The
//! job is the caller's own, followed and cancelled through `/jobs`; its
//! instrumentals are fetched from `/jobs/:id/download?output=<n>` as each is
//! done, by the caller alone (an admin included: the sound is the caller's
//! film with the voices taken out).
//!
//! It spends the server's separation engine and its GPU, so it is the
//! signed-in user's: a share's visitor is refused.

use crate::api::error::AppError;
use crate::api::file_access::FileAccess;
use crate::api::jobs::start_error;
use crate::services::user_jobs::{StartRequest, WorkRequest};
use axum::extract::State;
use axum::response::{IntoResponse, Response};
use axum::Json;
use std::sync::Arc;

pub async fn start_dub(State(state): State<Arc<super::ApiState>>, access: FileAccess) -> Response {
    if access.shared().is_some() {
        return AppError::forbidden("A dub is made for signed-in users only").into_response();
    }
    let request = StartRequest { source: access.inode().clone(), work: WorkRequest::Dubbing, save_to_storage: false, into: None };
    match crate::services::user_jobs::start_job(&state, access.uid(), request).await {
        Ok(job) => Json(job).into_response(),
        Err(error) => start_error(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_state};
    use crate::common::inode::FileKind;
    use crate::common::metadata::ROOT_INODE;

    /// Without a separation row and a speech row there is no dub: refused
    /// before the file is read; and a file that is not the caller's is not
    /// found, as for every file route.
    #[tokio::test]
    async fn a_dub_needs_both_engines_and_the_callers_own_file() {
        let state = test_state();
        let mut dir = make_inode(2, ROOT_INODE, "private", FileKind::Directory, 1000);
        dir.mode = 0o700;
        let mut file = make_inode(3, 2, "film.mp4", FileKind::File, 1000);
        file.mode = 0o600;
        for inode in [dir, file] {
            let (id, parent, name) = (inode.id, inode.parent_id, inode.name.clone());
            state.metadata.save_inode(Arc::new(inode)).unwrap();
            state.metadata.link_child(parent, &name, id).unwrap();
        }
        let mut config = state.settings.stored();
        config.ai_endpoints = Some(Vec::new());
        state.settings.save(&config).unwrap();

        let uuid = state.metadata.get_inode(3).unwrap().unwrap().file_uuid.clone();
        let owner = FileAccess::for_owner(&state, 1000, &uuid).unwrap();
        assert_eq!(start_dub(State(state.clone()), owner).await.status(), axum::http::StatusCode::FORBIDDEN);
        let other = FileAccess::for_owner(&state, 2000, &uuid);
        assert_eq!(other.err().map(|error| error.into_response().status()), Some(axum::http::StatusCode::NOT_FOUND));
    }
}
