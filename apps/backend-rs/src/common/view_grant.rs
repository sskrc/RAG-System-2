//! The grant a file's picture is drawn under, by the app's own viewers in the
//! user's browser on the server (`view_file`, chat-view-file-as-image-2026-12-01.md C).
//!
//! The page that draws it is a share's visitor: it reads the file through the
//! share's routes (`file_routes` under `/api/v1/public/shares/:token`), as a
//! link to the folder the file is in would, read only. Its token is no share
//! of the store's. It stands for a share only inside the server's own call of
//! its router for that page ([`ViewGrant::scope`], a task's value): a request
//! that came in over the network, whatever token it carries, is never in that
//! scope, so a token that got out of the page opens nothing. It is the common
//! layer's: the share lookup (`api`) asks it, and the chat (`ai_chat`, below
//! `api`) makes it.

use crate::common::metadata::{Share, ShareTarget};
use std::future::Future;

/// What a grant's token starts with: a share token never does (they are
/// base64url of random bytes, `api::shares`), and the share lookup asks the
/// grant for these alone.
pub const TOKEN_PREFIX: &str = "view-";

tokio::task_local! {
    static GRANT: ViewGrant;
}

/// A read-only share of the tree at `root`, made by `uid`, for one drawing.
#[derive(Clone, Debug)]
pub struct ViewGrant {
    token: String,
    uid: u32,
    root: u64,
}

impl ViewGrant {
    pub fn new(uid: u32, root: u64) -> Self {
        let token = format!("{TOKEN_PREFIX}{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple());
        ViewGrant { token, uid, root }
    }

    pub fn token(&self) -> &str {
        &self.token
    }

    /// Runs `work` (the server's own call of its router) with the grant in force.
    pub async fn scope<F: Future>(&self, work: F) -> F::Output {
        GRANT.scope(self.clone(), work).await
    }
}

/// The share a grant's `token` stands for, inside the call it was made for;
/// `None` anywhere else.
pub(crate) fn share_of(token: &str) -> Option<Share> {
    if !token.starts_with(TOKEN_PREFIX) {
        return None;
    }
    GRANT
        .try_with(|grant| {
            (grant.token == token).then(|| Share {
                token: grant.token.clone(),
                target: ShareTarget::Tree(grant.root),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: grant.uid,
                allow_write: false,
                allow_photo_mode: false,
            })
        })
        .ok()
        .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_grant_is_a_share_only_inside_its_call() {
        let grant = ViewGrant::new(1000, 42);
        assert!(grant.token().starts_with(TOKEN_PREFIX));
        assert!(share_of(grant.token()).is_none(), "not outside the call");
        let share = grant.scope(async { share_of(grant.token()) }).await.unwrap();
        assert_eq!((share.created_by, share.tree_root(), share.allow_write), (1000, Some(42), false));
        let other = ViewGrant::new(1000, 42);
        assert!(grant.scope(async { share_of(other.token()) }).await.is_none(), "another grant's token");
        assert!(grant.scope(async { share_of("abc") }).await.is_none(), "a token of the store's is not asked");
    }
}
