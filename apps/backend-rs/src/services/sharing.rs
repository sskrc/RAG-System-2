//! Share links, published pages and the album changes a share depends on,
//! over the shared handles: the API's handlers and the chat's tools both go
//! through here, so a link the model makes is held to every check a click on
//! the screen is (github-issues-19-30-2026-12-04.md #26, #29). The checks are
//! the handlers' as they were: sharing or publishing switched on, Write on
//! what is shared, the quotas, the password's hash, the reuse of one's own
//! link with the same settings, and an album's lock (SR-57, SC-38, SD-30,
//! SD-77).

use crate::common::keyed_locks::KeyedLocks;
use crate::common::metadata::{PublishedPage, Share, ShareTarget};
use crate::services::context::AppContext;
use std::collections::HashSet;

/// What sharing keeps between calls: one lock per album, held while it is
/// shared and while photos go into it (SC-38), and the news that a share
/// changed, which every public stream looks at.
pub struct Sharing {
    pub album_locks: KeyedLocks<i64>,
    changed: tokio::sync::broadcast::Sender<()>,
}

impl Default for Sharing {
    fn default() -> Self {
        Self { album_locks: KeyedLocks::default(), changed: tokio::sync::broadcast::channel(16).0 }
    }
}

impl Sharing {
    /// Tell every public stream to look at its share now: one was deleted.
    pub fn announce_changed(&self) {
        let _ = self.changed.send(());
    }

    pub fn subscribe(&self) -> tokio::sync::broadcast::Receiver<()> {
        self.changed.subscribe()
    }
}

/// Why a share, a page or an album change was refused.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SharingError {
    /// The admin switched sharing (or publishing) off.
    Disabled(&'static str),
    /// Nothing there the caller can see.
    NotFound(&'static str),
    /// Seen, but not the caller's to share or change.
    Denied(&'static str),
    Invalid(String),
    Conflict(String),
    TooMany(String),
    /// A shared album holds only photos its owner may write (SR-57).
    AlbumPhotoNotWritable,
    Failed(String),
}

impl std::fmt::Display for SharingError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Disabled(words) | Self::NotFound(words) | Self::Denied(words) => f.write_str(words),
            Self::Invalid(words) | Self::Conflict(words) | Self::TooMany(words) | Self::Failed(words) => f.write_str(words),
            Self::AlbumPhotoNotWritable => f.write_str("A shared album can hold only photos its owner may write"),
        }
    }
}

fn failed(error: impl std::fmt::Display) -> SharingError {
    SharingError::Failed(format!("Database error: {error}"))
}

/// Keep the new `share`. What it is to expose may have gone since it was
/// looked up; the row's foreign key says so, and `gone` tells the caller.
fn keep_share(app: &AppContext, share: &Share, gone: &'static str) -> Result<(), SharingError> {
    app.system.create_share(share.clone()).map_err(|error| match error.downcast_ref::<rusqlite::Error>() {
        Some(rusqlite::Error::SqliteFailure(cause, _)) if cause.extended_code == rusqlite::ffi::SQLITE_CONSTRAINT_FOREIGNKEY => SharingError::NotFound(gone),
        _ => failed(error),
    })
}

/// What a new link asks for.
#[derive(Debug, Clone, Default)]
pub struct ShareAsk {
    pub password: Option<String>,
    pub expires_in_seconds: Option<u64>,
    pub allow_write: bool,
    pub allow_photo_mode: bool,
}

/// The link made, or the caller's own one with the same settings handed back.
#[derive(Debug, Clone)]
pub struct ShareMade {
    pub share: Share,
    pub reused: bool,
}

pub fn sharing_enabled(app: &AppContext) -> bool {
    app.settings.current().allow_sharing
}

pub fn publishing_enabled(app: &AppContext) -> bool {
    app.settings.current().allow_publishing
}

fn require_sharing(app: &AppContext) -> Result<(), SharingError> {
    if sharing_enabled(app) {
        Ok(())
    } else {
        Err(SharingError::Disabled("Sharing is disabled by administrator"))
    }
}

fn require_publishing(app: &AppContext) -> Result<(), SharingError> {
    if publishing_enabled(app) {
        Ok(())
    } else {
        Err(SharingError::Disabled("Publishing is disabled by administrator"))
    }
}


fn new_token() -> String {
    uuid::Uuid::new_v4().to_string().replace('-', "")
}

/// Shares one user may keep open on one file, folder or album, and in all
/// (security-review-2026-10-10.md SD-30: a share could be made again and
/// again with a new expiry, and each one is one more Argon2 check on every
/// later request to make the same share).
pub const MAX_OWN_SHARES_PER_TARGET: usize = 100;
pub const MAX_SHARES_PER_USER: usize = 5000;

pub fn ensure_share_quota(app: &AppContext, uid: u32, own_on_target: usize) -> Result<(), SharingError> {
    let too_many = |what: &str| SharingError::TooMany(format!("Too many shares {what}; delete some first"));
    if own_on_target >= MAX_OWN_SHARES_PER_TARGET {
        return Err(too_many("on this item"));
    }
    match app.system.count_shares_created_by(uid) {
        Ok(count) if count >= MAX_SHARES_PER_USER => Err(too_many("by this user")),
        Ok(_) => Ok(()),
        Err(error) => Err(failed(error)),
    }
}

/// The hash of the password a new share asks for (none for none), made on a
/// blocking thread.
pub async fn hash_requested_password(requested: Option<String>) -> Result<Option<String>, SharingError> {
    let Some(password) = requested else {
        return Ok(None);
    };
    crate::common::util::hash_password_blocking(password)
        .await
        .map(Some)
        .ok_or_else(|| SharingError::Failed("Could not hash the password".to_string()))
}

/// Which of the caller's own shares of a target a request for the same
/// settings can take back. The cheap parts (`same_settings`, whether there
/// is a password at all) decide first; the password is checked, with one
/// Argon2 run each on a blocking thread, only against what is left
/// (SD-30, SD-77).
pub async fn find_reusable_share(mine: &[Share], same_settings: impl Fn(&Share) -> bool, requested_password: Option<&str>) -> Option<Share> {
    let candidates: Vec<&Share> = mine
        .iter()
        .filter(|share| same_settings(share))
        .filter(|share| share.password_hash.is_some() == requested_password.is_some())
        .collect();
    let Some(password) = requested_password else {
        return candidates.first().map(|share| (*share).clone());
    };
    let hashes: Vec<String> = candidates.iter().filter_map(|share| share.password_hash.clone()).collect();
    let index = crate::common::util::find_matching_password_blocking(password.to_string(), hashes).await?;
    candidates.get(index).map(|share| (*share).clone())
}

/// An empty password is no password: stored, it asked visitors for a
/// password nobody can type (PA-145).
fn requested_password(ask: &ShareAsk) -> Option<String> {
    ask.password.clone().filter(|password| !password.is_empty())
}

/// A link to a file or folder `ino`, which `uid` may write: a share acts
/// with its creator's rights, so seeing it is not enough. 404 rather than
/// 403 for what the caller cannot see: inode numbers are sequential, so the
/// two told which exist (security-review-fixes-2026-10-12.md SE-77).
pub async fn create_tree_share(app: &AppContext, uid: u32, ino: u64, ask: ShareAsk) -> Result<ShareMade, SharingError> {
    require_sharing(app)?;
    let inode = app.metadata.get_inode(ino).map_err(failed)?.ok_or(SharingError::NotFound("File not found"))?;
    let policy = app.files.policy();
    if !policy.may_write(&inode, uid) {
        return Err(if policy.may_see(&inode, uid) { SharingError::Denied("Permission denied") } else { SharingError::NotFound("File not found") });
    }
    let is_dir = inode.kind == crate::common::inode::FileKind::Directory;
    if (ask.allow_write || ask.allow_photo_mode) && !is_dir {
        return Err(SharingError::Invalid("Writable shares and photo mode are only available for directories".to_string()));
    }
    let now = crate::common::util::unix_now_secs();
    let expires_at = ask.expires_in_seconds.map(|seconds| now.saturating_add(seconds));
    let requested = requested_password(&ask);
    // Reuse the caller's own share with the same settings. Only their own: a
    // share acts with its creator's rights, and handing back another user's
    // token gave a writer the owner's reach (security-review-2026-10-07.md
    // SC-3; the lists hide the token for the same reason).
    let mine: Vec<Share> = app.system.list_shares_for_inode(ino).unwrap_or_default().into_iter().filter(|share| share.created_by == uid && !crate::common::util::is_expired(share.expires_at)).collect();
    let same_settings = |share: &Share| share.expires_at == expires_at && share.allow_write == ask.allow_write && share.allow_photo_mode == ask.allow_photo_mode;
    if let Some(share) = find_reusable_share(&mine, same_settings, requested.as_deref()).await {
        return Ok(ShareMade { share, reused: true });
    }
    ensure_share_quota(app, uid, mine.len())?;
    let password_hash = hash_requested_password(requested).await?;
    let share = Share {
        token: new_token(),
        target: ShareTarget::Tree(ino),
        password_hash,
        expires_at,
        created_at: now,
        created_by: uid,
        allow_write: ask.allow_write,
        allow_photo_mode: ask.allow_photo_mode,
    };
    keep_share(app, &share, "File not found")?;
    Ok(ShareMade { share, reused: false })
}

/// A link to the album `album_id` of `uid`'s, read only and in the photo
/// view. Write on each photo, as a file or folder share needs Write on what
/// it shares: seeing a photo was enough to put it on a public link
/// (security-review-2026-10-06.md SR-57). Photos added later are held to
/// the same rule while the album is shared ([`add_album_items`]), and the
/// album's lock keeps a photo from going in between the last check and the
/// share (SC-38). What takes time is done before taking the lock: the check
/// of the whole album and the Argon2 work. Inside it, only the photos that
/// came since are checked, and the share is written (SD-77).
pub async fn create_album_share(app: &AppContext, uid: u32, album_id: i64, ask: ShareAsk) -> Result<ShareMade, SharingError> {
    require_sharing(app)?;
    app.photo_store.get_album(album_id, uid).map_err(failed)?.ok_or(SharingError::NotFound("Photo album not found"))?;
    let checked = album_assets_writable(app, album_id, uid, HashSet::new()).await?.ok_or(SharingError::AlbumPhotoNotWritable)?;
    let now = crate::common::util::unix_now_secs();
    let expires_at = ask.expires_in_seconds.map(|seconds| now.saturating_add(seconds));
    let requested = requested_password(&ask);
    let mine: Vec<Share> = app.system.list_shares_for_photo_album(album_id).map_err(failed)?.into_iter().filter(|share| share.created_by == uid && !crate::common::util::is_expired(share.expires_at)).collect();
    if let Some(share) = find_reusable_share(&mine, |share| share.expires_at == expires_at, requested.as_deref()).await {
        return Ok(ShareMade { share, reused: true });
    }
    ensure_share_quota(app, uid, mine.len())?;
    let password_hash = hash_requested_password(requested).await?;
    let _sharing = app.sharing.album_locks.lock(album_id).await;
    album_assets_writable(app, album_id, uid, checked).await?.ok_or(SharingError::AlbumPhotoNotWritable)?;
    let share = Share {
        token: new_token(),
        target: ShareTarget::Album(album_id),
        password_hash,
        expires_at,
        created_at: now,
        created_by: uid,
        allow_write: false,
        allow_photo_mode: true,
    };
    keep_share(app, &share, "Photo album not found")?;
    Ok(ShareMade { share, reused: false })
}

/// Whether the caller may write every photo in the album that is not in
/// `already_checked`, on a blocking thread: the set of the album's photos
/// (what was checked before and now), or `None` for a photo the caller may
/// not write.
pub async fn album_assets_writable(app: &AppContext, album_id: i64, uid: u32, already_checked: HashSet<i64>) -> Result<Option<HashSet<i64>>, SharingError> {
    let app = app.clone();
    tokio::task::spawn_blocking(move || {
        let asset_ids = app.photo_store.list_album_asset_ids(album_id, uid).map_err(failed)?;
        let mut checked = HashSet::with_capacity(asset_ids.len());
        for asset_id in asset_ids {
            if !already_checked.contains(&asset_id) {
                let writable = matches!(
                    app.photo_store.get_asset(asset_id),
                    Ok(Some(asset)) if crate::services::photo_visibility::asset_writable_by(&app, &asset, uid)
                );
                if !writable {
                    return Ok(None);
                }
            }
            checked.insert(asset_id);
        }
        Ok(Some(checked))
    })
    .await
    .map_err(|error| SharingError::Failed(error.to_string()))?
}

/// A link to `uid`'s conversation `session_id`, read only
/// (chat-share-link-2026-11-22.md).
pub async fn create_chat_share(app: &AppContext, uid: u32, session_id: &str, ask: ShareAsk) -> Result<ShareMade, SharingError> {
    require_sharing(app)?;
    let session = app.ai_chat_store.get_session(session_id, uid).map_err(failed)?.ok_or(SharingError::NotFound("Chat session not found"))?;
    if ask.allow_write || ask.allow_photo_mode {
        return Err(SharingError::Invalid("A conversation is shared read only".to_string()));
    }
    let now = crate::common::util::unix_now_secs();
    let expires_at = ask.expires_in_seconds.map(|seconds| now.saturating_add(seconds));
    let requested = requested_password(&ask);
    let mine: Vec<Share> = app.system.list_shares_for_chat_session(&session.id).map_err(failed)?.into_iter().filter(|share| share.created_by == uid && !crate::common::util::is_expired(share.expires_at)).collect();
    if let Some(share) = find_reusable_share(&mine, |share| share.expires_at == expires_at, requested.as_deref()).await {
        return Ok(ShareMade { share, reused: true });
    }
    ensure_share_quota(app, uid, mine.len())?;
    let password_hash = hash_requested_password(requested).await?;
    let share = Share {
        token: new_token(),
        target: ShareTarget::Chat(session.id),
        password_hash,
        expires_at,
        created_at: now,
        created_by: uid,
        allow_write: false,
        allow_photo_mode: false,
    };
    keep_share(app, &share, "Chat session not found")?;
    app.sharing.announce_changed();
    // The owner's open share dialogs read their links again (code-leftovers-2026-12-20.md L11).
    app.user_news.chat_settings(uid, crate::common::user_news::ChatSettingsChange::Shares);
    Ok(ShareMade { share, reused: false })
}

/// The share `id` names: its token (its creator), or the opaque handle the
/// share lists hand to everyone else who may revoke it.
pub fn resolve_share_token_or_handle(app: &AppContext, id: &str) -> Result<Option<Share>, SharingError> {
    if let Some(share) = app.system.get_share(id).map_err(failed)? {
        return Ok(Some(share));
    }
    Ok(app.system.list_all_shares().map_err(failed)?.into_iter().find(|share| crate::common::util::share_handle(&share.token) == id))
}

/// Whether `uid` may revoke `share`: an admin, its creator, or for a file's
/// or folder's one who may write it.
pub fn may_delete_share(app: &AppContext, uid: u32, share: &Share) -> bool {
    if app.is_admin_uid(uid) || share.created_by == uid {
        return true;
    }
    match share.target {
        ShareTarget::Album(_) | ShareTarget::Chat(_) => false,
        ShareTarget::Tree(ino) => app.metadata.get_inode(ino).unwrap_or(None).is_some_and(|inode| app.files.policy().may_write(&inode, uid)),
    }
}

/// Revoke the share `id` names (its token or its handle). `None`: there is none.
pub fn delete_share(app: &AppContext, uid: u32, id: &str) -> Result<Option<Share>, SharingError> {
    require_sharing(app)?;
    let Some(share) = resolve_share_token_or_handle(app, id)? else {
        return Ok(None);
    };
    if !may_delete_share(app, uid, &share) {
        return Err(SharingError::Denied("Permission denied"));
    }
    app.system.delete_share(&share.token).map_err(failed)?;
    app.sharing.announce_changed();
    if matches!(share.target, ShareTarget::Chat(_)) {
        app.user_news.chat_settings(share.created_by, crate::common::user_news::ChatSettingsChange::Shares);
    }
    Ok(Some(share))
}

/// Whether `slug` can name a page. It is a URL path segment
/// (`/pages/<slug>/`), part of a cookie name and the DELETE route's
/// parameter, so only characters that need no escaping in any of them.
/// `a#b` reached DELETE as `a` (another page), and `?` or `%` made the page
/// unreachable (PA-259).
pub fn slug_is_valid(slug: &str) -> bool {
    !slug.is_empty() && slug.len() <= 128 && slug != "." && slug != ".." && slug.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

/// Publish the file or folder `inode_id` at `/pages/<slug>/`. Publishing
/// hands the tree to anonymous readers, so it takes the same right as a
/// share link: Write on the target itself. Seeing it is not enough: a
/// folder is visible to anyone with something visible below it.
pub fn publish_page(app: &AppContext, uid: u32, slug: &str, inode_id: u64, password: Option<&str>, expires_in_seconds: Option<u64>) -> Result<PublishedPage, SharingError> {
    require_publishing(app)?;
    if !slug_is_valid(slug) {
        return Err(SharingError::Invalid("Invalid slug: use letters, digits, '.', '_' and '-'".to_string()));
    }
    let inode = app.metadata.get_inode(inode_id).map_err(|error| SharingError::Failed(format!("Failed to load target inode: {error}")))?.ok_or(SharingError::NotFound("Target inode not found"))?;
    let policy = app.files.policy();
    if !policy.may_write(&inode, uid) {
        return Err(if policy.may_see(&inode, uid) { SharingError::Denied("Write permission required") } else { SharingError::NotFound("Target inode not found") });
    }
    let slug = slug.trim().to_string();
    match app.system.get_page(&slug) {
        // Re-publishing replaces owner, password and expiry, so only the
        // current owner (or an admin) may do it.
        Ok(Some(existing)) if existing.owner_uid != uid && !app.is_admin_uid(uid) => return Err(SharingError::Conflict(format!("Slug '{slug}' is already used"))),
        Ok(Some(existing)) if existing.inode_id != inode_id => return Err(SharingError::Conflict(format!("Slug '{slug}' is already used by another file or directory"))),
        Ok(_) => {}
        Err(error) => return Err(SharingError::Failed(format!("Failed to check existing publish mapping: {error}"))),
    }
    let expires_at = expires_in_seconds.map(|seconds| crate::common::util::unix_now_secs().saturating_add(seconds));
    let password_hash = password.map(str::trim).filter(|password| !password.is_empty()).map(crate::common::util::hash_password);
    let page = PublishedPage {
        slug,
        inode_id,
        is_dir: inode.kind == crate::common::inode::FileKind::Directory,
        owner_uid: uid,
        password_hash,
        expires_at,
    };
    app.system.upsert_page(page.clone()).map_err(|error| SharingError::Failed(format!("Failed to save publish mapping: {error}")))?;
    Ok(page)
}

/// Take the page `slug` down: its owner or an admin.
pub fn unpublish_page(app: &AppContext, uid: u32, slug: &str) -> Result<(), SharingError> {
    require_publishing(app)?;
    if !app.is_admin_uid(uid) {
        let page = app.system.get_page(slug).map_err(|error| SharingError::Failed(format!("Failed to load publish mapping: {error}")))?.ok_or(SharingError::NotFound("Not found"))?;
        if page.owner_uid != uid {
            return Err(SharingError::Denied("Not allowed to unpublish this mapping"));
        }
    }
    app.system.delete_page(slug).map_err(|error| SharingError::Failed(format!("Failed to delete publish mapping: {error}")))
}

/// Delete `uid`'s album `album_id`; its shares go with the row. `false`: there is none.
pub fn delete_album(app: &AppContext, uid: u32, album_id: i64) -> Result<bool, SharingError> {
    let deleted = app.photo_store.delete_album(album_id, uid).map_err(|error| SharingError::Failed(error.to_string()))?;
    if deleted {
        app.sharing.announce_changed();
    }
    Ok(deleted)
}

/// Put the photos `asset_ids` (already normalized) into `uid`'s album: each
/// one the caller sees in the photo index, and while the album is shared,
/// each one the caller may write, since a shared album is a public link to
/// every photo in it (SR-57). The album's lock is held from that check to
/// the write (SC-38). How many went in.
pub async fn add_album_items(app: &AppContext, uid: u32, album_id: i64, asset_ids: &[i64]) -> Result<usize, SharingError> {
    if !matches!(app.photo_store.get_album(album_id, uid), Ok(Some(_))) {
        return Err(SharingError::NotFound("Photo album not found"));
    }
    // Read once: the sharing check below asks of the same rows
    // (github-issues-2-13-2026-11-24.md A13).
    let mut assets = Vec::with_capacity(asset_ids.len());
    for asset_id in asset_ids {
        let asset = match app.photo_store.get_asset(*asset_id) {
            Ok(Some(asset)) => asset,
            _ => return Err(SharingError::NotFound("Photo asset not found")),
        };
        if !crate::services::photo_visibility::asset_visible_in_photo_index(app, &asset, uid) {
            return Err(SharingError::NotFound("Photo asset not found"));
        }
        assets.push(asset);
    }
    let _sharing = app.sharing.album_locks.lock(album_id).await;
    let shared = !app.system.list_shares_for_photo_album(album_id).map_err(|error| SharingError::Failed(error.to_string()))?.is_empty();
    if shared && !assets.iter().all(|asset| crate::services::photo_visibility::asset_writable_by(app, asset, uid)) {
        return Err(SharingError::AlbumPhotoNotWritable);
    }
    app.photo_store.add_album_items(album_id, uid, asset_ids).map_err(|error| SharingError::Invalid(error.to_string()))
}

/// An album's title as it is kept: trimmed, 1 to 100 characters. The screen's
/// routes and the chat's album tools ask the same.
pub(crate) fn normalize_album_title(value: &str) -> Result<String, &'static str> {
    let title = value.trim().to_string();
    let length = title.chars().count();
    if length == 0 {
        return Err("Album title is required");
    }
    if length > 100 {
        return Err("Album title must be 100 characters or fewer");
    }
    Ok(title)
}

pub(crate) fn normalize_album_description(value: Option<String>) -> Result<Option<String>, &'static str> {
    let description = value
        .map(|description| description.trim().to_string())
        .filter(|description| !description.is_empty());
    if description
        .as_ref()
        .is_some_and(|description| description.chars().count() > 1000)
    {
        return Err("Album description must be 1000 characters or fewer");
    }
    Ok(description)
}

pub(crate) fn normalize_album_asset_ids(values: Vec<i64>) -> Result<Vec<i64>, &'static str> {
    let mut seen = std::collections::HashSet::new();
    let values = values
        .into_iter()
        .filter(|asset_id| *asset_id > 0 && seen.insert(*asset_id))
        .collect::<Vec<_>>();
    if values.is_empty() {
        return Err("At least one photo asset is required");
    }
    if values.len() > 500 {
        return Err("At most 500 photo assets can be changed at once");
    }
    Ok(values)
}
