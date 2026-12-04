//! The photo albums, as the chat's tools (github-issues-19-30-2026-12-04.md
//! #29): the user's albums, making one, renaming it, deleting it (with its
//! links) and putting photos in and out by their paths.
//!
//! A change is a card, as a write is (the user's decision of 12-04): full
//! access and "always allow" run it without a click. An album has no place in
//! the tree, so its card names none (`writes` empty) and a schedule's run
//! waits for its owner (schedule-unattended-access-2026-11-28.md). Photos go
//! in through `services::sharing::add_album_items`, as the screen's do: each
//! one the user sees in the photo index, and while the album is shared each
//! one the user may write (SR-57), under the album's lock (SC-38).

use super::share_tools::{app_card, sharing_words};
use super::*;
use crate::services::sharing::{normalize_album_asset_ids, normalize_album_description, normalize_album_title};
use crate::common::tool_policy::AppToolClass as P;
use ai_host_contract::contract::{HostApproval, HostPhase, HostToolCall, HostToolOutcome, HostToolSpec};
use ai_host_contract::schema::object_schema;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum AlbumTool {
    List,
    Create,
    Update,
    Delete,
    AddPhotos,
    RemovePhotos,
}

impl AlbumTool {
    pub(super) const ALL: &'static [AlbumTool] = &[AlbumTool::List, AlbumTool::Create, AlbumTool::Update, AlbumTool::Delete, AlbumTool::AddPhotos, AlbumTool::RemovePhotos];

    pub(super) fn named(name: &str) -> Option<Self> {
        Self::ALL.iter().copied().find(|tool| tool.name() == name)
    }

    pub(super) fn name(self) -> &'static str {
        match self {
            Self::List => "album_list",
            Self::Create => "album_create",
            Self::Update => "album_update",
            Self::Delete => "album_delete",
            Self::AddPhotos => "album_add_photos",
            Self::RemovePhotos => "album_remove_photos",
        }
    }

    fn asks(self) -> bool {
        !matches!(self, Self::List)
    }

    /// Whether the admin's settings offer it: the photo view on, and the
    /// policy of the app's tools (`app:photos`).
    fn offered(self, settings: &crate::common::settings::Settings) -> bool {
        settings.photo_explorer_enabled && settings.ai_tool_policy.allows(P::Photos.key(), self.name())
    }

    pub(super) fn guide(self) -> &'static [&'static str] {
        match self {
            Self::List => &["album_list は、利用者の写真のアルバム (id・名前・説明・枚数) を一覧します。album_* の道具と share_create (album:<id>) には、ここの id を渡します。"],
            Self::Create => &["album_create は、写真のアルバムを作ります。写真を入れるのは album_add_photos です。"],
            Self::Update => &["album_update は、アルバムの名前や説明を直します。変える項目だけを渡します。"],
            Self::Delete => &["album_delete は、アルバムを消します (写真そのものは消えません)。アルバムの共有リンクも一緒に消えます。"],
            Self::AddPhotos => &["album_add_photos は、写真や動画を path でアルバムに入れます。path は photo_search・list_files の結果のものです。共有中のアルバムには、利用者が書き込める写真だけを入れられます。"],
            Self::RemovePhotos => &["album_remove_photos は、写真を path でアルバムから外します (写真そのものは消えません)。"],
        }
    }

    fn spec(self) -> HostToolSpec {
        let album_id = json!({"type": "integer", "description": "album_list の id"});
        let paths = json!({"type": "array", "items": {"type": "string"}, "maxItems": MAX_PATHS, "description": "写真や動画の path (/ から始まる)"});
        let (description, parameters) = match self {
            Self::List => ("利用者の写真のアルバムを一覧します。", object_schema(json!({}), &[])),
            Self::Create => (
                "写真のアルバムを 1 つ作ります。",
                object_schema(json!({"title": {"type": "string", "description": "アルバムの名前"}, "description": {"type": "string", "description": "説明 (省ける)"}}), &["title"]),
            ),
            Self::Update => (
                "アルバムの名前や説明を直します。",
                object_schema(json!({"album_id": album_id, "title": {"type": "string", "description": "新しい名前"}, "description": {"type": "string", "description": "新しい説明 (空の文字で消す)"}}), &["album_id"]),
            ),
            Self::Delete => ("アルバムを 1 つ消します。", object_schema(json!({"album_id": album_id}), &["album_id"])),
            Self::AddPhotos => ("写真や動画をアルバムに入れます。", object_schema(json!({"album_id": album_id, "paths": paths}), &["album_id", "paths"])),
            Self::RemovePhotos => ("写真や動画をアルバムから外します。", object_schema(json!({"album_id": album_id, "paths": paths}), &["album_id", "paths"])),
        };
        HostToolSpec {
            approval: if self.asks() { HostApproval::Always } else { HostApproval::None },
            preview: self.asks(),
            ..HostToolSpec::new(self.name(), description, parameters)
        }
    }
}

/// How many photos one call puts in or takes out.
const MAX_PATHS: usize = 200;
/// How many albums the list names.
const LISTED_MAX: i64 = 200;

/// The tools a turn is offered.
pub(super) fn album_tools(state: &ServerChat) -> Vec<HostToolSpec> {
    let settings = state.settings.current();
    AlbumTool::ALL.iter().copied().filter(|tool| tool.offered(&settings)).map(AlbumTool::spec).collect()
}

fn store_failed(error: impl std::fmt::Display) -> HostToolOutcome {
    HostToolOutcome::failed(format!("アルバムを読み書きできませんでした: {error}"), true)
}

/// The photos at `paths` that `uid` sees, as their asset ids, and the paths
/// that are no photo of theirs.
fn assets_at(state: &ServerChat, uid: u32, paths: &[String]) -> (Vec<i64>, Vec<String>) {
    let mut ids = Vec::new();
    let mut missing = Vec::new();
    for path in paths {
        let asset = lookup_path(state, path, uid).ok().and_then(|inode| state.app.photo_store.get_asset_by_file_uuid(&inode.file_uuid).ok().flatten());
        match asset {
            Some(asset) if crate::services::photo_visibility::asset_visible_in_photo_index(&state.app, &asset, uid) => ids.push(asset.id),
            _ => missing.push(path.clone()),
        }
    }
    (ids, missing)
}

fn paths_of(arguments: &Value) -> Result<Vec<String>, String> {
    let paths: Vec<String> = arguments
        .get("paths")
        .and_then(Value::as_array)
        .map(|paths| paths.iter().filter_map(Value::as_str).map(str::trim).filter(|path| !path.is_empty()).map(normalize_virtual_path).collect())
        .unwrap_or_default();
    if paths.is_empty() {
        return Err("paths に写真の path を 1 つ以上渡してください。".to_string());
    }
    if paths.len() > MAX_PATHS {
        return Err(format!("1 回に {MAX_PATHS} 枚までです。分けて呼んでください。"));
    }
    Ok(paths)
}

/// A call of one of the tools, for `uid`: a card first for what changes something.
pub(super) async fn run_album_tool(state: &ServerChat, uid: u32, tool: AlbumTool, call: &HostToolCall) -> HostToolOutcome {
    if !tool.offered(&state.settings.current()) {
        return HostToolOutcome::failed(format!("{} は管理者が無効にしています", tool.name()), false);
    }
    let store = &state.app.photo_store;
    let approved = call.phase == HostPhase::Execute && call.operation_ref.is_some();
    let arguments = &call.arguments;
    let text_of = |key: &str| arguments.get(key).and_then(Value::as_str).map(str::to_string);
    let album_id = arguments.get("album_id").and_then(Value::as_i64);
    // The album a call names, the user's own.
    let album = || match album_id.map(|id| store.get_album(id, uid)) {
        Some(Ok(Some(album))) => Ok(album),
        Some(Err(error)) => Err(store_failed(error)),
        _ => Err(HostToolOutcome::failed("そのアルバムはありません。album_list の id を渡してください。", true)),
    };
    let none = (String::new(), String::new());
    match tool {
        AlbumTool::List => match store.list_albums(uid, LISTED_MAX, 0) {
            Ok(albums) if albums.is_empty() => HostToolOutcome::done("アルバムはありません。"),
            Ok(albums) => HostToolOutcome::done(
                albums
                    .iter()
                    .map(|album| format!("- id {} 「{}」 {} 枚{}", album.id, album.title, album.item_count, album.description.as_deref().map(|text| format!(" — {text}")).unwrap_or_default()))
                    .collect::<Vec<_>>()
                    .join("\n"),
            ),
            Err(error) => store_failed(error),
        },
        AlbumTool::Create => {
            let title = match normalize_album_title(&text_of("title").unwrap_or_default()) {
                Ok(title) => title,
                Err(words) => return HostToolOutcome::failed(format!("名前が受け付けられません: {words}"), true),
            };
            let description = match normalize_album_description(text_of("description")) {
                Ok(description) => description,
                Err(words) => return HostToolOutcome::failed(format!("説明が受け付けられません: {words}"), true),
            };
            if !approved {
                return app_card(tool.name(), call, none, format!("アルバム「{title}」を作ります"), format!("名前: {title}\n説明: {}", description.as_deref().unwrap_or("なし")), "", Vec::new());
            }
            match store.create_album(uid, title, description) {
                Ok(album) => HostToolOutcome::done(format!("アルバム「{}」を作りました (id {})。", album.title, album.id)),
                Err(error) => HostToolOutcome::failed(format!("作れませんでした: {error}"), true),
            }
        }
        AlbumTool::Update => {
            let current = match album() {
                Ok(album) => album,
                Err(failed) => return failed,
            };
            let title = match text_of("title") {
                Some(title) => match normalize_album_title(&title) {
                    Ok(title) => title,
                    Err(words) => return HostToolOutcome::failed(format!("名前が受け付けられません: {words}"), true),
                },
                None => current.title.clone(),
            };
            let description = match text_of("description") {
                Some(description) => match normalize_album_description(Some(description)) {
                    Ok(description) => description,
                    Err(words) => return HostToolOutcome::failed(format!("説明が受け付けられません: {words}"), true),
                },
                None => current.description.clone(),
            };
            if title == current.title && description == current.description {
                return HostToolOutcome::failed("変わる項目がありません。", true);
            }
            if !approved {
                return app_card(tool.name(), call, none, format!("アルバム「{}」を直します", current.title), format!("名前: {} → {title}\n説明: {} → {}", current.title, current.description.as_deref().unwrap_or("なし"), description.as_deref().unwrap_or("なし")), "", Vec::new());
            }
            match store.update_album(current.id, uid, title, description) {
                Ok(Some(album)) => HostToolOutcome::done(format!("アルバム「{}」を直しました。", album.title)),
                Ok(None) => HostToolOutcome::failed("そのアルバムはもうありません。", false),
                Err(error) => HostToolOutcome::failed(format!("直せませんでした: {error}"), true),
            }
        }
        AlbumTool::Delete => {
            let current = match album() {
                Ok(album) => album,
                Err(failed) => return failed,
            };
            if !approved {
                return app_card(tool.name(), call, none, format!("アルバム「{}」を消します", current.title), format!("{} ({} 枚)。写真そのものは消えません。", current.title, current.item_count), "アルバムの共有リンクも一緒に消えます。", Vec::new());
            }
            match crate::services::sharing::delete_album(&state.app, uid, current.id) {
                Ok(true) => HostToolOutcome::done(format!("アルバム「{}」を消しました。", current.title)),
                Ok(false) => HostToolOutcome::done("そのアルバムはもうありません。"),
                Err(error) => HostToolOutcome::failed(sharing_words(&error), true),
            }
        }
        AlbumTool::AddPhotos | AlbumTool::RemovePhotos => {
            let current = match album() {
                Ok(album) => album,
                Err(failed) => return failed,
            };
            let paths = match paths_of(arguments) {
                Ok(paths) => paths,
                Err(words) => return HostToolOutcome::failed(words, true),
            };
            let (ids, missing) = assets_at(state, uid, &paths);
            if !missing.is_empty() {
                return HostToolOutcome::failed(format!("写真として見つからない path があります: {}。photo_search・list_files の path を渡してください。", missing.join("、")), true);
            }
            let ids = match normalize_album_asset_ids(ids) {
                Ok(ids) => ids,
                Err(words) => return HostToolOutcome::failed(words.to_string(), true),
            };
            let adds = tool == AlbumTool::AddPhotos;
            if !approved {
                let summary = format!("アルバム「{}」{} {} 枚{}", current.title, if adds { "に" } else { "から" }, ids.len(), if adds { "入れます" } else { "外します" });
                return app_card(tool.name(), call, none, summary, paths.join("\n"), "", Vec::new());
            }
            let changed = if adds {
                crate::services::sharing::add_album_items(&state.app, uid, current.id, &ids).await.map_err(|error| sharing_words(&error))
            } else {
                store.remove_album_items(current.id, uid, &ids).map_err(|error| format!("外せませんでした: {error}"))
            };
            match changed {
                Ok(count) => HostToolOutcome::done(format!("アルバム「{}」{} {count} 枚{}。", current.title, if adds { "に" } else { "から" }, if adds { "入れました" } else { "外しました" })),
                Err(words) => HostToolOutcome::failed(words, true),
            }
        }
    }
}
