//! Who a change to the tree is for, and where it came in.

use crate::fsops::policy::NOBODY_UID;

/// Who acts. Permissions are checked for [`Actor::authority`]; the content
/// is recorded as written by [`Actor::author`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Actor {
    /// A user with a session (or the no-auth operator), over the Web,
    /// WebDAV, WOPI, the editor or the AI chat, or the server on their
    /// behalf (a conversion's output, an upscaled image).
    User { uid: u32 },
    /// A visitor of a share link. The share holds its creator's rights, and
    /// what the visitor writes is written by nobody we know.
    ShareVisitor { creator: u32, token: String },
    /// A local account over the mount (FUSE, SMB), with the group the
    /// kernel gives it.
    Local { uid: u32, gid: u32 },
    /// A collaborative document saved by `saver`, with the rights of the
    /// saver, and written by everyone in the session: `author` is the one
    /// its writer records (the one participant other than the owner, the
    /// owner, or nobody once two others wrote; editor_collab.rs).
    Collaboration { saver: u32, author: u32 },
}

impl Actor {
    /// The uid permissions are checked for: the visitor of a share acts with
    /// its creator's rights.
    pub fn authority(&self) -> u32 {
        match self {
            Actor::User { uid } | Actor::Local { uid, .. } => *uid,
            Actor::ShareVisitor { creator, .. } => *creator,
            Actor::Collaboration { saver, .. } => *saver,
        }
    }

    /// The group of what the actor creates where the folder does not decide
    /// it: the kernel's for a local account, the account's primary group for
    /// the others.
    pub fn gid(&self) -> u32 {
        match self {
            Actor::Local { gid, .. } => *gid,
            other => primary_gid(other.authority()),
        }
    }

    /// The account that acted, for the audit log: none for a share's
    /// visitor.
    pub fn account(&self) -> Option<u32> {
        match self {
            Actor::User { uid } | Actor::Local { uid, .. } => Some(*uid),
            Actor::Collaboration { saver, .. } => Some(*saver),
            Actor::ShareVisitor { .. } => None,
        }
    }

    /// Who wrote the content, as the file's writer records it
    /// (security-review-fixes-2026-10-06.md SR-12). A share's visitor is
    /// [`NOBODY_UID`]: the share's creator did not write it, and a reference
    /// in it is resolved for nobody. Recording no writer would fall back to
    /// the owner, the creator.
    pub fn author(&self) -> u32 {
        match self {
            Actor::User { uid } | Actor::Local { uid, .. } => *uid,
            Actor::ShareVisitor { .. } => NOBODY_UID,
            Actor::Collaboration { author, .. } => *author,
        }
    }
}

/// Where a change came in, for the audit log.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    Web,
    Share,
    WebDav,
    Wopi,
    Editor,
    Chat,
    Conversion,
    Upscale,
    Separation,
    ImageGeneration,
    MusicGeneration,
    Dubbing,
    Mount,
}

impl Source {
    pub const fn as_str(self) -> &'static str {
        match self {
            Source::Web => "web",
            Source::Share => "share",
            Source::WebDav => "webdav",
            Source::Wopi => "wopi",
            Source::Editor => "editor",
            Source::Chat => "chat",
            Source::Conversion => "conversion",
            Source::Upscale => "upscale",
            Source::Separation => "separation",
            Source::ImageGeneration => "image-generation",
            Source::MusicGeneration => "music-generation",
            Source::Dubbing => "dubbing",
            Source::Mount => "mount",
        }
    }
}

/// One change's who and where.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpCtx {
    pub actor: Actor,
    pub source: Source,
}

impl OpCtx {
    pub fn new(actor: Actor, source: Source) -> Self {
        Self { actor, source }
    }

    /// A user's change through `source`.
    pub fn user(uid: u32, source: Source) -> Self {
        Self::new(Actor::User { uid }, source)
    }
}

/// `uid`'s primary group by NSS, or `uid` itself for an account NSS does not
/// know (the no-auth operator, a uid of a removed account).
pub fn primary_gid(uid: u32) -> u32 {
    users::get_user_by_uid(uid).map(|user| user.primary_group_id()).unwrap_or(uid)
}

#[cfg(test)]
mod tests {
    use super::Actor;

    #[test]
    fn a_share_visitor_acts_as_the_creator_and_writes_as_nobody() {
        let visitor = Actor::ShareVisitor { creator: 1000, token: "t".to_string() };
        assert_eq!((visitor.authority(), visitor.author()), (1000, crate::fsops::policy::NOBODY_UID));
        let user = Actor::User { uid: 1001 };
        assert_eq!((user.authority(), user.author()), (1001, 1001));
        let local = Actor::Local { uid: 1002, gid: 50 };
        assert_eq!((local.authority(), local.author(), local.gid()), (1002, 1002, 50));
    }
}
