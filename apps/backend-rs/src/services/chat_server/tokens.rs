//! The users' short tokens (ai-chat's `chat-protocol.md` 2.2), and a user's line to the
//! chat server under one.
//!
//! The app's own token (`aic_`) may name any user and touch any turn it started.
//! A turn of a user's is therefore run under a token made for that user alone
//! (`aics_`): the server itself then keeps the user's turns, cards and files the
//! user's, and a request that names another user is refused there
//! (`end_user_mismatch`), whatever this app got wrong. The tokens stay in this
//! process: the screen talks to this server, never to the chat server.
//!
//! One token a user (and a width: with or without skipping confirmations) is
//! kept while it has time left. A token that is replaced is left to its end,
//! never revoked: the chat server stops a running turn whose token is revoked,
//! so making a new one would end the user's other turns without a word (their
//! number is bounded by the chat server's `session_tokens_per_user`; past it the
//! making is refused, `too_many_session_tokens`, and the user is told). Only the
//! end of all of a user's sessions revokes (`revoke_session_tokens`).
//! Calls that find it nearly out,
//! or refused, at once make one new token between them, not one each: every new
//! one is counted in the user's `session_tokens_per_user` and in the app token's
//! minute. One user's token being made anew or forgotten leaves the others' alone.

use super::client::{encode_name, ChatServer, CONTROL_TIMEOUT};
use super::error::{Error, Result};
use reqwest::Method;
use serde::Deserialize;
use serde_json::json;
use std::collections::HashMap;
use std::future::Future;
use std::sync::Arc;

/// How long a short token lives, and how much of it is left when a new one is made.
const TTL_SECONDS: u64 = 1_800;
const RENEW_BEFORE_SECONDS: i64 = 120;

/// How many users' slots are held before the ended ones are dropped.
const PRUNE_ABOVE: usize = 1_000;

/// What the server answers to the making of a short token.
#[derive(Clone, Deserialize)]
struct Made {
    token: String,
    end_user: String,
    expires_at: i64,
}

/// A user's short token, as it is kept.
#[derive(Clone)]
pub struct UserToken {
    token: String,
    expires_at: i64,
    /// Whether it was made to skip confirmations (`narrow.skip_confirmation`).
    pub skips: bool,
    /// Whether it was asked to: one the server made without (the app's token may
    /// not) is the one kept for the asking all the same, not made again each call.
    asked_to_skip: bool,
}

// A token is a key: it is not printed.
impl std::fmt::Debug for UserToken {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("UserToken").field("token", &"<hidden>").field("expires_at", &self.expires_at).field("skips", &self.skips).finish()
    }
}

#[derive(Default)]
struct Slot {
    held: Option<UserToken>,
    /// The server and the app's token the kept one was made with: another
    /// address or another app token is another server's, and gets none of it.
    made_with: Option<ChatServer>,
}

impl Slot {
    fn fit(&self, app: &ChatServer, skips: bool, now: i64) -> Option<&UserToken> {
        let same = self.made_with.as_ref().is_some_and(|made_with| made_with.same_line(app));
        self.held.as_ref().filter(|held| same && held.asked_to_skip == skips && held.expires_at - now > RENEW_BEFORE_SECONDS)
    }
}

/// A slot, held by whoever is making its token.
type SharedSlot = Arc<tokio::sync::Mutex<Slot>>;

/// The short tokens made for the users, one slot a user and a width. In the chat's state.
#[derive(Default)]
pub struct UserTokens {
    /// By user and by whether the token is asked to skip confirmations: a user
    /// whose width changes back and forth keeps one token of each, and makes none anew.
    slots: parking_lot::Mutex<HashMap<(String, bool), SharedSlot>>,
}

impl UserTokens {
    fn slot(&self, end_user: &str, skips: bool) -> SharedSlot {
        let mut slots = self.slots.lock();
        if slots.len() > PRUNE_ABOVE {
            let now = crate::common::util::unix_now_secs_i64();
            // A slot someone holds is in use; one whose token ended holds nothing.
            slots.retain(|_, slot| slot.try_lock().map(|slot| slot.held.as_ref().is_some_and(|held| held.expires_at > now)).unwrap_or(true));
        }
        slots.entry((end_user.to_string(), skips)).or_default().clone()
    }

    /// The user's token: the one kept while it has time left, else a new one. The
    /// look and the making are one step under the user's slot: of the calls that
    /// wait on it, the first makes the new one and the others take that.
    pub async fn get(&self, app: &ChatServer, end_user: &str, skips: bool) -> Result<UserToken> {
        let slot = self.slot(end_user, skips);
        let mut slot = slot.lock().await;
        let now = crate::common::util::unix_now_secs_i64();
        if let Some(held) = slot.fit(app, skips, now) {
            return Ok(held.clone());
        }
        make(app, end_user, skips, &mut slot).await
    }

    /// A new token in place of `refused`, which the server would not take (401: it
    /// ended, was revoked, or its key was replaced). Calls refused under the same
    /// token at once make one new token between them; one refused under a token
    /// that is no longer the one kept gets the one kept now.
    pub async fn renew(&self, app: &ChatServer, end_user: &str, skips: bool, refused: &str) -> Result<UserToken> {
        let slot = self.slot(end_user, skips);
        let mut slot = slot.lock().await;
        let now = crate::common::util::unix_now_secs_i64();
        if let Some(held) = slot.fit(app, skips, now).filter(|held| held.token != refused) {
            return Ok(held.clone());
        }
        slot.held = None;
        make(app, end_user, skips, &mut slot).await
    }

    /// The user's token is kept here no longer (the other users' are).
    pub fn forget(&self, end_user: &str) {
        self.slots.lock().retain(|(user, _), _| user != end_user);
    }

    #[cfg(test)]
    fn users(&self) -> usize {
        self.slots.lock().len()
    }
}

/// Makes the user's token and keeps it in the slot. The one it replaces is left
/// to its end: a turn that was started under it goes on.
async fn make(app: &ChatServer, end_user: &str, skips: bool, slot: &mut Slot) -> Result<UserToken> {
    slot.held = None;
    slot.made_with = None;
    let asked_to_skip = skips;
    let (made, skips) = match app.create_session_token(end_user, skips).await {
        Ok(made) => (made, skips),
        // The app's token may not skip confirmations (any more): the user's is
        // made without, and the turn asks. It is never made wider to get it.
        Err(error) if skips && error.code() == Some("narrowing_widens") => (app.create_session_token(end_user, false).await?, false),
        Err(error) => return Err(error),
    };
    // A token the server says is another user's is not used for this one.
    if made.end_user.trim() != end_user.trim() || made.token.trim().is_empty() {
        return Err(Error::Unreadable("the short token is not the user's".to_string()));
    }
    let token = UserToken { token: made.token, expires_at: made.expires_at, skips, asked_to_skip };
    slot.held = Some(token.clone());
    slot.made_with = Some(app.clone());
    Ok(token)
}

impl ChatServer {
    /// `POST /v1/session-tokens` (the app's token only): a token for `end_user`
    /// alone, which skips confirmations only when that is written
    /// (`narrow.skip_confirmation`: not written is `false` at the server, and it is
    /// written either way so the width is this app's choice).
    async fn create_session_token(&self, end_user: &str, skips: bool) -> Result<Made> {
        let body = json!({"end_user": end_user, "ttl_seconds": TTL_SECONDS, "narrow": {"skip_confirmation": skips}});
        self.call(self.request(Method::POST, "/v1/session-tokens").json(&body), CONTROL_TIMEOUT).await
    }

    /// `DELETE /v1/session-tokens?end_user=`: every short token of the user (the
    /// user's running turns stop before their next step). How many it revoked.
    pub async fn revoke_session_tokens(&self, end_user: &str) -> Result<u64> {
        let answer: serde_json::Value = self.call(self.request(Method::DELETE, &format!("/v1/session-tokens?end_user={}", encode_name(end_user))), CONTROL_TIMEOUT).await?;
        Ok(answer.get("revoked").and_then(serde_json::Value::as_u64).unwrap_or(0))
    }
}

/// A user's line to the chat server: every call of it is made under the user's
/// short token, and names no one else.
#[derive(Clone)]
pub struct UserLine {
    app: ChatServer,
    tokens: Arc<UserTokens>,
    end_user: String,
    /// Whether the user's token is asked to skip confirmations (the app's token
    /// said it may, the last time it was asked).
    wants_skip: bool,
}

impl std::fmt::Debug for UserLine {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("UserLine").field("origin", &self.app.origin()).field("end_user", &self.end_user).finish()
    }
}

impl UserLine {
    pub fn new(app: ChatServer, tokens: Arc<UserTokens>, end_user: &str, wants_skip: bool) -> Self {
        Self { app, tokens, end_user: end_user.to_string(), wants_skip }
    }

    /// The user, as the chat server knows them.
    pub fn end_user(&self) -> &str {
        &self.end_user
    }

    /// Whether the user's token skips confirmations: what a turn may ask for
    /// (`approval_mode: full`, `always_allow`). Makes the token when none is kept.
    pub async fn skips(&self) -> Result<bool> {
        Ok(self.tokens.get(&self.app, &self.end_user, self.wants_skip).await?.skips)
    }

    /// A call for the user, under the user's token. A token the server no longer
    /// takes (401) is made anew, once, and the call made once more under it;
    /// refused again, the refusal is the answer. A turn that runs past its token's
    /// end is followed, answered and stopped under the new one (the holder is the
    /// same user).
    pub async fn call<T, F, Fut>(&self, call: F) -> Result<T>
    where
        F: Fn(ChatServer) -> Fut,
        Fut: Future<Output = Result<T>>,
    {
        let held = self.tokens.get(&self.app, &self.end_user, self.wants_skip).await?;
        match call(self.app.under(&held.token)).await {
            Err(error) if error.is_invalid_token() => {
                let again = self.tokens.renew(&self.app, &self.end_user, self.wants_skip, &held.token).await?;
                call(self.app.under(&again.token)).await
            }
            other => other,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::extract::{Path, Query, State};
    use axum::http::{HeaderMap, StatusCode};
    use axum::response::{IntoResponse, Response};
    use axum::Json;
    use parking_lot::Mutex;
    use serde_json::Value;
    use std::time::Duration;

    const APP: &str = "aic_TOKENSTESTaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    #[derive(Default)]
    struct Fake {
        /// (the bearer, the body) of each making.
        made: Vec<(String, Value)>,
        /// The short tokens the server no longer takes.
        dead: Vec<String>,
        revoked: Vec<String>,
        revoked_users: Vec<String>,
        /// How long a making takes.
        slow: Duration,
        /// The app's token may not skip confirmations.
        no_skip: bool,
        /// The user the server says a made token is for, when it lies.
        says_user: Option<String>,
        /// How long the tokens it makes live.
        ttl: i64,
        /// The bearer of each call under a short token.
        calls: Vec<String>,
        /// The user holds as many tokens as the server lets.
        full: bool,
    }

    type Shared = Arc<Mutex<Fake>>;

    fn error(status: u16, code: &str) -> Response {
        (StatusCode::from_u16(status).unwrap(), Json(json!({"type": "error", "error": {"code": code, "message": code}}))).into_response()
    }

    fn bearer(headers: &HeaderMap) -> String {
        headers.get("authorization").and_then(|value| value.to_str().ok()).unwrap_or_default().trim_start_matches("Bearer ").to_string()
    }

    async fn make_route(State(fake): State<Shared>, headers: HeaderMap, Json(body): Json<Value>) -> Response {
        let slow = fake.lock().slow;
        tokio::time::sleep(slow).await;
        let mut fake = fake.lock();
        if bearer(&headers) != APP {
            return error(403, "session_token_not_allowed");
        }
        fake.made.push((bearer(&headers), body.clone()));
        if fake.full {
            return error(429, "too_many_session_tokens");
        }
        if fake.no_skip && body["narrow"]["skip_confirmation"] == true {
            return error(400, "narrowing_widens");
        }
        let n = fake.made.len();
        let end_user = body["end_user"].as_str().unwrap_or_default().to_string();
        let expires = crate::common::util::unix_now_secs_i64() + fake.ttl;
        Json(json!({"token": format!("aics_1.{end_user}.{n}"), "id": format!("st_{n}"), "end_user": fake.says_user.clone().unwrap_or(end_user), "expires_at": expires, "ttl_seconds": fake.ttl})).into_response()
    }

    async fn revoke_route(State(fake): State<Shared>, Path(id): Path<String>) -> Response {
        fake.lock().revoked.push(id);
        Json(json!({"revoked": 1})).into_response()
    }

    async fn revoke_user_route(State(fake): State<Shared>, Query(query): Query<HashMap<String, String>>) -> Response {
        fake.lock().revoked_users.push(query.get("end_user").cloned().unwrap_or_default());
        Json(json!({"revoked": 2})).into_response()
    }

    async fn use_route(State(fake): State<Shared>, headers: HeaderMap) -> Response {
        let token = bearer(&headers);
        let mut fake = fake.lock();
        fake.calls.push(token.clone());
        if fake.dead.contains(&token) || !token.starts_with("aics_") {
            return error(401, "invalid_token");
        }
        Json(json!({"token": token})).into_response()
    }

    async fn server() -> (ChatServer, Shared) {
        let fake: Shared = Arc::new(Mutex::new(Fake { ttl: 1_800, ..Default::default() }));
        let app = axum::Router::new()
            .route("/v1/session-tokens", axum::routing::post(make_route).delete(revoke_user_route))
            .route("/v1/session-tokens/:id", axum::routing::delete(revoke_route))
            .route("/v1/use", axum::routing::get(use_route))
            .with_state(fake.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (ChatServer::of(&reqwest::Client::new(), &url, APP).unwrap(), fake)
    }

    /// Who the server heard a call from.
    async fn who(client: ChatServer) -> Result<String> {
        let answer: Value = client.call(client.request(Method::GET, "/v1/use"), CONTROL_TIMEOUT).await?;
        Ok(answer["token"].as_str().unwrap_or_default().to_string())
    }

    /// A user's token is made once and used while it has time left; it is made
    /// for that user, by the app's token, with its width written.
    #[tokio::test]
    async fn a_users_token_is_made_once_and_names_the_user() {
        let (app, fake) = server().await;
        let tokens = Arc::new(UserTokens::default());
        let line = UserLine::new(app.clone(), tokens.clone(), "12000", false);
        assert_eq!(line.call(who).await.unwrap(), "aics_1.12000.1");
        assert_eq!(line.call(who).await.unwrap(), "aics_1.12000.1", "kept");
        let other = UserLine::new(app, tokens, "12001", false);
        assert_eq!(other.call(who).await.unwrap(), "aics_1.12001.2", "another user's is another token");
        let fake = fake.lock();
        assert_eq!(fake.made.len(), 2);
        assert_eq!(fake.made[0], (APP.to_string(), json!({"end_user": "12000", "ttl_seconds": 1800, "narrow": {"skip_confirmation": false}})));
        assert!(fake.calls.iter().all(|token| token.starts_with("aics_")), "the app's own token is used for the making alone: {:?}", fake.calls);
    }

    /// Calls that need a token at once make one between them, not one each.
    #[tokio::test]
    async fn calls_at_once_make_one_token_between_them() {
        let (app, fake) = server().await;
        fake.lock().slow = Duration::from_millis(80);
        let line = UserLine::new(app, Arc::new(UserTokens::default()), "12000", false);
        let all = futures::future::join_all((0..12).map(|_| line.call(who))).await;
        assert!(all.iter().all(|token| token.as_deref() == Ok("aics_1.12000.1")), "{all:?}");
        assert_eq!(fake.lock().made.len(), 1);
    }

    /// A token the server stops taking is made anew, once for all the calls it
    /// was refused to, and each of them is made again under the new one.
    #[tokio::test]
    async fn a_refused_token_is_made_anew_once_for_the_calls_refused_together() {
        let (app, fake) = server().await;
        let line = UserLine::new(app, Arc::new(UserTokens::default()), "12000", false);
        assert_eq!(line.call(who).await.unwrap(), "aics_1.12000.1");
        {
            let mut fake = fake.lock();
            fake.dead.push("aics_1.12000.1".to_string());
            fake.slow = Duration::from_millis(80);
        }
        let all = futures::future::join_all((0..8).map(|_| line.call(who))).await;
        assert!(all.iter().all(|token| token.as_deref() == Ok("aics_1.12000.2")), "{all:?}");
        assert_eq!(fake.lock().made.len(), 2, "one new token for the eight refusals");
        assert!(fake.lock().revoked.is_empty(), "a token the server refused is not one to revoke");
    }

    /// A token refused again under the new one is the answer: it is not made
    /// over and over.
    #[tokio::test]
    async fn a_token_refused_twice_is_the_answer() {
        let (app, fake) = server().await;
        fake.lock().dead.extend(["aics_1.12000.1".to_string(), "aics_1.12000.2".to_string()]);
        let line = UserLine::new(app, Arc::new(UserTokens::default()), "12000", false);
        assert!(line.call(who).await.unwrap_err().is_invalid_token());
        assert_eq!(fake.lock().made.len(), 2);
    }

    /// A token with little time left is made anew before it is used, and the one
    /// it replaces is not revoked: a turn that was started under it is still its
    /// holder's, and goes on to its end.
    #[tokio::test]
    async fn a_token_near_its_end_is_made_anew_and_the_old_one_is_left_alone() {
        let (app, fake) = server().await;
        fake.lock().ttl = RENEW_BEFORE_SECONDS - 5;
        let line = UserLine::new(app, Arc::new(UserTokens::default()), "12000", false);
        for n in 1..=6 {
            assert_eq!(line.call(who).await.unwrap(), format!("aics_1.12000.{n}"));
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(fake.lock().revoked.is_empty() && fake.lock().revoked_users.is_empty(), "six makings, no revocation");
    }

    /// Past the chat server's bound on a user's tokens the making is refused,
    /// and the refusal is the answer (nothing is revoked to make room).
    #[tokio::test]
    async fn past_the_bound_on_a_users_tokens_the_refusal_is_the_answer() {
        let (app, fake) = server().await;
        fake.lock().full = true;
        let line = UserLine::new(app, Arc::new(UserTokens::default()), "12000", false);
        assert_eq!(line.call(who).await.unwrap_err().code(), Some("too_many_session_tokens"));
        assert!(fake.lock().revoked.is_empty() && fake.lock().revoked_users.is_empty());
    }

    /// Forgetting one user's token leaves the others'.
    #[tokio::test]
    async fn forgetting_a_user_leaves_the_others() {
        let (app, fake) = server().await;
        let tokens = Arc::new(UserTokens::default());
        let (a, b) = (UserLine::new(app.clone(), tokens.clone(), "a", false), UserLine::new(app, tokens.clone(), "b", false));
        a.call(who).await.unwrap();
        b.call(who).await.unwrap();
        tokens.forget("a");
        assert_eq!(tokens.users(), 1);
        assert_eq!(b.call(who).await.unwrap(), "aics_1.b.2", "b's is kept");
        assert_eq!(a.call(who).await.unwrap(), "aics_1.a.3", "a's is made anew");
        assert_eq!(fake.lock().made.len(), 3);
    }

    /// The width is written, and only as wide as the app's token: a token asked
    /// to skip confirmations on an app token that may not is made without, and
    /// says so; it is never used as if it skipped.
    #[tokio::test]
    async fn a_token_skips_confirmations_only_when_the_apps_may() {
        let (app, fake) = server().await;
        let tokens = Arc::new(UserTokens::default());
        let wide = UserLine::new(app.clone(), tokens.clone(), "12000", true);
        assert!(wide.skips().await.unwrap());
        assert_eq!(fake.lock().made[0].1["narrow"], json!({"skip_confirmation": true}));

        // Asked for the narrow one now: another token. The wide one is left as it
        // is (a turn started under it goes on), and is the one used when the wide
        // one is asked for again: going back and forth makes two tokens, not six.
        let narrow = UserLine::new(app.clone(), tokens.clone(), "12000", false);
        assert!(!narrow.skips().await.unwrap());
        for _ in 0..3 {
            assert_eq!(wide.call(who).await.unwrap(), "aics_1.12000.1");
            assert_eq!(narrow.call(who).await.unwrap(), "aics_1.12000.2");
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(fake.lock().made.len(), 2);
        assert!(fake.lock().revoked.is_empty() && fake.lock().revoked_users.is_empty(), "a replaced token is never revoked");

        fake.lock().no_skip = true;
        let refused = UserLine::new(app, Arc::new(UserTokens::default()), "12001", true);
        assert!(!refused.skips().await.unwrap(), "made without");
        assert_eq!(refused.call(who).await.unwrap(), "aics_1.12001.4", "and kept: it is not asked for again at each call");
        let fake = fake.lock();
        assert_eq!(fake.made.len(), 4);
        let last: Vec<&Value> = fake.made.iter().rev().take(2).map(|(_, body)| &body["narrow"]["skip_confirmation"]).collect();
        assert_eq!(last, [&json!(false), &json!(true)]);
    }

    /// A token the server says is someone else's is not used.
    #[tokio::test]
    async fn a_token_for_another_user_is_not_used() {
        let (app, fake) = server().await;
        fake.lock().says_user = Some("12001".to_string());
        let line = UserLine::new(app, Arc::new(UserTokens::default()), "12000", false);
        assert!(matches!(line.call(who).await, Err(Error::Unreadable(_))));
        assert!(fake.lock().calls.is_empty(), "nothing was asked under it");
    }

    /// A token made with one server and app token is not sent to another.
    #[tokio::test]
    async fn a_token_of_one_server_is_not_sent_to_another() {
        let (first, _) = server().await;
        let (second, second_fake) = server().await;
        let tokens = Arc::new(UserTokens::default());
        assert_eq!(UserLine::new(first, tokens.clone(), "12000", false).call(who).await.unwrap(), "aics_1.12000.1");
        assert_eq!(UserLine::new(second, tokens, "12000", false).call(who).await.unwrap(), "aics_1.12000.1", "the second server's own first token");
        let second_fake = second_fake.lock();
        assert_eq!((second_fake.made.len(), second_fake.calls.len()), (1, 1), "made there before anything was asked there");
        assert!(second_fake.revoked.is_empty(), "the first server's token is not named to the second");
    }

    #[tokio::test]
    async fn every_token_of_a_user_is_revoked_by_name() {
        let (app, fake) = server().await;
        assert_eq!(app.revoke_session_tokens("a b+c").await.unwrap(), 2);
        assert_eq!(fake.lock().revoked_users, ["a b+c"], "`+` is a plus, a space is %20");
    }

    #[test]
    fn a_token_is_not_printed() {
        let token = UserToken { token: "aics_1.SECRET.sig".into(), expires_at: 5, skips: false, asked_to_skip: false };
        assert!(!format!("{token:?}").contains("SECRET"));
    }
}
