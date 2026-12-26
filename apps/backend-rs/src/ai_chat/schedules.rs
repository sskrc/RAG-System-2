//! The chat's schedules (chat-design-memory-schedule-2026-11-23.md S1): at
//! the times the user set, the server sends the schedule's request in its own
//! conversation as its owner, with nobody at the screen, and marks the
//! conversation unread.
//!
//! - When it runs next is counted in the schedule's time zone, summer time
//!   and all (a local time the clocks skip is taken an hour later; one they
//!   pass twice, the first time).
//! - A run is its owner's, with no session behind it: it runs only while the
//!   directory still has the owner and the sign-in mode is the one it was
//!   made under; otherwise the schedule is turned off and says why.
//! - A run is unattended (schedule-unattended-access-2026-11-28.md, which
//!   reverses S1's "never full access"): every card runs without a click but
//!   those that write, delete or move files outside the folders the owner let
//!   (`writable_places`, `/` is all), which wait in the conversation for the
//!   owner. No questions and no browser (there is no tab). With the admin's
//!   switch of skipping clicks off, every card waits, as before.
//! - A schedule that may write is made by its owner: the model's
//!   `schedule_create` with places is a card only the owner's click runs.
//! - The model makes one with `schedule_create` (a card: the user approves
//!   it), lists them with `schedule_list`, changes one with `schedule_update`
//!   (a card that shows what changes) and removes one with `schedule_delete`
//!   (a card). A run is the schedule's model, one of the chat's model menu
//!   (schedule-edit-model-phone-2026-11-29.md).

use super::*;
use crate::stores::ai_chat_store::{MessageRole, MessageStatus, ScheduleRefused, ScheduleRow, MAX_SCHEDULES_PER_USER};
use ai_host_contract::chat_api::{ChatSchedule, ChatScheduleInput};
use ai_host_contract::contract::{HostApproval, HostPhase, HostToolCall, HostToolOutcome, HostToolSpec};
use ai_host_contract::schema::object_schema;
use chrono::{DateTime, Datelike, Duration as Span, LocalResult, NaiveDate, NaiveDateTime, NaiveTime, TimeZone, Utc};
use chrono_tz::Tz;

/// How often the due schedules are looked for.
const LOOK_EVERY: Duration = Duration::from_secs(20);

/// What a schedule repeats on, as it is checked.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Repeat {
    Once { at: NaiveDateTime },
    Daily { time: NaiveTime },
    /// Bit 0 Monday … bit 6 Sunday.
    Weekly { time: NaiveTime, days: u8 },
    Hourly { every: u32 },
}

/// `local` in `zone`: a time the clocks skip is taken an hour later; one they
/// pass twice, the first time.
fn at_local(zone: Tz, local: NaiveDateTime) -> Option<DateTime<Utc>> {
    match zone.from_local_datetime(&local) {
        LocalResult::Single(at) | LocalResult::Ambiguous(at, _) => Some(at.with_timezone(&Utc)),
        LocalResult::None => match zone.from_local_datetime(&(local + Span::hours(1))) {
            LocalResult::Single(at) | LocalResult::Ambiguous(at, _) => Some(at.with_timezone(&Utc)),
            LocalResult::None => None,
        },
    }
}

/// When a schedule runs next after `after` (unix seconds, not itself), in
/// `zone`; `anchor` is where an hourly one counts from. None: never again.
pub(crate) fn next_run(repeat: Repeat, zone: Tz, after: i64, anchor: i64) -> Option<i64> {
    let after_at = DateTime::<Utc>::from_timestamp(after, 0)?;
    let on_day = |day: NaiveDate, time: NaiveTime| at_local(zone, day.and_time(time)).map(|at| at.timestamp());
    match repeat {
        Repeat::Once { at } => at_local(zone, at).map(|at| at.timestamp()).filter(|at| *at > after),
        Repeat::Daily { time } => {
            let today = after_at.with_timezone(&zone).date_naive();
            (0..3).filter_map(|ahead| on_day(today + Span::days(ahead), time)).find(|at| *at > after)
        }
        Repeat::Weekly { time, days } => {
            let today = after_at.with_timezone(&zone).date_naive();
            (0..9)
                .map(|ahead| today + Span::days(ahead))
                .filter(|day| days & (1 << day.weekday().num_days_from_monday()) != 0)
                .filter_map(|day| on_day(day, time))
                .find(|at| *at > after)
        }
        Repeat::Hourly { every } => {
            let step = i64::from(every) * 3600;
            if after < anchor {
                return Some(anchor);
            }
            Some(anchor + ((after - anchor) / step + 1) * step)
        }
    }
}

fn time_of(text: &str) -> Option<NaiveTime> {
    NaiveTime::parse_from_str(text.trim(), "%H:%M").ok()
}

fn local_of(text: &str) -> Option<NaiveDateTime> {
    let text = text.trim();
    NaiveDateTime::parse_from_str(text, "%Y-%m-%dT%H:%M").or_else(|_| NaiveDateTime::parse_from_str(text, "%Y-%m-%d %H:%M")).ok()
}

/// What is wrong with a schedule as asked, in words the model and the screen
/// can act on.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Refusal(pub String);

/// A schedule as asked, checked: its fields as kept, and when it repeats.
pub(crate) struct Checked {
    pub title: String,
    pub prompt: String,
    pub repeat: Repeat,
    pub zone: Tz,
    /// The model a run asks: `None` not asked (unchanged; a new one has the
    /// chat's default), `Some(None)` the chat's default, `Some(Some(id))` that one.
    pub model_id: Option<Option<String>>,
    /// The folders a run may write in, as kept; `None`: not asked (a new one has none).
    pub writable_places: Option<Vec<String>>,
}

/// The most folders a schedule lets write in.
pub(crate) const MAX_WRITABLE_PLACES: usize = super::turns::request::MAX_WRITABLE_PLACES;

/// The folders as kept: absolute, normalized, each once, none under another
/// (`/` alone when it is one of them). A path with `.` or `..` in it is refused.
pub(crate) fn writable_places_of(asked: &[String]) -> Result<Vec<String>, Refusal> {
    let mut places: Vec<String> = Vec::new();
    for place in asked.iter().map(|place| place.trim()).filter(|place| !place.is_empty()) {
        let bad = || Refusal(format!("書き込みを許すフォルダ「{place}」は、/ から始まるフォルダのパスにしてください (. や .. は使えません)。"));
        if !place.starts_with('/') || place.len() > super::turns::request::MAX_PLACE_BYTES {
            return Err(bad());
        }
        let normalized = normalize_virtual_path(place);
        if normalized.split('/').any(|part| part == "." || part == "..") {
            return Err(bad());
        }
        places.push(normalized);
    }
    if places.iter().any(|place| place == "/") {
        return Ok(vec!["/".to_string()]);
    }
    places.sort();
    places.dedup();
    let kept: Vec<String> = places.iter().filter(|place| !places.iter().any(|other| other != *place && ai_harness::approval::is_under(place, other))).cloned().collect();
    if kept.len() > MAX_WRITABLE_PLACES {
        return Err(Refusal(format!("書き込みを許すフォルダは {MAX_WRITABLE_PLACES} 個までです。")));
    }
    Ok(kept)
}

/// The folders in words: what the screen and the card say a run may change.
pub(crate) fn places_words(places: &[String]) -> String {
    if places.iter().any(|place| place == "/") {
        "フルアクセス (どのフォルダでも書き込み・削除・移動を確認なしで行う)".to_string()
    } else if places.is_empty() {
        "ファイルの書き込み・削除・移動は確認待ち (それ以外は確認なし)".to_string()
    } else {
        format!("次のフォルダの中だけ書き込み・削除・移動を確認なしで行う: {}", places.join("、"))
    }
}

pub(crate) fn check(input: &ChatScheduleInput) -> Result<Checked, Refusal> {
    let title = input.title.split_whitespace().collect::<Vec<_>>().join(" ");
    let title: String = title.chars().take(80).collect();
    if title.is_empty() {
        return Err(Refusal("予定の名前 (title) がありません。".into()));
    }
    let prompt = input.prompt.trim().to_string();
    if prompt.is_empty() {
        return Err(Refusal("送る依頼 (prompt) がありません。".into()));
    }
    if prompt.chars().count() > 4000 {
        return Err(Refusal("依頼 (prompt) は 4,000 字までです。".into()));
    }
    let zone = super::sent_at::time_zone(Some(&input.time_zone)).ok_or_else(|| Refusal(format!("時間帯「{}」が分かりません。Asia/Tokyo のような IANA の名前にしてください。", input.time_zone)))?;
    let time = || input.time.as_deref().and_then(time_of).ok_or_else(|| Refusal("時刻 (time) を HH:MM で書いてください (例: 07:30)。".into()));
    let repeat = match input.repeat.trim() {
        "once" => Repeat::Once { at: input.at.as_deref().and_then(local_of).ok_or_else(|| Refusal("日時 (at) を YYYY-MM-DDTHH:MM で書いてください (例: 2026-11-24T07:00)。".into()))? },
        "daily" => Repeat::Daily { time: time()? },
        "weekly" => {
            let days = input.weekdays.as_deref().unwrap_or_default().iter().filter(|day| **day < 7).fold(0u8, |days, day| days | (1 << day));
            if days == 0 {
                return Err(Refusal("曜日 (weekdays) を 0 (月)〜6 (日) の数で 1 つ以上書いてください。".into()));
            }
            Repeat::Weekly { time: time()?, days }
        }
        "hourly" => match input.every_hours {
            Some(every) if (1..=168).contains(&every) => Repeat::Hourly { every },
            _ => return Err(Refusal("間隔 (every_hours) を 1〜168 の時間で書いてください。".into())),
        },
        other => return Err(Refusal(format!("繰り返し (repeat)「{other}」は分かりません。once・daily・weekly・hourly のどれかです。"))),
    };
    let model_id = input.model_id.as_deref().map(|id| Some(id.trim()).filter(|id| !id.is_empty()).map(str::to_string));
    let writable_places = input.writable_places.as_deref().map(writable_places_of).transpose()?;
    Ok(Checked { title, prompt, repeat, zone, model_id, writable_places })
}

/// The row's repeat, as `check` would make it of the same fields.
fn repeat_of(row: &ScheduleRow) -> Option<Repeat> {
    Some(match row.repeat.as_str() {
        "once" => Repeat::Once { at: local_of(row.at_local.as_deref()?)? },
        "daily" => Repeat::Daily { time: time_of(row.time_of_day.as_deref()?)? },
        "weekly" => Repeat::Weekly { time: time_of(row.time_of_day.as_deref()?)?, days: row.weekdays? },
        "hourly" => Repeat::Hourly { every: row.every_hours? },
        _ => return None,
    })
}

/// The kept fields of a checked schedule (the times as asked, in the zone's terms).
fn fields_of(checked: &Checked, row: &mut ScheduleRow) {
    row.title = checked.title.clone();
    row.prompt = checked.prompt.clone();
    row.time_zone = checked.zone.name().to_string();
    if let Some(model) = &checked.model_id {
        row.model_id = model.clone();
    }
    if let Some(places) = &checked.writable_places {
        row.writable_places = places.clone();
    }
    (row.repeat, row.at_local, row.time_of_day, row.weekdays, row.every_hours) = match checked.repeat {
        Repeat::Once { at } => ("once".into(), Some(at.format("%Y-%m-%dT%H:%M").to_string()), None, None, None),
        Repeat::Daily { time } => ("daily".into(), None, Some(time.format("%H:%M").to_string()), None, None),
        Repeat::Weekly { time, days } => ("weekly".into(), None, Some(time.format("%H:%M").to_string()), Some(days), None),
        Repeat::Hourly { every } => ("hourly".into(), None, None, None, Some(every)),
    };
}

/// A schedule as the screen and the model read it.
pub(crate) fn shown(row: &ScheduleRow) -> ChatSchedule {
    ChatSchedule {
        id: row.id.clone(),
        session_id: row.session_id.clone(),
        title: row.title.clone(),
        prompt: row.prompt.clone(),
        repeat: row.repeat.clone(),
        at: row.at_local.clone(),
        time: row.time_of_day.clone(),
        weekdays: (0..7u8).filter(|day| row.weekdays.is_some_and(|days| days & (1 << day) != 0)).collect(),
        every_hours: row.every_hours,
        time_zone: row.time_zone.clone(),
        model_id: row.model_id.clone(),
        enabled: row.enabled,
        next_run_at: row.next_run_at,
        last_run_at: row.last_run_at,
        last_status: row.last_status.clone(),
        last_error: row.last_error.clone(),
        created_at: row.created_at,
        updated_at: row.updated_at,
        writable_places: row.writable_places.clone(),
    }
}

/// Why a schedule was not made or changed.
#[derive(Debug)]
pub(crate) enum ScheduleFailure {
    Off,
    Refused(Refusal),
    TooMany,
    NotFound,
    Store(String),
}

impl ScheduleFailure {
    pub(crate) fn words(&self) -> String {
        match self {
            Self::Off => "定期実行は管理者が止めています。".into(),
            Self::Refused(Refusal(words)) => words.clone(),
            Self::TooMany => format!("予定は 1 人 {MAX_SCHEDULES_PER_USER} 件までです。要らないものを消してから作ってください。"),
            Self::NotFound => "その予定はありません。".into(),
            Self::Store(error) => format!("予定を保存できませんでした: {error}"),
        }
    }
}

fn store_error(error: impl std::fmt::Display) -> ScheduleFailure {
    ScheduleFailure::Store(error.to_string())
}

/// The models a run may ask: the chat's model menu, id and name (`chat_model_rows`).
/// Empty while AI-Router has not been heard.
pub(crate) fn chat_models(state: &ServerChat) -> Vec<(String, String)> {
    let settings = state.settings.current();
    chat_model_rows(&settings.ai_assignments, state.chat_capabilities().as_deref()).into_iter().map(|row| (row.id, row.label)).collect()
}

/// A model asked of a schedule is one of the menu's, when the menu is known: a
/// run would otherwise go to the chat's default without saying so. Not known
/// (AI-Router away), it is taken as it is.
fn check_model(state: &ServerChat, checked: &Checked) -> Result<(), ScheduleFailure> {
    let Some(Some(id)) = &checked.model_id else { return Ok(()) };
    let models = chat_models(state);
    if models.is_empty() || models.iter().any(|(known, _)| known == id) {
        return Ok(());
    }
    let offered = models.iter().map(|(id, label)| format!("{id} ({label})")).collect::<Vec<_>>().join("、");
    Err(ScheduleFailure::Refused(Refusal(format!("モデル「{id}」はありません。使えるのは: {offered}。空にするとチャットの既定です。"))))
}

/// A run's model in words: its name in the menu, else its id; none is the chat's default.
fn model_words(state: &ServerChat, model_id: Option<&str>) -> String {
    match model_id {
        None => "チャットの既定".to_string(),
        Some(id) => chat_models(state).into_iter().find(|(known, _)| known == id).map(|(_, label)| label).unwrap_or_else(|| id.to_string()),
    }
}

/// Make a schedule of `uid`'s, with a conversation of its own for its runs.
pub(crate) fn create_schedule(state: &ServerChat, uid: u32, input: &ChatScheduleInput) -> Result<ScheduleRow, ScheduleFailure> {
    if !state.settings.current().ai_chat_schedules_enabled {
        return Err(ScheduleFailure::Off);
    }
    let checked = check(input).map_err(ScheduleFailure::Refused)?;
    check_model(state, &checked)?;
    let store = &state.app.ai_chat_store;
    if store.schedules(uid).map_err(store_error)?.len() >= MAX_SCHEDULES_PER_USER {
        return Err(ScheduleFailure::TooMany);
    }
    let now = crate::common::util::unix_now_secs_i64();
    let session = store.create_session(uid, Some(&checked.title), checked.model_id.clone().flatten().as_deref()).map_err(store_error)?;
    // Named by the schedule, for good: the first run's request would otherwise retitle it.
    keep_title(state, uid, &session.id, &checked.title);
    let mut row = ScheduleRow {
        id: String::new(),
        owner_uid: uid,
        session_id: session.id.clone(),
        title: String::new(),
        prompt: String::new(),
        repeat: String::new(),
        at_local: None,
        time_of_day: None,
        weekdays: None,
        every_hours: None,
        time_zone: String::new(),
        model_id: None,
        no_auth: state.app.admins.auth().disabled(),
        enabled: input.enabled.unwrap_or(true),
        next_run_at: next_run(checked.repeat, checked.zone, now, now),
        last_run_at: None,
        last_status: None,
        last_error: None,
        created_at: now,
        updated_at: now,
        writable_places: Vec::new(),
    };
    fields_of(&checked, &mut row);
    match store.insert_schedule(row).map_err(store_error)? {
        Ok(row) => Ok(row),
        Err(ScheduleRefused::TooMany) => {
            let _ = store.delete_session(&session.id, uid);
            Err(ScheduleFailure::TooMany)
        }
    }
}

/// The schedule's conversation is named by it, as a title the user set (no run retitles it).
fn keep_title(state: &ServerChat, uid: u32, session: &str, title: &str) {
    let patch = crate::stores::ai_chat_store::SessionPatch { title: Some(title.to_string()), ..Default::default() };
    if let Err(error) = state.app.ai_chat_store.update_session(session, uid, &patch) {
        tracing::warn!(%error, "AI chat: a schedule's conversation could not be named");
    }
}

/// Change a schedule of `uid`'s: what it says and when it runs; the next run is counted again.
pub(crate) fn update_schedule(state: &ServerChat, uid: u32, id: &str, input: &ChatScheduleInput) -> Result<ScheduleRow, ScheduleFailure> {
    let store = &state.app.ai_chat_store;
    let mut row = store.schedule(uid, id).map_err(store_error)?.ok_or(ScheduleFailure::NotFound)?;
    let checked = check(input).map_err(ScheduleFailure::Refused)?;
    check_model(state, &checked)?;
    if checked.title != row.title {
        keep_title(state, uid, &row.session_id, &checked.title);
    }
    let now = crate::common::util::unix_now_secs_i64();
    fields_of(&checked, &mut row);
    row.enabled = input.enabled.unwrap_or(row.enabled);
    row.next_run_at = next_run(checked.repeat, checked.zone, now, row.created_at);
    row.updated_at = now;
    store.update_schedule(&row).map_err(store_error)?;
    Ok(row)
}

/// Run a schedule of `uid`'s now, outside its times (the screen's "run now").
pub(crate) fn run_now(state: &ServerChat, uid: u32, id: &str) -> Result<(), ScheduleFailure> {
    if !state.settings.current().ai_chat_schedules_enabled {
        return Err(ScheduleFailure::Off);
    }
    let row = state.app.ai_chat_store.schedule(uid, id).map_err(store_error)?.ok_or(ScheduleFailure::NotFound)?;
    tokio::spawn(run_schedule(state.clone(), row));
    Ok(())
}

/// The loop that runs the due schedules (a worker of the app's).
pub async fn run_schedules(state: ServerChat) {
    loop {
        tokio::time::sleep(LOOK_EVERY).await;
        if !state.settings.current().ai_chat_schedules_enabled {
            continue;
        }
        let now = crate::common::util::unix_now_secs_i64();
        let due = match state.app.ai_chat_store.due_schedules(now, 16) {
            Ok(due) => due,
            Err(error) => {
                tracing::warn!(%error, "AI chat: the due schedules could not be read");
                continue;
            }
        };
        for row in due {
            let Some(due_at) = row.next_run_at else { continue };
            let next = match (repeat_of(&row), super::sent_at::time_zone(Some(&row.time_zone))) {
                (Some(repeat), Some(zone)) => next_run(repeat, zone, now, row.created_at),
                _ => None,
            };
            match state.app.ai_chat_store.take_schedule_run(&row.id, due_at, next, now) {
                Ok(true) => {
                    tokio::spawn(run_schedule(state.clone(), row));
                }
                Ok(false) => {}
                Err(error) => tracing::warn!(%error, schedule = row.id, "AI chat: a due schedule could not be taken"),
            }
        }
    }
}

/// One run of a schedule: its request, sent in its conversation as its owner.
pub(super) async fn run_schedule(state: ServerChat, row: ScheduleRow) {
    let store = &state.app.ai_chat_store;
    let finish = |status: &str, error: Option<&str>, stop: bool| {
        if let Err(failure) = store.finish_schedule_run(&row.id, status, error, stop) {
            tracing::warn!(error = %failure, schedule = row.id, "AI chat: a schedule's run could not be recorded");
        }
    };
    // The run is the owner's with no session behind it: only while the
    // sign-in mode is the one it was made under, and the directory has them.
    if row.no_auth != state.app.admins.auth().disabled() {
        return finish("stopped", Some("サインインの設定が、予定を作ったときと変わったので止めました。もう一度入れてください。"), true);
    }
    if state.app.directory.account_is_gone(row.owner_uid) {
        return finish("stopped", Some("持ち主のアカウントがディレクトリに無いので止めました。"), true);
    }
    if !matches!(store.get_session(&row.session_id, row.owner_uid), Ok(Some(_))) {
        let _ = store.delete_schedule(row.owner_uid, &row.id);
        return;
    }
    let started_at = crate::common::util::unix_now_secs_i64();
    let limits = TurnLimits::of(&state.settings.current());
    let guard = match SessionTurnGuard::acquire_within(&state.chat.active_turns, Some(&row.session_id), row.owner_uid, limits) {
        Ok(guard) => guard,
        Err(_) => return finish("busy", Some("その時刻に、この会話か利用者のほかの答えが動いていたので、この回は飛ばしました。"), false),
    };
    let request = ChatRequest {
        text: row.prompt.clone(),
        session_id: Some(row.session_id.clone()),
        model_id: row.model_id.clone(),
        time_zone: Some(row.time_zone.clone()),
        scheduled: Some(row.title.clone()),
        unattended: Some(row.writable_places.clone()),
        ..Default::default()
    };
    // Relayed like any turn of a conversation, so the owner who opens it meanwhile follows it.
    let (tx, mut rx) = mpsc::channel::<Value>(128);
    let loop_tx = relay_turn(&state.chat.live_turns, &row.session_id, tx);
    let drain = tokio::spawn(async move { while rx.recv().await.is_some() {} });
    let control = super::chat_turn::Control { stop: guard.stop_token(), alive: None, steer: guard.steer_relay() };
    super::chat_turn::run(state.clone(), row.owner_uid, request, None, loop_tx, control).await;
    drop(guard);
    let _ = drain.await;
    // How the answer ended is its row's.
    let last = store.list_messages(&row.session_id).ok().and_then(|messages| messages.into_iter().rev().find(|message| message.role == MessageRole::Assistant));
    // A run that stopped at a card (a write where it was not let) waits for its owner: the list says so.
    let waiting = store.pending_operations_since(&row.session_id, started_at).unwrap_or(0);
    match last {
        Some(message) if message.status == MessageStatus::Error => finish("failed", Some(&trim_text(&message.content, 300)), false),
        Some(_) if waiting > 0 => finish("ok", Some(&format!("確認待ちの操作が {waiting} 件あります。会話を開いて確かめてください。")), false),
        Some(_) => finish("ok", None, false),
        None => finish("failed", Some("答えがありませんでした。"), false),
    }
    if let Err(error) = store.set_session_unread(&row.session_id, row.owner_uid, true) {
        tracing::warn!(%error, "AI chat: a schedule's conversation could not be marked unread");
    }
}

/// The line at the head of a scheduled run's message (`Input.notes`). What
/// runs without a click in an unattended run is the approval's own words
/// (`approval_instruction`); a run that asks (the admin's switch off) is told
/// to write what would wait as a proposal, as before.
pub(super) fn scheduled_note(title: &str, unattended: bool) -> String {
    let title: String = title.chars().take(80).collect();
    if unattended {
        format!(
            "これは予定「{title}」の定期実行です。利用者はいま画面を見ていません。質問 (ask_user) とブラウザの道具は使えません。確認待ちになった操作はそこで止まり、利用者が後で確認します。結果は後で読んで分かるようにまとめてください。"
        )
    } else {
        format!(
            "これは予定「{title}」の定期実行です。利用者はいま画面を見ていません。質問 (ask_user) とブラウザの道具は使わず、確認待ちになる操作は実行せずに提案として書き、結果は後で読んで分かるようにまとめてください。"
        )
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum ScheduleTool {
    Create,
    List,
    Update,
    Delete,
}

impl ScheduleTool {
    pub(super) const ALL: &'static [ScheduleTool] = &[ScheduleTool::Create, ScheduleTool::List, ScheduleTool::Update, ScheduleTool::Delete];

    pub(super) fn named(name: &str) -> Option<Self> {
        Self::ALL.iter().copied().find(|tool| tool.name() == name)
    }

    pub(super) fn name(self) -> &'static str {
        match self {
            Self::Create => "schedule_create",
            Self::List => "schedule_list",
            Self::Update => "schedule_update",
            Self::Delete => "schedule_delete",
        }
    }

    fn asks(self) -> bool {
        !matches!(self, Self::List)
    }

    pub(super) fn guide(self) -> &'static [&'static str] {
        match self {
            Self::Create => &["schedule_create は、決まった時刻に依頼を自動で送る予定を作ります (例: 「毎朝 7 時にニュースをまとめて」)。利用者が頼んだときだけ使います。予定ごとに専用の会話ができ、結果はそこに積まれます。time_zone はメッセージの送信日時の行にある時間帯をそのまま渡します。prompt は、その時刻に送る依頼の文そのものを、それだけで分かるように書きます。作るには利用者の承認が要ります。予定の実行は確認なしで進みます (Web 検索・外部の道具・ダウンロードなど)。ファイルの書き込み・削除・移動だけは確認待ちになります。利用者が特定のフォルダへの書き込み (またはフルアクセス) をはっきり頼んだときだけ、writable_places にそのフォルダ (フルアクセスは /) を渡します。"],
            Self::List => &["schedule_list は、利用者の予定 (id・名前・繰り返し・モデル・権限・次の時刻・前回の結果) を一覧します。"],
            Self::Update => &["schedule_update は、id の予定を直します。変えたい項目だけを渡します (渡さない項目は今のまま)。繰り返しを変えるときは、その繰り返しに要る項目 (time・weekdays・at・every_hours) も渡します。model_id は実行に使うモデルで、空の文字はチャットの既定です。直すには利用者の承認が要り、カードには変わる項目が出ます。writable_places は、利用者がはっきり頼んだときだけ渡します。"],
            Self::Delete => &["schedule_delete は、id の予定を消します (会話は残ります)。利用者の承認が要ります。"],
        }
    }

    /// The tool as a turn is offered it. `models`: the chat's models a run may
    /// ask, named in the description of `model_id` (the model cannot see the menu).
    fn spec(self, models: &[(String, String)]) -> HostToolSpec {
        const SHOWN_MODELS: usize = 30;
        let offered = if models.is_empty() {
            String::new()
        } else {
            format!(" 使えるモデル (id: 名前): {}", models.iter().take(SHOWN_MODELS).map(|(id, label)| format!("{id}: {label}")).collect::<Vec<_>>().join("、"))
        };
        let fields = |model: &str| {
            json!({
                "title": {"type": "string", "description": "予定の名前 (80 字まで)"},
                "prompt": {"type": "string", "description": "その時刻に送る依頼の文"},
                "repeat": {"type": "string", "enum": ["once", "daily", "weekly", "hourly"], "description": "1 回だけ・毎日・毎週・N 時間ごと"},
                "at": {"type": "string", "description": "once: 現地の日時 YYYY-MM-DDTHH:MM"},
                "time": {"type": "string", "description": "daily・weekly: 現地の時刻 HH:MM"},
                "weekdays": {"type": "array", "items": {"type": "string", "enum": WEEKDAY_NAMES}, "description": "weekly: 曜日 (mon・tue・wed・thu・fri・sat・sun)"},
                "every_hours": {"type": "integer", "minimum": 1, "maximum": 168, "description": "hourly: 何時間ごとか"},
                "time_zone": {"type": "string", "description": "IANA の時間帯 (例: Asia/Tokyo)"},
                "model_id": {"type": "string", "description": format!("{model}{offered}")},
                "writable_places": {"type": "array", "items": {"type": "string"}, "description": "実行が確認なしで書き込み・削除・移動してよいフォルダの path (/ はフルアクセス)。利用者がはっきり頼んだときだけ。省くと書き込みは毎回確認待ち"}
            })
        };
        let (description, parameters) = match self {
            Self::Create => (
                "決まった時刻に、依頼を自動で送る予定を作ります。",
                object_schema(fields("実行に使うモデルの id。利用者が選んだときだけ。省くとチャットの既定。"), &["title", "prompt", "repeat", "time_zone"]),
            ),
            Self::List => ("利用者の予定を一覧します。", object_schema(json!({}), &[])),
            Self::Update => {
                let mut properties = fields("実行に使うモデルの id。空の文字でチャットの既定に戻す。省くと今のまま。");
                properties["id"] = json!({"type": "string", "description": "schedule_list の id (例: sch_1a2b3c4d5e6f)"});
                properties["enabled"] = json!({"type": "boolean", "description": "有効 (true) か止める (false) か"});
                ("予定を 1 件直します。変える項目だけを渡します。", object_schema(properties, &["id"]))
            }
            Self::Delete => ("予定を 1 件消します。", object_schema(json!({"id": {"type": "string", "description": "schedule_list の id (例: sch_1a2b3c4d5e6f)"}}), &["id"])),
        };
        HostToolSpec {
            approval: if self.asks() { HostApproval::Always } else { HostApproval::None },
            preview: self.asks(),
            ..HostToolSpec::new(self.name(), description, parameters)
        }
    }
}

/// The tools a turn of `uid`'s is offered (none when the admin turned schedules off).
pub(super) fn schedule_tools(state: &ServerChat) -> Vec<HostToolSpec> {
    if state.settings.current().ai_chat_schedules_enabled {
        let models = chat_models(state);
        ScheduleTool::ALL.iter().map(|tool| tool.spec(&models)).collect()
    } else {
        Vec::new()
    }
}

/// The days as the model names them (`schedule_create`): a name, not a number,
/// which a model read off by one (Monday as 1) in Z.
const WEEKDAY_NAMES: [&str; 7] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

/// The model's arguments with the days' names made the numbers the input takes
/// (0 Monday … 6 Sunday). A name it does not know is left as it is, and the
/// input then fails to read and says so.
fn with_day_numbers(arguments: &Value) -> Value {
    let mut arguments = arguments.clone();
    if let Some(days) = arguments.get_mut("weekdays").and_then(Value::as_array_mut) {
        for day in days.iter_mut() {
            let named = day.as_str().map(|name| name.trim().to_ascii_lowercase()).and_then(|name| {
                WEEKDAY_NAMES.iter().position(|known| name.starts_with(known)).or_else(|| ["月", "火", "水", "木", "金", "土", "日"].iter().position(|known| name.starts_with(known)))
            });
            if let Some(number) = named {
                *day = json!(number);
            }
        }
    }
    arguments
}

/// When a schedule runs, in words.
fn when_words(row: &ScheduleRow) -> String {
    const DAYS: [&str; 7] = ["月", "火", "水", "木", "金", "土", "日"];
    let rule = match row.repeat.as_str() {
        "once" => format!("{} に 1 回", row.at_local.as_deref().unwrap_or("?").replace('T', " ")),
        "daily" => format!("毎日 {}", row.time_of_day.as_deref().unwrap_or("?")),
        "weekly" => format!(
            "毎週 {} の {}",
            (0..7).filter(|day| row.weekdays.is_some_and(|days| days & (1 << day) != 0)).map(|day| DAYS[day]).collect::<Vec<_>>().join("・"),
            row.time_of_day.as_deref().unwrap_or("?")
        ),
        _ => format!("{} 時間ごと", row.every_hours.unwrap_or(0)),
    };
    format!("{rule} ({})", row.time_zone)
}

/// The schedule as it is, with what the model's call of `schedule_update` asks
/// put over it: what is not asked stays (the model, the places and the switch
/// are left out, so unchanged unless asked).
fn merged_input(row: &ScheduleRow, arguments: &Value) -> Result<ChatScheduleInput, String> {
    let seen = shown(row);
    let mut input = json!({
        "title": seen.title, "prompt": seen.prompt, "repeat": seen.repeat, "at": seen.at, "time": seen.time,
        "weekdays": seen.weekdays, "every_hours": seen.every_hours, "time_zone": seen.time_zone,
    });
    if let (Some(fields), Some(asked)) = (input.as_object_mut(), with_day_numbers(arguments).as_object()) {
        for (key, value) in asked.iter().filter(|(key, _)| key.as_str() != "id") {
            fields.insert(key.clone(), value.clone());
        }
    }
    serde_json::from_value(input).map_err(|error| format!("引数が読めません: {error}"))
}

/// What a change of a schedule changes, a line each: "項目: 前 → 後".
fn change_lines(state: &ServerChat, before: &ScheduleRow, after: &ScheduleRow) -> Vec<String> {
    let mut lines = Vec::new();
    let mut put = |what: &str, old: String, new: String| {
        if old != new {
            lines.push(format!("{what}: {old} → {new}"));
        }
    };
    put("名前", before.title.clone(), after.title.clone());
    put("繰り返し", when_words(before), when_words(after));
    put("モデル", model_words(state, before.model_id.as_deref()), model_words(state, after.model_id.as_deref()));
    put("有効", if before.enabled { "有効" } else { "停止" }.into(), if after.enabled { "有効" } else { "停止" }.into());
    put("権限", places_words(&before.writable_places), places_words(&after.writable_places));
    if before.prompt != after.prompt {
        lines.push(format!("送る依頼:\n{}\n→\n{}", before.prompt, after.prompt));
    }
    lines
}

/// The warning of a card that makes a schedule: what a run does without a click.
const RUN_WARNING: &str = "予定は、利用者が画面にいなくても決まった時刻に動きます。実行は確認なしで進みます (読む・検索する・Web 検索・HTTP の取得と送信 (POST など)・外部の道具 (MCP)・ダウンロードや生成・子のタスク。何かを読んだあとの Web 検索なども確認しません)。ファイルの書き込み・削除・移動だけは、許したフォルダの外では確認待ちになって会話に残ります。内容を確かめてください。";

/// A card of a schedule's tool. `owner_only`: one that lets a schedule write,
/// which only the owner's click runs, whatever the policy of the turn (a full
/// access, an "always allow", a schedule's own run): what a turn read must not
/// make a schedule that writes.
fn card(tool: ScheduleTool, call: &HostToolCall, summary: String, detail: String, owner_only: bool) -> HostToolOutcome {
    let mut pending = pending_operation(tool.name(), call.arguments.clone(), tool.name().to_string(), tool.name().to_string(), summary.clone(), RUN_WARNING);
    if let Some(object) = pending.as_object_mut() {
        let key = if owner_only { format!("schedule:{}:writes", tool.name()) } else { format!("schedule:{}", tool.name()) };
        object.insert("approval_key".to_string(), Value::String(key));
        if owner_only {
            object.insert(ai_harness::approval::OWNER_ONLY_FIELD.to_string(), Value::Bool(true));
        }
    }
    if let Some(shown) = pending.get_mut("preview").and_then(Value::as_object_mut) {
        shown.insert("arguments".to_string(), Value::String(detail));
    }
    answer_of(tool.name(), ToolResult::pending(tool.name(), &call.call_id, 0, format!("{summary}。ユーザーの確認待ちです。"), pending))
}

/// A call of one of the tools, for `uid`: a card first for what changes something.
pub(super) fn run_schedule_tool(state: &ServerChat, uid: u32, tool: ScheduleTool, call: &HostToolCall) -> HostToolOutcome {
    if !state.settings.current().ai_chat_schedules_enabled {
        return HostToolOutcome::failed(ScheduleFailure::Off.words(), false);
    }
    let store = &state.app.ai_chat_store;
    let approved = call.phase == HostPhase::Execute && call.operation_ref.is_some();
    match tool {
        ScheduleTool::List => match store.schedules(uid) {
            Ok(rows) if rows.is_empty() => HostToolOutcome::done("予定はありません。"),
            Ok(rows) => HostToolOutcome::done(
                rows.iter()
                    .map(|row| {
                        let next = row.next_run_at.and_then(|at| DateTime::<Utc>::from_timestamp(at, 0)).map(|at| at.to_rfc3339()).unwrap_or_else(|| "なし".into());
                        format!(
                            "- {} 「{}」 {}・{}・モデル: {}・権限: {}・次: {next}・前回: {}",
                            row.id,
                            row.title,
                            when_words(row),
                            if row.enabled { "有効" } else { "停止" },
                            model_words(state, row.model_id.as_deref()),
                            places_words(&row.writable_places),
                            row.last_status.as_deref().unwrap_or("まだ")
                        )
                    })
                    .collect::<Vec<_>>()
                    .join("\n"),
            ),
            Err(error) => HostToolOutcome::failed(store_error(error).words(), true),
        },
        ScheduleTool::Create => {
            let input: ChatScheduleInput = match serde_json::from_value(with_day_numbers(&call.arguments)) {
                Ok(input) => input,
                Err(error) => return HostToolOutcome::failed(format!("引数が読めません: {error}"), true),
            };
            if !approved {
                return match check(&input) {
                    Ok(checked) => {
                        let mut row = ScheduleRow { id: String::new(), owner_uid: uid, session_id: String::new(), title: String::new(), prompt: String::new(), repeat: String::new(), at_local: None, time_of_day: None, weekdays: None, every_hours: None, time_zone: String::new(), model_id: None, no_auth: false, enabled: true, next_run_at: None, last_run_at: None, last_status: None, last_error: None, created_at: 0, updated_at: 0, writable_places: Vec::new() };
                        fields_of(&checked, &mut row);
                        let writes = !row.writable_places.is_empty();
                        card(
                            tool,
                            call,
                            format!("予定「{}」を作ります ({})", row.title, when_words(&row)),
                            format!("繰り返し: {}\nモデル: {}\n権限: {}\n送る依頼:\n{}", when_words(&row), model_words(state, row.model_id.as_deref()), places_words(&row.writable_places), row.prompt),
                            writes,
                        )
                    }
                    Err(Refusal(words)) => HostToolOutcome::failed(words, true),
                };
            }
            match create_schedule(state, uid, &input) {
                Ok(row) => HostToolOutcome::Done {
                    content: format!("予定「{}」を作りました (id {}、{})。結果は専用の会話に積まれます。", row.title, row.id, when_words(&row)),
                    summary: Some(format!("予定を作った: {}", row.title)),
                    sources: Vec::new(),
                    images: Vec::new(),
                    data: Some(json!({"schedule": shown(&row)})),
                    files: Vec::new(),
                },
                Err(failure) => HostToolOutcome::failed(failure.words(), matches!(failure, ScheduleFailure::Refused(_))),
            }
        }
        ScheduleTool::Update => {
            let id = call.arguments.get("id").and_then(Value::as_str).unwrap_or_default().trim().to_string();
            let row = match store.schedule(uid, &id) {
                Ok(Some(row)) => row,
                Ok(None) => return HostToolOutcome::failed(format!("予定 {id} はありません。schedule_list の id を渡してください。"), true),
                Err(error) => return HostToolOutcome::failed(store_error(error).words(), true),
            };
            let input = match merged_input(&row, &call.arguments) {
                Ok(input) => input,
                Err(words) => return HostToolOutcome::failed(words, true),
            };
            if !approved {
                let checked = match check(&input) {
                    Ok(checked) => checked,
                    Err(Refusal(words)) => return HostToolOutcome::failed(words, true),
                };
                if let Err(failure) = check_model(state, &checked) {
                    return HostToolOutcome::failed(failure.words(), true);
                }
                let mut after = row.clone();
                fields_of(&checked, &mut after);
                after.enabled = input.enabled.unwrap_or(row.enabled);
                let changes = change_lines(state, &row, &after);
                if changes.is_empty() {
                    return HostToolOutcome::failed("変わる項目がありません。変えたい項目を渡してください。".to_string(), true);
                }
                // A place it may write that it may not now: only the owner lets it.
                let widens = after.writable_places.iter().any(|place| !row.writable_places.iter().any(|kept| ai_harness::approval::is_under(place, kept)));
                // What a run that writes is told to do, and that it runs at all, are the owner's too: other
                // words, or a schedule turned on again, would write where the owner let another request write.
                let owner_only = !after.writable_places.is_empty() && (widens || after.prompt != row.prompt || (after.enabled && !row.enabled));
                return card(tool, call, format!("予定「{}」を直します", row.title), changes.join("\n"), owner_only);
            }
            match update_schedule(state, uid, &id, &input) {
                Ok(row) => HostToolOutcome::Done {
                    content: format!("予定「{}」を直しました ({}、モデル: {}、権限: {})。", row.title, when_words(&row), model_words(state, row.model_id.as_deref()), places_words(&row.writable_places)),
                    summary: Some(format!("予定を直した: {}", row.title)),
                    sources: Vec::new(),
                    images: Vec::new(),
                    data: Some(json!({"schedule": shown(&row)})),
                    files: Vec::new(),
                },
                Err(failure) => HostToolOutcome::failed(failure.words(), matches!(failure, ScheduleFailure::Refused(_))),
            }
        }
        ScheduleTool::Delete => {
            let id = call.arguments.get("id").and_then(Value::as_str).unwrap_or_default().trim().to_string();
            let row = match store.schedule(uid, &id) {
                Ok(Some(row)) => row,
                Ok(None) => return HostToolOutcome::failed(format!("予定 {id} はありません。schedule_list の id を渡してください。"), true),
                Err(error) => return HostToolOutcome::failed(store_error(error).words(), true),
            };
            if !approved {
                return card(tool, call, format!("予定「{}」を消します", row.title), format!("{} ({})", row.title, when_words(&row)), false);
            }
            match store.delete_schedule(uid, &id) {
                Ok(_) => HostToolOutcome::done(format!("予定「{}」を消しました。会話は残っています。", row.title)),
                Err(error) => HostToolOutcome::failed(store_error(error).words(), true),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn utc(y: i32, m: u32, d: u32, h: u32, min: u32) -> i64 {
        Utc.with_ymd_and_hms(y, m, d, h, min, 0).unwrap().timestamp()
    }
    fn tokyo() -> Tz {
        "Asia/Tokyo".parse().unwrap()
    }
    fn input(repeat: &str) -> ChatScheduleInput {
        ChatScheduleInput { title: "朝".into(), prompt: "まとめて".into(), repeat: repeat.into(), time_zone: "Asia/Tokyo".into(), ..Default::default() }
    }

    #[test]
    fn the_next_run_is_counted_in_the_zone() {
        let seven = NaiveTime::from_hms_opt(7, 0, 0).unwrap();
        // 2026-11-23 (Mon) 08:00 in Tokyo is 23:00 UTC the day before.
        let now = utc(2026, 11, 22, 23, 0);
        assert_eq!(next_run(Repeat::Daily { time: seven }, tokyo(), now, now), Some(utc(2026, 11, 23, 22, 0)), "tomorrow at seven, Tokyo");
        assert_eq!(next_run(Repeat::Daily { time: seven }, tokyo(), utc(2026, 11, 22, 21, 0), now), Some(utc(2026, 11, 22, 22, 0)), "today, before seven");
        // Wednesdays and Fridays (bits 2 and 4) from Monday: Wednesday.
        assert_eq!(next_run(Repeat::Weekly { time: seven, days: 0b10100 }, tokyo(), now, now), Some(utc(2026, 11, 24, 22, 0)));
        let once = Repeat::Once { at: local_of("2026-11-24T07:00").unwrap() };
        assert_eq!(next_run(once, tokyo(), now, now), Some(utc(2026, 11, 23, 22, 0)));
        assert_eq!(next_run(once, tokyo(), utc(2026, 11, 24, 0, 0), now), None, "once, past");
        assert_eq!(next_run(Repeat::Hourly { every: 6 }, tokyo(), now + 3600, now), Some(now + 6 * 3600));
        assert_eq!(next_run(Repeat::Hourly { every: 6 }, tokyo(), now + 6 * 3600, now), Some(now + 12 * 3600), "not the time itself");
    }

    #[test]
    fn summer_time_is_the_zones() {
        let york: Tz = "America/New_York".parse().unwrap();
        let half_two = NaiveTime::from_hms_opt(2, 30, 0).unwrap();
        // 2026-03-08: the clocks skip 02:00–03:00 in New York; 02:30 is taken as 03:30 (EDT, UTC-4).
        let before = utc(2026, 3, 8, 5, 0);
        assert_eq!(next_run(Repeat::Daily { time: half_two }, york, before, before), Some(utc(2026, 3, 8, 7, 30)));
        // In July, 07:00 is UTC-4.
        let seven = NaiveTime::from_hms_opt(7, 0, 0).unwrap();
        let july = utc(2026, 7, 1, 0, 0);
        assert_eq!(next_run(Repeat::Daily { time: seven }, york, july, july), Some(utc(2026, 7, 1, 11, 0)));
    }

    #[test]
    fn a_schedule_is_checked_as_asked() {
        assert!(check(&ChatScheduleInput { time: Some("07:30".into()), ..input("daily") }).is_ok());
        for (bad, words) in [
            (ChatScheduleInput { time: Some("25:00".into()), ..input("daily") }, "HH:MM"),
            (ChatScheduleInput { time: Some("07:00".into()), weekdays: Some(vec![9]), ..input("weekly") }, "曜日"),
            (ChatScheduleInput { every_hours: Some(0), ..input("hourly") }, "every_hours"),
            (ChatScheduleInput { at: Some("明日".into()), ..input("once") }, "YYYY"),
            (ChatScheduleInput { time_zone: "Nowhere/Land".into(), time: Some("07:00".into()), ..input("daily") }, "時間帯"),
            (ChatScheduleInput { title: " ".into(), time: Some("07:00".into()), ..input("daily") }, "title"),
            (input("monthly"), "monthly"),
        ] {
            let Err(Refusal(said)) = check(&bad) else { panic!("{bad:?} was taken") };
            assert!(said.contains(words), "{said}");
        }
    }

    #[tokio::test]
    async fn a_schedule_is_made_with_a_conversation_and_shown_as_kept() {
        let (state, _pool) = crate::api::test_support::test_chat_with_pool();
        let made = create_schedule(&state, 1000, &ChatScheduleInput { time: Some("07:00".into()), weekdays: Some(vec![0, 4]), ..input("weekly") }).unwrap();
        let conversation = state.app.ai_chat_store.get_session(&made.session_id, 1000).unwrap().unwrap();
        assert_eq!((conversation.title.as_str(), conversation.title_overridden), ("朝", true), "named for good: a run does not retitle it");
        assert!(made.id.starts_with("sch_") && made.id.len() == 16 && !made.id.contains('-'), "{}", made.id);
        let seen = shown(&made);
        assert_eq!((seen.repeat.as_str(), seen.time.as_deref(), seen.weekdays.clone()), ("weekly", Some("07:00"), vec![0, 4]));
        assert!(seen.next_run_at.unwrap() > crate::common::util::unix_now_secs_i64());
        assert!(update_schedule(&state, 1001, &made.id, &ChatScheduleInput { time: Some("08:00".into()), ..input("daily") }).is_err(), "another user's is not found");
        let changed = update_schedule(&state, 1000, &made.id, &ChatScheduleInput { time: Some("08:00".into()), enabled: Some(false), ..input("daily") }).unwrap();
        assert_eq!((changed.repeat.as_str(), changed.enabled, changed.weekdays), ("daily", false, None));
        assert!(made.writable_places.is_empty(), "a new one writes nowhere without a click");
        // The folders are changed only when asked: the list's switch sends no folders and keeps them.
        let let_write = update_schedule(&state, 1000, &made.id, &ChatScheduleInput { time: Some("08:00".into()), writable_places: Some(vec!["/notes/".into()]), ..input("daily") }).unwrap();
        assert_eq!(let_write.writable_places, ["/notes"]);
        let switched = update_schedule(&state, 1000, &made.id, &ChatScheduleInput { time: Some("08:00".into()), enabled: Some(true), ..input("daily") }).unwrap();
        assert_eq!((switched.enabled, switched.writable_places.clone()), (true, vec!["/notes".to_string()]));
        assert_eq!(shown(&switched).writable_places, ["/notes"]);
    }

    /// The chat offers the models `(name, label)`, as the model menu lists them.
    fn offers(state: &ServerChat, models: &[(&str, &str)]) {
        let rows: Vec<Value> = models.iter().map(|(name, label)| json!({"id": format!("router/{name}"), "name": name, "connection": "router", "label": label, "kind": "row", "state": "up", "external": false})).collect();
        let mut capabilities = crate::ai_chat::turns::testing::capabilities();
        capabilities["rows"] = json!(rows);
        crate::ai_chat::turns::testing::hears(state, serde_json::from_value(capabilities).unwrap());
    }

    /// A run's model is one of the menu's; left out it stays, empty it is the
    /// chat's default (schedule-edit-model-phone-2026-11-29.md).
    #[tokio::test]
    async fn a_schedules_model_is_one_of_the_menu_and_kept_unless_asked() {
        let (state, _pool) = crate::api::test_support::test_chat_with_pool();
        offers(&state, &[("gemma", "Gemma"), ("qwen", "Qwen")]);
        let ids: Vec<String> = chat_models(&state).into_iter().map(|(id, _)| id).collect();
        assert_eq!(ids.len(), 2, "{ids:?}");
        let gemma = ids[0].clone();
        let daily = || ChatScheduleInput { time: Some("07:00".into()), ..input("daily") };
        let made = create_schedule(&state, 1000, &ChatScheduleInput { model_id: Some(gemma.clone()), ..daily() }).unwrap();
        assert_eq!(made.model_id.as_deref(), Some(gemma.as_str()));
        let kept = update_schedule(&state, 1000, &made.id, &ChatScheduleInput { prompt: "変えた".into(), ..daily() }).unwrap();
        assert_eq!(kept.model_id.as_deref(), Some(gemma.as_str()), "left out: unchanged (the screen's edit used to reset it)");
        let reset = update_schedule(&state, 1000, &made.id, &ChatScheduleInput { model_id: Some(" ".into()), ..daily() }).unwrap();
        assert_eq!(reset.model_id, None, "empty: the chat's default");
        let Err(ScheduleFailure::Refused(Refusal(said))) = update_schedule(&state, 1000, &made.id, &ChatScheduleInput { model_id: Some("gone".into()), ..daily() }) else { panic!("an unknown model is taken") };
        assert!(said.contains("gone") && said.contains("Gemma") && said.contains("Qwen"), "{said}");
        // The tools name the models: the model cannot see the menu.
        let create = schedule_tools(&state).into_iter().find(|tool| tool.name == "schedule_create").unwrap();
        let described = create.input_schema["properties"]["model_id"]["description"].as_str().unwrap().to_string();
        assert!(described.contains(&gemma) && described.contains("Qwen"), "{described}");
    }

    fn call(name: &str, arguments: Value, approved: bool) -> HostToolCall {
        let mut call = json!({"call_id": "c1", "name": name, "arguments": arguments, "phase": if approved { "execute" } else { "preview" }});
        if approved {
            call["operation_ref"] = json!("{\"operation_id\":\"o1\"}");
        }
        serde_json::from_value(call).unwrap()
    }

    /// The model changes a schedule only through a card that says what
    /// changes; what it does not name stays; a change that lets it write
    /// somewhere new is the owner's alone.
    #[tokio::test]
    async fn the_model_changes_a_schedule_through_a_card_that_says_what_changes() {
        let (state, _pool) = crate::api::test_support::test_chat_with_pool();
        offers(&state, &[("gemma", "Gemma"), ("qwen", "Qwen")]);
        let qwen = chat_models(&state).into_iter().find(|(_, label)| label == "Qwen").unwrap().0;
        let made = create_schedule(&state, 1000, &ChatScheduleInput { time: Some("07:00".into()), writable_places: Some(vec!["/メモ".into()]), ..input("daily") }).unwrap();
        let asked = json!({"id": made.id, "time": "08:30", "model_id": qwen});
        let HostToolOutcome::Preview { card, .. } = run_schedule_tool(&state, 1000, ScheduleTool::Update, &call("schedule_update", asked.clone(), false)) else { panic!("a card") };
        let fields = card.fields.unwrap();
        let detail = fields["preview"]["arguments"].as_str().unwrap();
        assert!(detail.contains("毎日 07:00 (Asia/Tokyo) → 毎日 08:30 (Asia/Tokyo)") && detail.contains("チャットの既定 → Qwen"), "{detail}");
        assert!(!detail.contains("名前") && !detail.contains("権限"), "only what changes: {detail}");
        assert!(!ai_harness::approval::owner_only(&fields));
        assert_eq!(state.app.ai_chat_store.schedule(1000, &made.id).unwrap().unwrap().time_of_day.as_deref(), Some("07:00"), "nothing before the click");

        let done = run_schedule_tool(&state, 1000, ScheduleTool::Update, &call("schedule_update", asked, true));
        assert!(matches!(done, HostToolOutcome::Done { .. }), "{done:?}");
        let after = state.app.ai_chat_store.schedule(1000, &made.id).unwrap().unwrap();
        assert_eq!((after.time_of_day.as_deref(), after.model_id.as_deref(), after.title.as_str()), (Some("08:30"), Some(qwen.as_str()), "朝"));
        assert_eq!(after.writable_places, ["/メモ"], "what it did not name stays");

        let card_of = |arguments: Value| match run_schedule_tool(&state, 1000, ScheduleTool::Update, &call("schedule_update", arguments, false)) {
            HostToolOutcome::Preview { card, .. } => card.fields.unwrap(),
            other => panic!("{other:?}"),
        };
        assert!(!ai_harness::approval::owner_only(&card_of(json!({"id": made.id, "writable_places": ["/メモ/日記"]}))), "narrower");
        assert!(ai_harness::approval::owner_only(&card_of(json!({"id": made.id, "writable_places": ["/写真"]}))), "somewhere new");
        assert!(ai_harness::approval::owner_only(&card_of(json!({"id": made.id, "writable_places": ["/"]}))), "everything");
        // One that writes: what it is told to do, and turning it on, are the owner's; its time and model are not.
        assert!(ai_harness::approval::owner_only(&card_of(json!({"id": made.id, "prompt": "別のことをして"}))), "other words");
        assert!(!ai_harness::approval::owner_only(&card_of(json!({"id": made.id, "prompt": "別のことをして", "writable_places": []}))), "it writes nowhere after it");
        assert!(!ai_harness::approval::owner_only(&card_of(json!({"id": made.id, "enabled": false}))), "turned off");
        update_schedule(&state, 1000, &made.id, &ChatScheduleInput { time: Some("08:30".into()), enabled: Some(false), ..input("daily") }).unwrap();
        assert!(ai_harness::approval::owner_only(&card_of(json!({"id": made.id, "enabled": true}))), "turned on again");
        assert!(!ai_harness::approval::owner_only(&card_of(json!({"id": made.id, "time": "10:00"}))), "a time alone");
        let same = run_schedule_tool(&state, 1000, ScheduleTool::Update, &call("schedule_update", json!({"id": made.id, "time": "08:30"}), false));
        assert!(matches!(&same, HostToolOutcome::Failed { message, .. } if message.contains("変わる項目")), "{same:?}");
        let unknown = run_schedule_tool(&state, 1000, ScheduleTool::Update, &call("schedule_update", json!({"id": made.id, "model_id": "gone"}), false));
        assert!(matches!(&unknown, HostToolOutcome::Failed { message, .. } if message.contains("Gemma")), "{unknown:?}");
        let other = run_schedule_tool(&state, 1001, ScheduleTool::Update, &call("schedule_update", json!({"id": made.id, "time": "09:00"}), false));
        assert!(matches!(other, HostToolOutcome::Failed { .. }), "another user's is not found");
    }

    /// The folders as kept: normalized, each once, none under another, `/` alone.
    #[test]
    fn the_folders_a_run_may_write_are_checked() {
        let places = |asked: &[&str]| writable_places_of(&asked.iter().map(|place| place.to_string()).collect::<Vec<_>>());
        assert_eq!(places(&["/b/", "/a//x", "/a", " ", "/b"]).unwrap(), ["/a", "/b"]);
        assert_eq!(places(&["/a", "/"]).unwrap(), ["/"], "all of them");
        assert_eq!(places(&["/ab", "/a"]).unwrap(), ["/a", "/ab"], "/a does not hold /ab");
        for bad in ["notes", "/a/../b", "/./a"] {
            assert!(places(&[bad]).is_err(), "{bad}");
        }
        let many: Vec<String> = (0..=MAX_WRITABLE_PLACES).map(|at| format!("/p{at}")).collect();
        assert!(writable_places_of(&many).is_err());
    }

    /// A schedule that may write is made only on its owner's click: its card is
    /// one no policy runs (schedule-unattended-access-2026-11-28.md).
    #[tokio::test]
    async fn a_schedule_that_writes_is_a_card_only_the_owner_runs() {
        let (state, _pool) = crate::api::test_support::test_chat_with_pool();
        let preview = |arguments: Value| -> HostToolCall { serde_json::from_value(json!({"call_id": "c1", "name": "schedule_create", "arguments": arguments, "phase": "preview"})).unwrap() };
        let base = json!({"title": "整理", "prompt": "メモを整理して", "repeat": "daily", "time": "07:00", "time_zone": "Asia/Tokyo"});
        let fields = |outcome: HostToolOutcome| match outcome {
            HostToolOutcome::Preview { card, .. } => card.fields.unwrap(),
            other => panic!("{other:?}"),
        };
        let plain = fields(run_schedule_tool(&state, 1000, ScheduleTool::Create, &preview(base.clone())));
        assert!(!ai_harness::approval::owner_only(&plain), "{plain}");
        let mut writing = base.clone();
        writing["writable_places"] = json!(["/メモ"]);
        let card = fields(run_schedule_tool(&state, 1000, ScheduleTool::Create, &preview(writing)));
        assert!(ai_harness::approval::owner_only(&card), "{card}");
        assert_eq!(card["approval_key"], "schedule:schedule_create:writes", "an \"always allow\" of the plain card does not reach it");
        let everything = ai_harness::ApprovalPolicy { full_access: true, auto_kinds: ["schedule:schedule_create:writes".to_string()].into(), unattended: Some(ai_harness::approval::Unattended { writable: vec!["/".into()] }), places: None };
        assert!(everything.holds(&card), "no policy runs it");
        assert!(card["preview"]["arguments"].as_str().unwrap().contains("/メモ"), "the card says where: {card}");
    }

    #[test]
    fn the_model_names_the_days() {
        let named = with_day_numbers(&json!({"weekdays": ["mon", "Thursday", "日"]}));
        assert_eq!(named["weekdays"], json!([0, 3, 6]));
        assert_eq!(with_day_numbers(&json!({"weekdays": ["someday"]}))["weekdays"], json!(["someday"]), "left to fail to read");
    }

    #[tokio::test]
    async fn the_model_makes_one_only_through_a_card() {
        let (state, _pool) = crate::api::test_support::test_chat_with_pool();
        let arguments = json!({"title": "朝のニュース", "prompt": "今日のニュースを 3 行で", "repeat": "daily", "time": "07:00", "time_zone": "Asia/Tokyo"});
        let preview: HostToolCall = serde_json::from_value(json!({"call_id": "c1", "name": "schedule_create", "arguments": arguments.clone(), "phase": "preview"})).unwrap();
        let carded = run_schedule_tool(&state, 1000, ScheduleTool::Create, &preview);
        assert!(matches!(carded, HostToolOutcome::Preview { .. }), "{carded:?}");
        assert!(state.app.ai_chat_store.schedules(1000).unwrap().is_empty(), "nothing made before the click");
        let execute: HostToolCall = serde_json::from_value(json!({"call_id": "c1", "name": "schedule_create", "arguments": arguments, "phase": "execute", "operation_ref": "{\"operation_id\":\"o1\"}"})).unwrap();
        let made = run_schedule_tool(&state, 1000, ScheduleTool::Create, &execute);
        assert!(matches!(made, HostToolOutcome::Done { .. }), "{made:?}");
        let rows = state.app.ai_chat_store.schedules(1000).unwrap();
        assert_eq!(rows.len(), 1);
        let listed = run_schedule_tool(&state, 1000, ScheduleTool::List, &serde_json::from_value(json!({"call_id": "c2", "name": "schedule_list", "arguments": {}, "phase": "execute"})).unwrap());
        let HostToolOutcome::Done { content, .. } = listed else { panic!() };
        assert!(content.contains(&rows[0].id) && content.contains("毎日 07:00 (Asia/Tokyo)"), "{content}");
    }
}
