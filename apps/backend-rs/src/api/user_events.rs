//! `GET /api/fs/user/events`: what changed of the caller's own, for their other screens
//! (chat-live-sync-2026-12-15.md).
//!
//! The explorer's `GET /fs/events` (`system::stream_events`) carries the tree's changes to whoever may
//! see them. This carries what is a user's own and no file (their conversations with the chat): only
//! the caller's items, each a kind and an id. A reader that fell behind and lost items is told
//! `{"type":"resync"}`, and reads everything again; so is a screen whose connection came back.

use crate::api::util::AuthUid;
use crate::api::ApiState;
use crate::common::user_news::{UserNewsItem, ADMINS};
use axum::extract::State;
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::IntoResponse;
use std::convert::Infallible;
use std::sync::Arc;
use tokio_stream::wrappers::errors::BroadcastStreamRecvError;
use tokio_stream::wrappers::BroadcastStream;
use tokio_stream::StreamExt;

/// What the stream sends for an item of `reader`'s, or for items lost; nothing for another user's.
/// An item for the admins goes to a reader who is an admin as it is passed on (`is_admin`).
fn event_for(reader: u32, is_admin: impl FnOnce() -> bool, received: Result<(u32, UserNewsItem), BroadcastStreamRecvError>) -> Option<Event> {
    match received {
        Ok((owner, item)) if owner == reader => Event::default().json_data(item).ok(),
        Ok((ADMINS, item)) if is_admin() => Event::default().json_data(item).ok(),
        Ok(_) => None,
        Err(BroadcastStreamRecvError::Lagged(_)) => Some(crate::api::util::resync_event()),
    }
}

pub async fn stream_user_events(AuthUid(uid): AuthUid, State(state): State<Arc<ApiState>>) -> axum::response::Response {
    let slot = match crate::api::open_counts::take_user_stream(&state.user_streams, uid, "user-events") {
        Ok(slot) => slot,
        Err(response) => return response,
    };
    let news = state.user_news.subscribe();
    let stream = BroadcastStream::new(news).filter_map(move |received| {
        // Held for as long as the stream is.
        let _held = &slot;
        event_for(uid, || state.is_admin_uid(uid), received).map(Ok::<Event, Infallible>)
    });
    // As the explorer's listing: a proxy in front is told not to hold the events back.
    ([("X-Accel-Buffering", "no")], Sse::new(stream).keep_alive(KeepAlive::default())).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::user_news::{ChatChange, UserNews};

    /// The stream's choice, read as the text it sends.
    fn sent(reader: u32, received: Result<(u32, UserNewsItem), BroadcastStreamRecvError>) -> Option<String> {
        event_for(reader, || false, received).map(|event| format!("{event:?}"))
    }

    #[test]
    fn a_reader_hears_its_own_items_only_and_is_told_to_read_again_when_it_lost_some() {
        let mine = UserNewsItem::Chat { session_id: "s1".into(), change: ChatChange::Created };
        assert!(sent(1000, Ok((1000, mine.clone()))).is_some_and(|text| text.contains("s1") && text.contains("created")));
        assert_eq!(sent(1001, Ok((1000, mine))), None, "another user's conversation is not told");
        assert!(sent(1000, Err(BroadcastStreamRecvError::Lagged(3))).is_some_and(|text| text.contains("resync")));
    }

    /// An item for the admins reaches a reader who is an admin when it is passed on, and no one else
    /// (code-leftovers-2026-12-20.md L2).
    #[test]
    fn an_item_for_the_admins_reaches_admins_only() {
        let told = || Ok((ADMINS, UserNewsItem::Settings));
        assert!(event_for(1000, || true, told()).is_some_and(|event| format!("{event:?}").contains("settings")));
        assert!(event_for(1001, || false, told()).is_none(), "a user who is no admin hears nothing of the settings");
        // The admin check is asked only for an item for the admins.
        let mine = UserNewsItem::Smb;
        assert!(event_for(1001, || panic!("not asked"), Ok((1001, mine))).is_some());
    }

    /// Two screens of one user hear every write of a conversation of theirs; the other user's screen
    /// hears none of it (the store tells on the bus it was given).
    #[test]
    fn the_stores_writes_reach_the_owners_screens_and_no_one_elses() {
        let news = UserNews::default();
        let store = crate::stores::ai_chat_store::AiChatStore::new(Arc::new(crate::stores::db::Database::open_temp().unwrap()))
            .unwrap()
            .with_news(news.clone());
        let (mut tab, mut laptop, mut stranger) = (news.subscribe(), news.subscribe(), news.subscribe());
        let session = store.create_session(1000, None, None).unwrap().id;
        let patch: crate::stores::ai_chat_store::SessionPatch = serde_json::from_value(serde_json::json!({"title": "旅行"})).unwrap();
        store.update_session(&session, 1000, &patch).unwrap();
        let (asked, seq) = store
            .append_message(&session, 1000, crate::stores::ai_chat_store::MessageRole::User, "行き先は?", None, crate::stores::ai_chat_store::MessageStatus::Complete, false)
            .unwrap();
        let _ = asked;
        store.truncate_from(&session, 1000, seq).unwrap();
        assert!(store.set_session_unread(&session, 1000, true).unwrap());
        assert!(store.delete_session(&session, 1000).unwrap());
        // Another user's own conversation is theirs alone.
        let theirs = store.create_session(1001, None, None).unwrap().id;

        let expected = [ChatChange::Created, ChatChange::Updated, ChatChange::Messages, ChatChange::Messages, ChatChange::Updated, ChatChange::Deleted];
        for screen in [&mut tab, &mut laptop] {
            let heard: Vec<ChatChange> = std::iter::from_fn(|| screen.try_recv().ok())
                .filter_map(|(owner, item)| (owner == 1000).then_some(item))
                .map(|item| match item {
                    UserNewsItem::Chat { session_id, change } => {
                        assert_eq!(session_id, session);
                        change
                    }
                    other => panic!("{other:?}"),
                })
                .collect();
            assert_eq!(heard, expected);
        }
        let to_stranger: Vec<String> = std::iter::from_fn(|| stranger.try_recv().ok())
            .filter_map(|received| sent(1001, Ok(received)))
            .collect();
        assert_eq!(to_stranger.len(), 1, "only the stranger's own conversation: {to_stranger:?}");
        assert!(to_stranger[0].contains(&theirs));
    }

    /// The owner's screens hear of each change to their albums and their index settings; no one
    /// else does (live-sync-photos-2026-12-15.md P6).
    #[test]
    fn a_users_albums_and_photo_settings_reach_their_screens_only() {
        use crate::common::user_news::PhotosChange;
        let news = UserNews::default();
        let store = crate::stores::photo_store::PhotoStore::new(Arc::new(crate::stores::db::Database::open_temp().unwrap()))
            .unwrap()
            .with_news(news.clone());
        let mut screen = news.subscribe();
        let album = store.create_album(1000, "旅行".into(), None).unwrap().id;
        store.update_album(album, 1000, "夏の旅行".into(), None).unwrap();
        // Another's album is not theirs to rename: nothing changed, nothing told.
        assert!(store.update_album(album, 1001, "x".into(), None).unwrap().is_none());
        assert_eq!(store.remove_album_items(album, 1000, &[42]).unwrap(), 0);
        assert!(store.delete_album(album, 1000).unwrap());
        store.save_user_index_settings(1000, "all".into(), Vec::new(), Vec::new()).unwrap();

        let heard: Vec<(u32, UserNewsItem)> = std::iter::from_fn(|| screen.try_recv().ok()).collect();
        let photos = |change, album_id| (1000, UserNewsItem::Photos { change, album_id });
        let albums = photos(PhotosChange::Albums, Some(album));
        assert_eq!(heard, vec![albums.clone(), albums.clone(), albums, photos(PhotosChange::Settings, None)]);
        assert_eq!(
            serde_json::to_string(&heard[0].1).unwrap(),
            format!(r#"{{"type":"photos","change":"albums","album_id":{album}}}"#),
        );
        assert!(sent(1001, Ok(heard[0].clone())).is_none());
        assert!(sent(1000, Ok(heard[3].clone())).is_some());
        assert_eq!(serde_json::to_string(&heard[3].1).unwrap(), r#"{"type":"photos","change":"settings"}"#);
    }
}
