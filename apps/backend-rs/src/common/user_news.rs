//! What changed for a user, for the screens they have open elsewhere (chat-live-sync-2026-12-15.md).
//!
//! The explorer hears of the tree's changes on `event_tx` (`FsEvent`, `GET /fs/events`). What is a
//! user's own and no file of the tree (their conversations with the chat) had no such news: another
//! tab or another machine saw it only when it read again. This is that news, by owner: each item
//! names whose it is, and `GET /api/fs/user/events` passes on only the caller's. An item says
//! what changed (a kind and an id), never what it now holds: the screen reads that with the API
//! it reads it with anyway, under the same checks.

use serde::Serialize;
use tokio::sync::broadcast;

/// How many items a slow reader may fall behind by before it is told to read everything again.
const USER_NEWS_CAPACITY: usize = 1024;

/// What happened to one of the user's conversations.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ChatChange {
    /// Made (by a screen, or by a schedule).
    Created,
    /// What the list shows of it changed: its title, pin, model, places or unread mark.
    Updated,
    /// Gone (by a screen, a schedule, or the sweep of empty and old ones).
    Deleted,
    /// Its messages changed outside a turn's stream: written, cut, another version put back, words taken out.
    Messages,
    /// An answer began: its rows are open, and `GET /ai/chat/sessions/:id/stream` joins it.
    TurnStarted,
    /// The answer ended: its rows are final.
    TurnEnded,
}

/// One item of a user's news, as the screen reads it (`{"type":"chat","session_id":…,"change":…}`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum UserNewsItem {
    Chat { session_id: String, change: ChatChange },
    /// Something of the user's own in the photos changed (`{"type":"photos","change":…}`;
    /// live-sync-photos-2026-12-15.md P6).
    /// An album's change names the album (`"album_id":…`), so a visitor of a link to that album
    /// hears it too (`shared_gallery_events`; code-leftovers-2026-12-20.md L13).
    Photos {
        change: PhotosChange,
        #[serde(skip_serializing_if = "Option::is_none")]
        album_id: Option<i64>,
    },
    /// One of the user's jobs (a conversion, an upscale, a separation...) began (`{"type":"jobs"}`):
    /// the screens that did not start it read the list and follow it (live-sync-tail-2026-12-15.md T2).
    Jobs,
    /// The deployment's settings, or its external mounts, changed (`{"type":"settings"}`): an admin's
    /// open settings screen reads them again, so a tab opened before does not show (and save back)
    /// what another admin changed. Told to the admins only (`UserNews::admins`; code-leftovers-2026-12-20.md L2).
    Settings,
    /// The user's own SMB access changed (`{"type":"smb"}`): it was set up from another screen
    /// (code-leftovers-2026-12-20.md L12).
    Smb,
    /// What the chat keeps for the user beside their conversations changed
    /// (`{"type":"chat_settings","change":…}`): the dialog that shows it reads it again
    /// (live-sync B8, code-leftovers-2026-12-20.md L11).
    ChatSettings { change: ChatSettingsChange },
}

/// Which of what the chat keeps for a user beside their conversations changed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ChatSettingsChange {
    /// The notes it keeps of them (written by them or by the model), or the switch that turns them off.
    Memory,
    /// Their schedules: made, changed, deleted, or run.
    Schedules,
    /// Their custom instructions.
    Instructions,
    /// The links to their conversations (`{"session_id"}` is not said: the dialog of any reads its own again).
    Shares,
}

/// What of a user's own in the photos changed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PhotosChange {
    /// An album: made, renamed, deleted, photos put in or taken out, its cover.
    Albums,
    /// Which folders and kinds of file the user's photos are drawn from (the index settings).
    Settings,
}

/// The owner an item for every admin is told with: no account has it (it is `(uid_t)-1`). Whether a
/// reader is an admin is asked as the item is passed on, not when the stream opened, as SR-94 asks
/// whether a reader may see a person (`user_events::event_for`).
pub const ADMINS: u32 = u32::MAX;

/// The bus. Cloned into whatever tells news (the chat's store, the turn) and read by the stream.
#[derive(Clone)]
pub struct UserNews(broadcast::Sender<(u32, UserNewsItem)>);

impl Default for UserNews {
    fn default() -> Self {
        Self(broadcast::channel(USER_NEWS_CAPACITY).0)
    }
}

impl std::fmt::Debug for UserNews {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("UserNews").field("readers", &self.0.receiver_count()).finish()
    }
}

impl UserNews {
    /// Tell `uid`'s screens. Nobody listening is no failure.
    pub fn tell(&self, uid: u32, item: UserNewsItem) {
        let _ = self.0.send((uid, item));
    }

    /// A change to `uid`'s conversation `session_id`.
    pub fn chat(&self, uid: u32, session_id: &str, change: ChatChange) {
        self.tell(uid, UserNewsItem::Chat { session_id: session_id.to_string(), change });
    }

    /// A change to `uid`'s photos of their own (albums, index settings).
    pub fn photos(&self, uid: u32, change: PhotosChange) {
        self.tell(uid, UserNewsItem::Photos { change, album_id: None });
    }

    /// A change to `uid`'s album `album_id`: made, renamed, its photos or cover changed, or gone.
    pub fn album(&self, uid: u32, album_id: i64) {
        self.tell(uid, UserNewsItem::Photos { change: PhotosChange::Albums, album_id: Some(album_id) });
    }

    /// A change to what the chat keeps for `uid` beside their conversations.
    pub fn chat_settings(&self, uid: u32, change: ChatSettingsChange) {
        self.tell(uid, UserNewsItem::ChatSettings { change });
    }

    /// One of `uid`'s jobs began.
    pub fn jobs(&self, uid: u32) {
        self.tell(uid, UserNewsItem::Jobs);
    }

    /// Tell every admin's screens.
    pub fn admins(&self, item: UserNewsItem) {
        self.tell(ADMINS, item);
    }

    /// Everything told from now on, everyone's: the reader keeps its own user's.
    pub fn subscribe(&self) -> broadcast::Receiver<(u32, UserNewsItem)> {
        self.0.subscribe()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_item_reads_as_the_screen_reads_it() {
        let item = UserNewsItem::Chat { session_id: "s1".into(), change: ChatChange::TurnStarted };
        assert_eq!(serde_json::to_value(&item).unwrap(), serde_json::json!({"type": "chat", "session_id": "s1", "change": "turn_started"}));
        assert_eq!(serde_json::to_value(UserNewsItem::Jobs).unwrap(), serde_json::json!({"type": "jobs"}));
        assert_eq!(serde_json::to_value(UserNewsItem::Settings).unwrap(), serde_json::json!({"type": "settings"}));
        assert_eq!(serde_json::to_value(UserNewsItem::Smb).unwrap(), serde_json::json!({"type": "smb"}));
        assert_eq!(
            serde_json::to_value(UserNewsItem::ChatSettings { change: ChatSettingsChange::Schedules }).unwrap(),
            serde_json::json!({"type": "chat_settings", "change": "schedules"})
        );
    }

    #[test]
    fn every_reader_hears_every_item_with_its_owner() {
        let news = UserNews::default();
        let (mut a, mut b) = (news.subscribe(), news.subscribe());
        news.chat(1000, "s1", ChatChange::Created);
        news.chat(1001, "s2", ChatChange::Deleted);
        for reader in [&mut a, &mut b] {
            assert_eq!(reader.try_recv().unwrap().0, 1000);
            assert_eq!(reader.try_recv().unwrap().0, 1001);
        }
    }
}
