//! Share links and published pages, as the chat's tools
//! (github-issues-19-30-2026-12-04.md #26): a link to a file, a folder, an
//! album or this conversation, the user's links and pages, taking one away,
//! and a folder published as a web page.
//!
//! - **The checks are the screen's.** Every change goes through
//!   `services::sharing`, as the API's handlers do: sharing or publishing
//!   switched on, Write on what is shared, the quotas, the password's hash,
//!   one's own link with the same settings handed back.
//! - **A change is a card, as a write is** (the user's decision of 12-04).
//!   Full access and "always allow" run it without a click. The card says the
//!   place it shares (`writes`): a schedule allowed to write there runs it,
//!   and one of an album or of the conversation, which has no place, waits
//!   for its owner (schedule-unattended-access-2026-11-28.md).
//! - **What a click runs is what the card showed.** The card pins the target
//!   it resolved (the path, the album, the conversation, the token, the
//!   slug); the click reads it back from there, not from a new reading of the
//!   arguments.

use super::*;
use crate::common::tool_policy::AppToolClass as P;
use crate::services::sharing::{self as sharing, ShareAsk, SharingError};
use ai_host_contract::contract::{HostApproval, HostPhase, HostToolCall, HostToolOutcome, HostToolSpec};
use ai_host_contract::schema::object_schema;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum ShareTool {
    Create,
    List,
    Delete,
    PagePublish,
    PageUnpublish,
}

impl ShareTool {
    pub(super) const ALL: &'static [ShareTool] = &[ShareTool::Create, ShareTool::List, ShareTool::Delete, ShareTool::PagePublish, ShareTool::PageUnpublish];

    pub(super) fn named(name: &str) -> Option<Self> {
        Self::ALL.iter().copied().find(|tool| tool.name() == name)
    }

    pub(super) fn name(self) -> &'static str {
        match self {
            Self::Create => "share_create",
            Self::List => "share_list",
            Self::Delete => "share_delete",
            Self::PagePublish => "page_publish",
            Self::PageUnpublish => "page_unpublish",
        }
    }

    fn asks(self) -> bool {
        !matches!(self, Self::List)
    }

    /// Whether the admin's settings offer it: the links' tools while sharing is
    /// on, the pages' while publishing is (the list while either is), and the
    /// policy of the app's tools (`app:files`).
    fn offered(self, settings: &crate::common::settings::Settings) -> bool {
        let switch = match self {
            Self::Create | Self::Delete => settings.allow_sharing,
            Self::PagePublish | Self::PageUnpublish => settings.allow_publishing,
            Self::List => settings.allow_sharing || settings.allow_publishing,
        };
        switch && settings.ai_tool_policy.allows(P::Files.key(), self.name())
    }

    pub(super) fn guide(self) -> &'static [&'static str] {
        match self {
            Self::Create => &["share_create は、ファイル・フォルダ (target に / から始まる path)・写真のアルバム (album:<id>)・この会話 (chat) の共有リンクを作ります。リンクを知っている人は誰でもログインせずに開けるので、利用者が頼んだときだけ使います。password・expires_in_hours は利用者が言ったときだけ渡します。allow_write (訪問者がアップロードできる) と allow_photo_mode (写真の表示) はフォルダだけです。同じ設定の自分のリンクがあれば、それが返ります。結果の URL を利用者に伝えてください。"],
            Self::List => &["share_list は、利用者が作った共有リンク (何を共有しているか・期限・パスワードの有無) と公開ページを一覧します。share_delete・page_unpublish の前に、ここで token・slug を確かめます。"],
            Self::Delete => &["share_delete は、共有リンクを token (または共有の URL) で消します。消したリンクは誰も開けなくなります。"],
            Self::PagePublish => &["page_publish は、ファイルかフォルダを Web ページとして /pages/<slug>/ に公開します (フォルダの index.html が入口になります)。URL を知っている人は誰でもログインせずに見られるので、利用者が頼んだときだけ使います。slug は英数字と . _ - だけです。"],
            Self::PageUnpublish => &["page_unpublish は、公開ページを slug で取り下げます。"],
        }
    }

    fn spec(self) -> HostToolSpec {
        let (description, parameters) = match self {
            Self::Create => (
                "ファイル・フォルダ・アルバム・この会話の共有リンクを作ります。",
                object_schema(
                    json!({
                        "target": {"type": "string", "description": "共有するもの: / から始まるファイルかフォルダの path、album:<アルバムの id>、この会話は chat"},
                        "password": {"type": "string", "description": "開くときのパスワード。利用者が言ったときだけ"},
                        "expires_in_hours": {"type": "integer", "minimum": 1, "maximum": MAX_EXPIRY_HOURS, "description": "何時間で切れるか。省くと期限なし"},
                        "allow_write": {"type": "boolean", "description": "フォルダだけ: 訪問者がアップロード・編集できる"},
                        "allow_photo_mode": {"type": "boolean", "description": "フォルダだけ: 写真の一覧として見せる"}
                    }),
                    &["target"],
                ),
            ),
            Self::List => ("利用者の共有リンクと公開ページを一覧します。", object_schema(json!({}), &[])),
            Self::Delete => (
                "共有リンクを 1 つ消します。",
                object_schema(json!({"token": {"type": "string", "description": "share_list の token、または共有の URL (/share/<token>)"}}), &["token"]),
            ),
            Self::PagePublish => (
                "ファイルかフォルダを Web ページとして公開します。",
                object_schema(
                    json!({
                        "path": {"type": "string", "description": "公開するファイルかフォルダの path (/ から始まる)"},
                        "slug": {"type": "string", "description": "URL の名前 (/pages/<slug>/)。英数字と . _ - だけ、128 字まで"},
                        "password": {"type": "string", "description": "見るときのパスワード。利用者が言ったときだけ"},
                        "expires_in_hours": {"type": "integer", "minimum": 1, "maximum": MAX_EXPIRY_HOURS, "description": "何時間で取り下げるか。省くと期限なし"}
                    }),
                    &["path", "slug"],
                ),
            ),
            Self::PageUnpublish => (
                "公開ページを 1 つ取り下げます。",
                object_schema(json!({"slug": {"type": "string", "description": "share_list の slug"}}), &["slug"]),
            ),
        };
        HostToolSpec {
            approval: if self.asks() { HostApproval::Always } else { HostApproval::None },
            preview: self.asks(),
            ..HostToolSpec::new(self.name(), description, parameters)
        }
    }
}

/// Ten years, the longest expiry a call asks for.
const MAX_EXPIRY_HOURS: u64 = 24 * 365 * 10;

/// How many links and pages the list names.
const LISTED_MAX: usize = 100;

/// The tools a turn is offered.
pub(super) fn share_tools(state: &ServerChat) -> Vec<HostToolSpec> {
    let settings = state.settings.current();
    ShareTool::ALL.iter().copied().filter(|tool| tool.offered(&settings)).map(ShareTool::spec).collect()
}

/// A card of the app's tools that are not the files': the call's arguments,
/// the target it resolved (`target_path`, `target_name`, which the click reads
/// back) and the places it writes (none for what has no place: such a card
/// waits for its owner in a schedule's run).
pub(super) fn app_card(name: &str, call: &HostToolCall, target: (String, String), summary: String, detail: String, warning: &str, writes: Vec<String>) -> HostToolOutcome {
    let pending = app_operation(name, call, target, &summary, detail, warning, writes);
    app_card_of(name, call, &summary, pending)
}

/// The operation of [`app_card`], for a tool that pins more on it before it is a card.
pub(super) fn app_operation(name: &str, call: &HostToolCall, target: (String, String), summary: &str, detail: String, warning: &str, writes: Vec<String>) -> Value {
    let mut pending = pending_operation(name, call.arguments.clone(), target.0, target.1, summary.to_string(), warning);
    if let Some(object) = pending.as_object_mut() {
        object.insert(ai_harness::approval::WRITES_FIELD.to_string(), json!(writes));
    }
    if let Some(shown) = pending.get_mut("preview").and_then(Value::as_object_mut) {
        shown.insert("arguments".to_string(), Value::String(detail));
    }
    pending
}

pub(super) fn app_card_of(name: &str, call: &HostToolCall, summary: &str, pending: Value) -> HostToolOutcome {
    answer_of(name, ToolResult::pending(name, &call.call_id, 0, format!("{summary}。ユーザーの確認待ちです。"), pending))
}

/// The target a card pinned (`target.path`, `target.name`), on its click.
pub(super) fn pinned_target(call: &HostToolCall) -> Option<(String, String)> {
    let pinned: Value = serde_json::from_str(call.operation_ref.as_deref()?).ok()?;
    let at = |key: &str| pinned.pointer(&format!("/target/{key}")).and_then(Value::as_str).map(str::to_string);
    Some((at("path")?, at("name").unwrap_or_default()))
}

/// What the model is told of a refusal of the sharing service.
pub(super) fn sharing_words(error: &SharingError) -> String {
    match error {
        SharingError::Disabled(_) => "管理者が共有 (または公開) を止めています。".to_string(),
        SharingError::NotFound(_) => "見つかりません (見えないものも同じに言います)。path・id・token を確かめてください。".to_string(),
        SharingError::Denied(_) => "権限がありません。共有・公開には、そのものへの書き込みの権限が要ります。".to_string(),
        SharingError::Invalid(words) => format!("受け付けられません: {words}"),
        SharingError::Conflict(words) => format!("その名前は使われています: {words}"),
        SharingError::TooMany(_) => "共有リンクが多すぎます。要らないものを share_delete で消してから作ってください。".to_string(),
        SharingError::AlbumPhotoNotWritable => "共有中 (または共有する) アルバムには、利用者が書き込める写真だけを入れられます。".to_string(),
        SharingError::Failed(words) => format!("保存できませんでした: {words}"),
    }
}

fn refused(error: SharingError) -> HostToolOutcome {
    let retryable = matches!(error, SharingError::Invalid(_) | SharingError::Conflict(_) | SharingError::NotFound(_));
    HostToolOutcome::failed(sharing_words(&error), retryable)
}

/// The address a visitor opens `path` (`/share/<token>`, `/pages/<slug>/`) at:
/// the site's public address when the setup gave one, else the path on this site.
fn address(path: &str) -> String {
    match crate::common::deployment::app_public_url() {
        Some(origin) => format!("{origin}{path}"),
        None => path.to_string(),
    }
}

fn expiry_words(expires_at: Option<u64>) -> String {
    match expires_at.and_then(|at| chrono::DateTime::<chrono::Utc>::from_timestamp(at as i64, 0)) {
        Some(at) => format!("{} まで", at.to_rfc3339()),
        None => "期限なし".to_string(),
    }
}

fn hours_of(arguments: &Value) -> Option<u64> {
    arguments.get("expires_in_hours").and_then(Value::as_u64).map(|hours| hours.clamp(1, MAX_EXPIRY_HOURS))
}

fn ask_of(arguments: &Value) -> ShareAsk {
    let flag = |key: &str| arguments.get(key).and_then(Value::as_bool).unwrap_or(false);
    ShareAsk {
        password: arguments.get("password").and_then(Value::as_str).map(str::to_string).filter(|password| !password.is_empty()),
        expires_in_seconds: hours_of(arguments).map(|hours| hours * 3600),
        allow_write: flag("allow_write"),
        allow_photo_mode: flag("allow_photo_mode"),
    }
}

/// What `share_create` shares, as the card pins it: a path, `album:<id>` or
/// `chat:<conversation>`.
enum Target {
    Path(String),
    Album(i64),
    Chat(String),
}

impl Target {
    /// The model's `target` (`chat` is the conversation the call runs in).
    fn asked(raw: &str, session: Option<&str>) -> Result<Self, String> {
        let raw = raw.trim();
        if raw.starts_with('/') {
            return Ok(Self::Path(normalize_virtual_path(raw)));
        }
        if let Some(id) = raw.strip_prefix("album:") {
            return id.trim().parse().map(Self::Album).map_err(|_| "album: の後ろにはアルバムの id (数字) を書きます。album_list で引けます。".to_string());
        }
        if raw == "chat" || raw == "conversation" {
            return session.map(|session| Self::Chat(session.to_string())).ok_or_else(|| "この会話の外では chat を共有できません。".to_string());
        }
        if let Some(session) = raw.strip_prefix("chat:").filter(|session| !session.trim().is_empty()) {
            return Ok(Self::Chat(session.trim().to_string()));
        }
        Err("target には / から始まる path、album:<id>、chat のどれかを渡します。".to_string())
    }

    fn pinned(&self) -> String {
        match self {
            Self::Path(path) => path.clone(),
            Self::Album(id) => format!("album:{id}"),
            Self::Chat(session) => format!("chat:{session}"),
        }
    }
}

/// A call of one of the tools, for `uid`, in the conversation `session` (none
/// on a card's click outside the turn): a card first for what changes something.
pub(super) async fn run_share_tool(state: &ServerChat, uid: u32, session: Option<&str>, tool: ShareTool, call: &HostToolCall) -> HostToolOutcome {
    if !tool.offered(&state.settings.current()) {
        return HostToolOutcome::failed(format!("{} は管理者が無効にしています", tool.name()), false);
    }
    let app = &state.app;
    let approved = call.phase == HostPhase::Execute && call.operation_ref.is_some();
    let text_of = |key: &str| call.arguments.get(key).and_then(Value::as_str).unwrap_or_default().trim().to_string();
    match tool {
        ShareTool::List => list(state, uid),
        ShareTool::Create => {
            if approved {
                let Some((pinned, _)) = pinned_target(call) else {
                    return HostToolOutcome::failed("カードの対象が読めません。", false);
                };
                let made = match Target::asked(&pinned, None) {
                    Ok(Target::Path(path)) => match lookup_path(state, &path, uid) {
                        Ok(inode) => sharing::create_tree_share(app, uid, inode.id, ask_of(&call.arguments)).await,
                        Err(missing) => return HostToolOutcome::failed(missing.to_string(), true),
                    },
                    Ok(Target::Album(id)) => sharing::create_album_share(app, uid, id, ask_of(&call.arguments)).await,
                    Ok(Target::Chat(session)) => sharing::create_chat_share(app, uid, &session, ask_of(&call.arguments)).await,
                    Err(words) => return HostToolOutcome::failed(words, false),
                };
                return match made {
                    Ok(made) => {
                        let url = address(&format!("/share/{}", made.share.token));
                        let again = if made.reused { "同じ設定の既存のリンクです。" } else { "" };
                        HostToolOutcome::Done {
                            content: format!("共有リンク: {url} ({}、パスワード{})。{again}token は {}。", expiry_words(made.share.expires_at), if made.share.password_hash.is_some() { "あり" } else { "なし" }, made.share.token),
                            summary: Some(format!("共有リンクを作った: {pinned}")),
                            sources: Vec::new(),
                            images: Vec::new(),
                            data: Some(json!({"share": {"url": url, "token": made.share.token, "target": pinned, "expires_at": made.share.expires_at, "reused": made.reused}})),
                            files: Vec::new(),
                        }
                    }
                    Err(error) => refused(error),
                };
            }
            let target = match Target::asked(&text_of("target"), session) {
                Ok(target) => target,
                Err(words) => return HostToolOutcome::failed(words, true),
            };
            let ask = ask_of(&call.arguments);
            let (shown, writes) = match &target {
                Target::Path(path) => {
                    let inode = match lookup_path(state, path, uid) {
                        Ok(inode) => inode,
                        Err(missing) => return HostToolOutcome::failed(missing.to_string(), true),
                    };
                    if !app.files.policy().may_write(&inode, uid) {
                        return refused(SharingError::Denied(""));
                    }
                    if (ask.allow_write || ask.allow_photo_mode) && inode.kind != FileKind::Directory {
                        return HostToolOutcome::failed("allow_write と allow_photo_mode はフォルダだけに使えます。", true);
                    }
                    (path.clone(), vec![path.clone()])
                }
                Target::Album(id) => match app.photo_store.get_album(*id, uid) {
                    Ok(Some(album)) => (format!("アルバム「{}」", album.title), Vec::new()),
                    _ => return refused(SharingError::NotFound("")),
                },
                Target::Chat(id) => match app.ai_chat_store.get_session(id, uid) {
                    Ok(Some(chat)) => (format!("会話「{}」", chat.title), Vec::new()),
                    _ => return refused(SharingError::NotFound("")),
                },
            };
            let mut detail = vec![format!("共有するもの: {shown}"), format!("期限: {}", hours_of(&call.arguments).map(|hours| format!("{hours} 時間")).unwrap_or_else(|| "なし".into()))];
            detail.push(format!("パスワード: {}", if ask.password.is_some() { "あり" } else { "なし" }));
            if ask.allow_write {
                detail.push("訪問者の書き込み: 許す".to_string());
            }
            let warning = if matches!(target, Target::Chat(_)) { CHAT_LINK_WARNING } else { LINK_WARNING };
            app_card(tool.name(), call, (target.pinned(), shown.clone()), format!("{shown} の共有リンクを作ります"), detail.join("\n"), warning, writes)
        }
        ShareTool::Delete => {
            if approved {
                let Some((token, _)) = pinned_target(call) else {
                    return HostToolOutcome::failed("カードの対象が読めません。", false);
                };
                return match sharing::delete_share(app, uid, &token) {
                    Ok(Some(_)) => HostToolOutcome::done("共有リンクを消しました。もう誰も開けません。"),
                    Ok(None) => HostToolOutcome::done("その共有リンクはもうありません。"),
                    Err(error) => refused(error),
                };
            }
            let asked = text_of("token");
            let token = asked.rsplit("/share/").next().unwrap_or(&asked).trim_matches('/').to_string();
            let share = match sharing::resolve_share_token_or_handle(app, &token) {
                Ok(Some(share)) => share,
                Ok(None) => return HostToolOutcome::failed(format!("共有リンク {token} はありません。share_list の token を渡してください。"), true),
                Err(error) => return refused(error),
            };
            if !sharing::may_delete_share(app, uid, &share) {
                return refused(SharingError::Denied(""));
            }
            let (shown, writes) = share_target_words(state, uid, &share.target);
            // The handle, not the token: one who may revoke a link of a folder they may
            // write is not its creator, and the token acts with the creator's rights.
            app_card(tool.name(), call, (crate::common::util::share_handle(&share.token), shown.clone()), format!("{shown} の共有リンクを消します"), format!("共有しているもの: {shown}\n{}", expiry_words(share.expires_at)), "消したリンクは誰も開けなくなります。", writes)
        }
        ShareTool::PagePublish => {
            if approved {
                let Some((path, slug)) = pinned_target(call) else {
                    return HostToolOutcome::failed("カードの対象が読めません。", false);
                };
                let inode = match lookup_path(state, &path, uid) {
                    Ok(inode) => inode,
                    Err(missing) => return HostToolOutcome::failed(missing.to_string(), true),
                };
                let password = call.arguments.get("password").and_then(Value::as_str);
                return match sharing::publish_page(app, uid, &slug, inode.id, password, hours_of(&call.arguments).map(|hours| hours * 3600)) {
                    Ok(page) => {
                        let url = address(&format!("/pages/{}/", page.slug));
                        HostToolOutcome::Done {
                            content: format!("公開しました: {url} ({}、パスワード{})。", expiry_words(page.expires_at), if page.password_hash.is_some() { "あり" } else { "なし" }),
                            summary: Some(format!("ページを公開した: {path}")),
                            sources: Vec::new(),
                            images: Vec::new(),
                            data: Some(json!({"page": {"url": url, "slug": page.slug, "path": path, "expires_at": page.expires_at}})),
                            files: Vec::new(),
                        }
                    }
                    Err(error) => refused(error),
                };
            }
            let path = normalize_virtual_path(&text_of("path"));
            let slug = text_of("slug");
            if !sharing::slug_is_valid(&slug) {
                return HostToolOutcome::failed("slug は英数字と . _ - だけで、128 字までです。", true);
            }
            let inode = match lookup_path(state, &path, uid) {
                Ok(inode) => inode,
                Err(missing) => return HostToolOutcome::failed(missing.to_string(), true),
            };
            if !app.files.policy().may_write(&inode, uid) {
                return refused(SharingError::Denied(""));
            }
            if let Ok(Some(existing)) = app.system.get_page(&slug) {
                if existing.inode_id != inode.id || (existing.owner_uid != uid && !app.is_admin_uid(uid)) {
                    return HostToolOutcome::failed(format!("slug「{slug}」は別の公開に使われています。別の slug にしてください。"), true);
                }
            }
            let detail = format!("公開するもの: {path}\nURL: {}\n期限: {}", address(&format!("/pages/{slug}/")), hours_of(&call.arguments).map(|hours| format!("{hours} 時間")).unwrap_or_else(|| "なし".into()));
            app_card(tool.name(), call, (path.clone(), slug.clone()), format!("{path} を /pages/{slug}/ に公開します"), detail, PAGE_WARNING, vec![path])
        }
        ShareTool::PageUnpublish => {
            if approved {
                let Some((_, slug)) = pinned_target(call) else {
                    return HostToolOutcome::failed("カードの対象が読めません。", false);
                };
                return match sharing::unpublish_page(app, uid, &slug) {
                    Ok(()) => HostToolOutcome::done(format!("/pages/{slug}/ を取り下げました。")),
                    Err(error) => refused(error),
                };
            }
            let slug = text_of("slug");
            let page = match app.system.get_page(&slug) {
                Ok(Some(page)) if page.owner_uid == uid || app.is_admin_uid(uid) => page,
                Ok(_) => return HostToolOutcome::failed(format!("公開ページ {slug} はありません。share_list の slug を渡してください。"), true),
                Err(error) => return HostToolOutcome::failed(format!("公開ページを読めませんでした: {error}"), true),
            };
            let path = app.metadata.full_path(page.inode_id).ok();
            let shown = path.clone().unwrap_or_else(|| format!("/pages/{slug}/"));
            app_card(tool.name(), call, (shown.clone(), slug.clone()), format!("/pages/{slug}/ を取り下げます"), format!("公開しているもの: {shown}"), "取り下げたページは誰も見られなくなります。", path.into_iter().collect())
        }
    }
}

/// The warning of a card that makes a link.
const LINK_WARNING: &str = "リンクを知っている人は誰でも、ログインせずに開けます。";
/// The same, of a conversation: a link to one shows it as it is when the link
/// is opened (chat-share-link-2026-11-22.md).
const CHAT_LINK_WARNING: &str = "リンクを知っている人は誰でも、ログインせずに開けます。この後に増えるメッセージとファイル (この会話で動く予定の結果も) も見えます。";
/// The warning of a card that publishes a page.
const PAGE_WARNING: &str = "公開したページは、URL を知っている人が誰でもログインせずに見られます。";

/// What a share shares, in words, and the place a card that changes it names
/// (a file's or folder's path; none for an album or a conversation).
fn share_target_words(state: &ServerChat, uid: u32, target: &crate::common::metadata::ShareTarget) -> (String, Vec<String>) {
    use crate::common::metadata::ShareTarget;
    let app = &state.app;
    match target {
        ShareTarget::Tree(ino) => match app.metadata.full_path(*ino) {
            Ok(path) => (path.clone(), vec![path]),
            Err(_) => (format!("ファイル {ino}"), Vec::new()),
        },
        ShareTarget::Album(id) => match app.photo_store.get_album(*id, uid) {
            Ok(Some(album)) => (format!("アルバム「{}」 (album:{id})", album.title), Vec::new()),
            _ => (format!("album:{id}"), Vec::new()),
        },
        ShareTarget::Chat(session) => match app.ai_chat_store.get_session(session, uid) {
            Ok(Some(chat)) => (format!("会話「{}」", chat.title), Vec::new()),
            _ => ("会話".to_string(), Vec::new()),
        },
    }
}

/// `share_list`: the user's own links and pages.
fn list(state: &ServerChat, uid: u32) -> HostToolOutcome {
    let app = &state.app;
    let settings = state.settings.current();
    let mut lines = Vec::new();
    if settings.allow_sharing {
        match app.system.list_all_shares() {
            Ok(shares) => {
                let mine: Vec<_> = shares.into_iter().filter(|share| share.created_by == uid).collect();
                lines.push(format!("共有リンク ({} 件):", mine.len()));
                for share in mine.iter().take(LISTED_MAX) {
                    let (shown, _) = share_target_words(state, uid, &share.target);
                    lines.push(format!(
                        "- token {} {} → {} ({}、パスワード{}{})",
                        share.token,
                        address(&format!("/share/{}", share.token)),
                        shown,
                        expiry_words(share.expires_at),
                        if share.password_hash.is_some() { "あり" } else { "なし" },
                        if share.allow_write { "、書き込み可" } else { "" }
                    ));
                }
            }
            Err(error) => return HostToolOutcome::failed(format!("共有リンクを読めませんでした: {error}"), true),
        }
    }
    if settings.allow_publishing {
        match app.system.list_pages() {
            Ok(pages) => {
                let mine: Vec<_> = pages.into_iter().filter(|page| page.owner_uid == uid).collect();
                lines.push(format!("公開ページ ({} 件):", mine.len()));
                for page in mine.iter().take(LISTED_MAX) {
                    let path = app.metadata.full_path(page.inode_id).unwrap_or_else(|_| format!("ファイル {}", page.inode_id));
                    lines.push(format!("- slug {} {} → {} ({}、パスワード{})", page.slug, address(&format!("/pages/{}/", page.slug)), path, expiry_words(page.expires_at), if page.password_hash.is_some() { "あり" } else { "なし" }));
                }
            }
            Err(error) => return HostToolOutcome::failed(format!("公開ページを読めませんでした: {error}"), true),
        }
    }
    HostToolOutcome::done(lines.join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A link to a conversation shows what is said in it later, and its card says so.
    #[tokio::test]
    async fn the_card_of_a_conversations_link_says_what_comes_later_is_seen_too() {
        let state = crate::api::test_support::test_chat();
        let mut layer = state.settings.stored();
        layer.allow_sharing = Some(true);
        state.settings.save(&layer).unwrap();
        let session = state.app.ai_chat_store.create_session(1000, None, None).unwrap();
        let call: HostToolCall = serde_json::from_value(json!({"call_id": "c1", "name": "share_create", "arguments": {"target": "chat"}, "phase": "preview"})).unwrap();
        let outcome = run_share_tool(&state, 1000, Some(&session.id), ShareTool::Create, &call).await;
        let HostToolOutcome::Preview { card, .. } = outcome else { panic!("a card") };
        let warning = card.fields.unwrap()["preview"]["warning"].as_str().unwrap().to_string();
        assert!(warning.contains("ログインせずに") && warning.contains("この後に増えるメッセージとファイル"), "{warning}");
    }
}
