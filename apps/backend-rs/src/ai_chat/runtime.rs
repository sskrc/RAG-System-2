use super::*;

/// What a turn was started under, and so what has to go on holding for it to
/// go on: a session, or no sign-in at all while authentication was off.
#[derive(Clone)]
pub(crate) enum TurnBinding {
    Session(crate::services::sessions::SessionBinding),
    NoAuth(crate::common::no_auth::NoAuthBinding),
}

/// Whether the session a turn was started from is still one.
pub(super) type SessionAlive = Arc<dyn Fn() -> bool + Send + Sync>;

/// What holds a turn to the session it was started from: a task that stops it
/// as soon as the session ends (a logout announces itself, an expiry is seen
/// at the next look), and the look the loop takes itself before every step and
/// tool. A turn started with no sign-in (the no-auth mode) is held the same
/// way to authentication staying off: it runs as the operator, which stops
/// being what a request with no credentials is once authentication is on
/// (security-review-fixes-2026-10-12.md SE-30).
pub(super) fn bind_turn_to_session(
    state: &ServerChat,
    stop: &tokio_util::sync::CancellationToken,
    binding: Option<TurnBinding>,
) -> (Option<tokio::task::JoinHandle<()>>, Option<SessionAlive>) {
    match binding {
        None => (None, None),
        Some(TurnBinding::Session(binding)) => {
            let watcher = {
                let (app, stop, binding) = (Arc::new(state.app.clone()), stop.clone(), binding.clone());
                tokio::spawn(async move {
                    crate::services::sessions::session_ended(app, binding).await;
                    stop.cancel();
                })
            };
            let state = state.clone();
            let alive: SessionAlive = Arc::new(move || binding.still_holds(&state.app));
            (Some(watcher), Some(alive))
        }
        Some(TurnBinding::NoAuth(binding)) => {
            let auth = state.app.admins.auth().clone();
            let watcher = {
                let (stop, news, auth) = (stop.clone(), state.app.session_news.clone(), auth.clone());
                tokio::spawn(async move {
                    crate::services::sessions::no_auth_ended(news, auth, binding).await;
                    stop.cancel();
                })
            };
            let alive: SessionAlive = Arc::new(move || auth.holds(&binding));
            (Some(watcher), Some(alive))
        }
    }
}

pub(super) async fn with_sse_stream(
    state: ServerChat,
    uid: u32,
    request: ChatRequest,
    accept_language: Option<String>,
    turn_guard: SessionTurnGuard,
    binding: Option<TurnBinding>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let (tx, rx) = mpsc::channel::<Value>(128);
    // A turn written into a conversation is relayed, so a reader who leaves
    // and comes back can join it where it is (live_turns.rs).
    let loop_tx = match request
        .session_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
    {
        Some(session_id) => relay_turn(&state.chat.live_turns, session_id, tx),
        None => tx,
    };
    tokio::spawn(async move {
        // The turn goes on after its reader has gone, but not after the session
        // it was started from: a logout, a forced logout and a user who left
        // the directory all end it. Before each step and tool the loop looks at
        // the session itself (`session_alive`); this wakes it at once, and
        // stops a tool that is already running (SD-42).
        let stop = turn_guard.stop_token();
        let (watcher, session_alive) = bind_turn_to_session(&state, &stop, binding);
        let control = super::chat_turn::Control { stop: stop.clone(), alive: session_alive.clone(), steer: turn_guard.steer_relay() };
        super::chat_turn::run(state, uid, request, accept_language, loop_tx, control).await;
        if let Some(watcher) = watcher {
            watcher.abort();
        }
        drop(turn_guard);
    });
    let stream = ReceiverStream::new(rx).map(|value| Ok::<Event, Infallible>(sse_event(value)));
    Sse::new(stream)
}

/// Why a chat turn was not started.
#[derive(Debug)]
pub(crate) enum TurnRefusal {
    /// The conversation is not the caller's (or does not exist).
    SessionNotFound,
    /// The conversation is already answering (PA-194), or the chat or the
    /// user is running as many turns as the settings allow.
    Busy(TurnBusy),
    /// What the request carries is past what a request or the user may.
    Attachments(AttachmentRefusal),
    /// The message the request edits is no message of the user's on the
    /// conversation's line (chat-message-edit-branch-2026-11-30.md).
    EditNotFound,
    Store(String),
}

impl TurnBinding {
    /// What the request's middleware found: a session, or no sign-in while
    /// authentication is off (never both).
    pub(crate) fn of(
        session: Option<crate::services::sessions::SessionBinding>,
        no_auth: Option<crate::common::no_auth::NoAuthBinding>,
    ) -> Option<Self> {
        match (session, no_auth) {
            (Some(session), _) => Some(Self::Session(session)),
            (None, Some(no_auth)) => Some(Self::NoAuth(no_auth)),
            (None, None) => None,
        }
    }
}

/// Start a turn in a conversation of `uid`'s, streamed as SSE.
pub(crate) async fn start_turn(
    state: ServerChat,
    uid: u32,
    mut request: ChatRequest,
    accept_language: Option<String>,
    binding: Option<TurnBinding>,
) -> Result<Sse<impl Stream<Item = Result<Event, Infallible>>>, TurnRefusal> {
    // The conversation has to be the caller's before anything is keyed by its
    // id. The one-turn lock and the relay used to come first, so whoever knew
    // the id could hold someone's conversation at 409 and stream their own
    // turn into what its owner follows (security-review-fixes-2026-10-06.md SR-64).
    if let Some(session_id) = request
        .session_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
    {
        match state.app.ai_chat_store.get_session(session_id, uid) {
            Ok(Some(_)) => {}
            Ok(None) => return Err(TurnRefusal::SessionNotFound),
            Err(error) => return Err(TurnRefusal::Store(error.to_string())),
        }
    }
    // A new version of a message of the user's: found on the line, and its
    // files sent again with it (chat-message-edit-branch-2026-11-30.md).
    if let Some(edit_of) = request.edit_of.clone().map(|id| id.trim().to_string()).filter(|id| !id.is_empty()) {
        let session_id = request.session_id.as_deref().map(str::trim).filter(|id| !id.is_empty()).ok_or(TurnRefusal::EditNotFound)?.to_string();
        let (seq, files) = super::versions::edited_message(&state, uid, &session_id, &edit_of)
            .await
            .map_err(TurnRefusal::Store)?
            .ok_or(TurnRefusal::EditNotFound)?;
        request.edit_seq = Some(seq);
        request.edit_of = Some(edit_of);
        // The bubble edits the words: the files are the message's own.
        if request.attachments.is_empty() {
            request.attachments = files;
        }
    } else {
        request.edit_of = None;
    }
    // Held to what a request and a user may carry before a turn is made of it.
    check_request_attachments(&state, uid, &request).await.map_err(TurnRefusal::Attachments)?;
    let limits = TurnLimits::of(&state.settings.current());
    let turn_guard = SessionTurnGuard::acquire_within(&state.chat.active_turns, request.session_id.as_deref(), uid, limits)
        .map_err(TurnRefusal::Busy)?;
    Ok(with_sse_stream(state, uid, request, accept_language, turn_guard, binding).await)
}

/// Why an approved operation was not run.
#[derive(Debug)]
pub(crate) enum OperationRefusal {
    /// The turn registry could not hold it.
    Unavailable,
    /// It is not one of `uid`'s waiting for approval (or was already taken).
    NotPending(String),
    /// It ran and failed; it is put back for another approval.
    Failed(String),
}

/// Run an operation `uid` approved, from its stored form (the client's copy
/// only names it), as a chat turn held to the session.
///
/// A card of our own tools (the files') runs here, as it always did, and what
/// it did is the click's answer. A card of the chat server's own tools runs when
/// the decision reaches the chat server (the follow-up turn), so the click only
/// says it was approved. Either way the card is kept for that decision
/// (`chat_cards`).
pub(crate) async fn run_operation(
    state: ServerChat,
    uid: u32,
    payload: ExecuteOperationRequest,
    binding: Option<TurnBinding>,
) -> Result<Value, OperationRefusal> {
    // A run of ours is held to the session as a chat turn is: listed under the
    // user (a forced logout and a user who left reach it) and ended by the
    // session's end (security-review-fixes-2026-10-12.md SE-31).
    // クライアントが送ってきた operation は operation_id の参照としてのみ使い、
    // 実行内容はサーバー側に登録済みのものを使う(改変防止)。
    let operation_id = field_str(&payload.operation, "operation_id")
        .unwrap_or("")
        .to_string();
    // Listed under the card too, so its run has a stop of its own
    // (`stop_operation`); the same card is not run twice at once.
    let turn_guard = if operation_id.trim().is_empty() {
        SessionTurnGuard::acquire(&state.chat.active_turns, None, uid).ok_or(OperationRefusal::Unavailable)?
    } else {
        SessionTurnGuard::acquire_operation(&state.chat.active_turns, &operation_id, uid)
            .ok_or_else(|| OperationRefusal::NotPending("the operation is already running".to_string()))?
    };
    let (record, session) = match super::chat_cards::take(&state, uid, &operation_id) {
        Ok(taken) => taken,
        Err(error) => return Err(OperationRefusal::NotPending(error)),
    };
    // On its own task: a reload or a closed tab drops this request, and with
    // it the operation was cut off half way and never put back — it had
    // already been taken out (PA-252).
    let task_state = state.clone();
    let outcome = tokio::spawn(async move {
        let stop = turn_guard.stop_token();
        let (watcher, _) = bind_turn_to_session(&task_state, &stop, binding);
        let result = match &record.host {
            Some(host) => super::chat_cards::run_own(&task_state, uid, session.as_deref(), host).await.map_err(|error| error.message),
            None => Ok(json!({"status": "approved", "deferred": true, "context": ""})),
        };
        if let Some(watcher) = watcher {
            watcher.abort();
        }
        drop(turn_guard);
        // The card in the conversation's record, for a reload or another tab:
        // it waited there for a click that had already been made.
        match &result {
            Ok(outcome) => {
                super::chat_cards::keep(&task_state, uid, session.as_deref(), &record);
                record_card_outcome(&task_state, session.as_deref(), &operation_id, CardOutcome::Executed(outcome));
            }
            Err(error) => {
                // 実行失敗時は登録を戻し、ユーザーが原因解消後に再承認できるようにする
                let error = shown_error(error);
                task_state.chat.failed_clicks.record(uid, &operation_id, error.clone());
                record_card_outcome(&task_state, session.as_deref(), &operation_id, CardOutcome::Failed(&error));
                super::chat_cards::keep(&task_state, uid, session.as_deref(), &record);
            }
        }
        result
    })
    .await
    .unwrap_or_else(|error| Err(format!("the operation stopped: {error}")));
    outcome.map_err(|error| OperationRefusal::Failed(shown_error(&error)))
}

#[cfg(test)]
mod session_end_tests {
    use super::*;

    /// SD-42: logging a user out everywhere stops the turns that run as them,
    /// the one of a conversation and one with none.
    #[test]
    fn logging_a_user_out_everywhere_stops_their_turns() {
        let api = crate::api::test_support::test_state();
        let state = api.chat_context();
        let uid = 987_010;
        let in_conversation = SessionTurnGuard::acquire(&state.chat.active_turns, Some("session-of-987010"), uid).unwrap();
        let without = SessionTurnGuard::acquire(&state.chat.active_turns, None, uid).unwrap();
        let other = SessionTurnGuard::acquire(&state.chat.active_turns, Some("session-of-987011"), uid + 1).unwrap();
        crate::api::auth::end_sessions_of(&api, uid).unwrap();
        assert!(in_conversation.stop_token().is_cancelled());
        assert!(without.stop_token().is_cancelled());
        assert!(!other.stop_token().is_cancelled());
    }
}

#[cfg(test)]
mod session_hold_tests {
    use super::*;

    /// What a call of the caller's tool looks at before it runs
    /// (`chat_turn::spawn_call`) is the sign-in the turn was started from
    /// (`bind_turn_to_session`), and not the stream: a turn whose reader has
    /// gone (a reload, a dropped connection, a reader who comes back by
    /// `stream?after=`) goes on, and only the end of the sign-in stops it.
    #[tokio::test]
    async fn the_turn_is_held_by_the_sign_in_and_not_by_the_stream() {
        let state = crate::api::test_support::test_chat();
        let auth = state.app.admins.auth().clone();
        // A deployment with no sign-in: the turn runs as the operator.
        auth.set_disabled(true);
        let stop = tokio_util::sync::CancellationToken::new();
        let (watcher, alive) = bind_turn_to_session(&state, &stop, Some(TurnBinding::NoAuth(auth.binding())));
        let alive = alive.expect("a turn with a binding is looked at");
        // No reader of a stream is registered for the turn at all: it is held.
        assert!(alive(), "nothing about the stream is looked at");
        assert!(!stop.is_cancelled());
        // The sign-in ending is what ends it.
        auth.set_disabled(false);
        assert!(!alive(), "the no-sign-in mode is over: the turn that ran as the operator is not held");
        if let Some(watcher) = watcher {
            watcher.abort();
        }
    }
}

#[cfg(test)]
mod session_owner_tests {
    use super::*;

    /// security-review-fixes-2026-10-06.md SR-64: a turn sent into someone else's
    /// conversation is refused before the lock and the relay are taken, so
    /// the owner's next turn and their follow are untouched.
    #[tokio::test]
    async fn a_turn_for_someone_elses_conversation_takes_nothing() {
        let state = crate::api::test_support::test_chat();
        let session = state.app.ai_chat_store.create_session(1000, None, None).unwrap();
        let request = ChatRequest {
            text: "hello".to_string(),
            session_id: Some(session.id.clone()),
            ..Default::default()
        };
        let refused = start_turn(state.clone(), 2000, request, None, None).await.err();
        assert!(matches!(refused, Some(TurnRefusal::SessionNotFound)));
        assert_eq!(turn_has_reader(&state.chat.live_turns, &session.id), None, "no relay was registered");
        assert!(
            SessionTurnGuard::acquire(&state.chat.active_turns, Some(&session.id), 1000).is_some(),
            "the owner's conversation is not locked"
        );
        // An id that is nobody's is refused the same way.
        let request = ChatRequest {
            text: "hello".to_string(),
            session_id: Some("no-such-session".to_string()),
            ..Default::default()
        };
        let refused = start_turn(state.clone(), 1000, request, None, None).await.err();
        assert!(matches!(refused, Some(TurnRefusal::SessionNotFound)));
    }
}

#[cfg(test)]
mod turn_limit_tests {
    use super::*;

    /// A turn past the limits is refused before anything is written, with a
    /// code the page turns into its words, 429 and a time to wait; the
    /// limits are the settings' (ai-router-2026-11-01.md A3).
    #[tokio::test]
    async fn a_turn_past_the_limits_is_refused_with_chat_busy() {
        let api = crate::api::test_support::test_state();
        let state = api.chat_context();
        let mut config = state.app.settings.stored();
        config.ai_chat_max_turns = Some(2);
        config.ai_chat_max_turns_per_user = Some(1);
        state.app.settings.save(&config).unwrap();

        let limits = TurnLimits::of(&state.settings.current());
        let _mine = SessionTurnGuard::acquire_within(&state.chat.active_turns, None, 1000, limits).unwrap();
        let refused = |uid: u32| {
            let (api, request) = (api.clone(), ChatRequest { text: "hi".to_string(), ..Default::default() });
            async move {
                crate::api::ai_chat::chat(
                    crate::api::util::AuthUid(uid),
                    axum::http::HeaderMap::new(),
                    axum::extract::State(api),
                    None,
                    None,
                    axum::Json(request),
                )
                .await
            }
        };
        let response = refused(1000).await;
        assert_eq!(response.status(), axum::http::StatusCode::TOO_MANY_REQUESTS, "one user's second turn");
        assert_eq!(response.headers().get(axum::http::header::RETRY_AFTER).and_then(|value| value.to_str().ok()), Some("5"));
        let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let json: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["error"], "chat_busy");

        let _other = SessionTurnGuard::acquire_within(&state.chat.active_turns, None, 1001, limits).unwrap();
        assert_eq!(refused(1002).await.status(), axum::http::StatusCode::TOO_MANY_REQUESTS, "the chat's own limit, for a user with none");
        drop(_other);
        // Once a turn ends its place is free.
        assert!(SessionTurnGuard::acquire_within(&state.chat.active_turns, None, 1002, limits).is_ok());
    }
}
