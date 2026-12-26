//! The one way the file tree and file contents change
//! (architecture-review-2026-10-16.md 段 S).
//!
//! Every entrance (the Web API, a share's visitors, WebDAV, WOPI, the editor,
//! the AI chat, the jobs, and the mount) changes the tree through
//! [`FileOps`]. Each operation runs the same steps: [`Policy`] authorizes, the
//! store changes the tree in one transaction, and the effects follow (the
//! event by the inode's kind, the content's writer, one audit row, the
//! visibility above it). The entrances used to put those steps together
//! themselves, and each new one copied them with something missing (AR-10).

pub mod actor;
pub mod attributes;
mod benchmark;
pub mod copy;
pub mod create;
mod delete;
mod effects;
pub mod lifecycle;
pub mod mkdir;
pub mod mounts;
pub mod names;
pub mod new_child;
pub mod ops_log;
pub mod overwrite;
pub mod policy;
mod read;
pub mod reconcile;
mod rename;
mod rewrite;
pub mod staging;

pub use actor::{Actor, OpCtx, Source};
pub use copy::{CopyDepth, CopyName};
pub use create::{Contents, Origin, Written};
pub use new_child::NewChild;
pub use policy::Policy;

use crate::common::admin::AdminResolver;
use crate::common::event::FsEvent;
use crate::storage::sources::Sources;
use crate::storage::tree::TreeStore;
use std::collections::HashMap;
use std::sync::Arc;
use tokio::sync::broadcast;

/// What a test runs between an authorization and the change it allows
/// ([`FileOps::after_authorized`]).
#[cfg(test)]
pub(crate) type AuthorizedHook = Arc<dyn Fn(&str) + Send + Sync>;

pub struct FileOps {
    metadata: Arc<TreeStore>,
    /// The audit log and the published pages (what is not the tree's).
    system: Arc<crate::stores::system_store::SystemStore>,
    /// Where the content of each inode is: the native store, or a mount's
    /// source.
    sources: Arc<Sources>,
    /// The event bus, quiet for the benchmark folder ([`FileOps::announce`]).
    bus: Arc<crate::common::event::EventBus>,
    policy: Policy,
    /// One turn per file whose content is being written ([`Self::content_turn`]).
    turns: parking_lot::Mutex<HashMap<u64, Arc<parking_lot::Mutex<()>>>>,
    /// The inodes of external mounts whose name the source took away,
    /// waiting to be found under another name ([`Self::reconcile_folder`]).
    vanished: parking_lot::Mutex<HashMap<u64, reconcile::Vanished>>,
    /// When each folder of an external mount was last compared with its
    /// source.
    compared: parking_lot::Mutex<HashMap<u64, std::time::Instant>>,
    /// What of a remote mount could not be listed a moment ago
    /// ([`Self::reconcile_before_listing`]).
    unanswered: parking_lot::Mutex<HashMap<reconcile::Unanswered, std::time::Instant>>,
    /// When an inode whose last name went is removed: now, or at the last
    /// close of the mount's handles on it.
    lifecycle: lifecycle::InodeLifecycle,
    /// What the mount's changes leave in the audit log (FS_AUDIT_LEVEL,
    /// switched live from the settings): the other entrances always leave
    /// their rows.
    mount_audit: Arc<crate::common::audit::AuditLevelHandle>,
    /// Tests only: see [`FileOps::after_authorized`].
    #[cfg(test)]
    pub(crate) after_authorized_hook: parking_lot::Mutex<Option<AuthorizedHook>>,
}

impl FileOps {
    pub fn new(
        sources: Arc<Sources>,
        system: Arc<crate::stores::system_store::SystemStore>,
        events: broadcast::Sender<FsEvent>,
        admins: Arc<AdminResolver>,
        mount_audit: Arc<crate::common::audit::AuditLevelHandle>,
    ) -> Self {
        let metadata = sources.tree().clone();
        let lifecycle = lifecycle::InodeLifecycle::new(sources.clone());
        let bus = Arc::new(crate::common::event::EventBus::new(events));
        if let Some(folder) = system
            .get_system_param(benchmark::BENCHMARK_FOLDER_PARAM)
            .ok()
            .flatten()
            .and_then(|ino| ino.parse().ok())
        {
            bus.set_quiet_folder(folder);
        }
        // The tree's news of readers goes out quiet for the folder too.
        metadata.announce_visibility_to(bus.clone());
        Self {
            policy: Policy::new(admins, metadata.clone()),
            metadata,
            system,
            sources,
            bus,
            turns: Default::default(),
            vanished: Default::default(),
            compared: Default::default(),
            unanswered: Default::default(),
            lifecycle,
            mount_audit,
            #[cfg(test)]
            after_authorized_hook: parking_lot::Mutex::new(None),
        }
    }

    pub fn sources(&self) -> &Arc<Sources> {
        &self.sources
    }

    pub fn lifecycle(&self) -> &lifecycle::InodeLifecycle {
        &self.lifecycle
    }

    pub fn system(&self) -> &Arc<crate::stores::system_store::SystemStore> {
        &self.system
    }

    pub fn mount_audit(&self) -> &Arc<crate::common::audit::AuditLevelHandle> {
        &self.mount_audit
    }

    /// The turn of `ino`'s content. The writes of one file's content (a
    /// save, an overwrite, a rewrite) take turns, so a rewrite edits the
    /// content no other write is replacing meanwhile (PA-149). Turns nobody
    /// holds are forgotten, so the map stays small.
    pub(crate) fn content_turn(&self, ino: u64) -> Arc<parking_lot::Mutex<()>> {
        let mut turns = self.turns.lock();
        turns.retain(|_, turn| Arc::strong_count(turn) > 1);
        turns.entry(ino).or_default().clone()
    }

    pub fn policy(&self) -> &Policy {
        &self.policy
    }

    pub(crate) fn metadata(&self) -> &TreeStore {
        self.metadata.as_ref()
    }

    /// Where the jobs write what failed (`fsops::ops_log`).
    pub fn ops_log(&self) -> ops_log::OpsLog {
        ops_log::OpsLog::new(self.system.clone(), self.metadata.clone())
    }

}

#[cfg(test)]
mod tests {
    use crate::common::source_scan::{production_lines, rust_sources};
    use std::collections::BTreeMap;

    /// Where the tree's writes and the file events belong: here, and in the
    /// stores under it.
    const HOME: &[&str] = &["src/fsops/", "src/storage/", "src/stores/", "core/src/metadata.rs", "src/api/test_support.rs"];

    /// Files that build a file event for something other than the bus.
    const REBUILDS_EVENTS: &[(&str, &str)] =
        &[("src/api/system.rs", "the browser's event stream sends a deletion without its name")];

    /// The store's functions that change the tree or a file's content.
    const TREE_WRITES: &[&str] = &[
        "import_file",
        "import_temp_file",
        "create_directory",
        "replace_file_contents",
        "replace_file_contents_from_file",
        "remove_inode_data",
        "note_content_writer",
        "create_linked_inode",
        "create_linked_file",
        "link_child",
        "link_existing_child",
        "unlink_child_if",
        "unlink_files_if",
        "remove_empty_directory",
        "rename_entry_if",
        "create_mount",
        "place_mount",
        "remove_mount_row",
        "detach_name",
        "update_inode",
        "unlink_child",
        "rename_entry",
    ];

    /// The events that say the tree or a file changed. Effects sends them,
    /// by the inode's kind (AR-13).
    const TREE_EVENTS: &[&str] =
        &["FileCreated", "DirectoryCreated", "FileModified", "FileDeleted", "DirectoryDeleted", "Renamed", "AclUpdated"];

    /// Where `text` builds one of [`TREE_EVENTS`]: `FsEvent::X { .. }` with
    /// no `..` in it that is not a pattern (followed by `=>`, `|`, `=` or a
    /// guard).
    fn built_events(text: &str) -> Vec<usize> {
        let event = regex::Regex::new(&format!(r"FsEvent::(?:{})\s*\{{", TREE_EVENTS.join("|"))).unwrap();
        let mut found = Vec::new();
        for hit in event.find_iter(text) {
            let mut depth = 0;
            let mut end = hit.end();
            for (offset, c) in text[hit.end() - 1..].char_indices() {
                match c {
                    '{' => depth += 1,
                    '}' => depth -= 1,
                    _ => {}
                }
                if depth == 0 {
                    end = hit.end() - 1 + offset + 1;
                    break;
                }
            }
            let fields = &text[hit.end()..end];
            let after = text[end..].trim_start_matches(|c: char| c.is_whitespace() || c == ')');
            let pattern = fields.contains("..")
                || after.starts_with("=>")
                || after.starts_with('|')
                || (after.starts_with('=') && !after.starts_with("=="))
                || after.starts_with("if ");
            if !pattern {
                found.push(hit.start());
            }
        }
        found
    }

    #[test]
    fn the_tree_changes_only_through_file_ops() {
        let call = regex::Regex::new(&format!(r"\.(?:{})\(", TREE_WRITES.join("|"))).unwrap();
        let mut outside: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for (rel, path) in rust_sources() {
            if HOME.iter().any(|home| rel.starts_with(home)) {
                continue;
            }
            let text = std::fs::read_to_string(&path).unwrap();
            let lines = production_lines(&text);
            let joined: String = lines.iter().map(|(_, line)| *line).collect::<Vec<_>>().join("\n");
            let line_of = |offset: usize| lines[joined[..offset].matches('\n').count()].0 + 1;
            let mut hits: Vec<String> = call.find_iter(&joined).map(|hit| format!("{}: {}", line_of(hit.start()), hit.as_str())).collect();
            if !REBUILDS_EVENTS.iter().any(|(listed, _)| *listed == rel) {
                hits.extend(built_events(&joined).into_iter().map(|offset| format!("{}: builds a file event", line_of(offset))));
            }
            if !hits.is_empty() {
                outside.insert(rel, hits);
            }
        }
        let found: Vec<String> =
            outside.iter().flat_map(|(rel, hits)| hits.iter().map(move |hit| format!("{rel}:{hit}"))).collect();
        assert!(found.is_empty(), "change the tree through FileOps:\n{}", found.join("\n"));
    }

    #[test]
    fn a_pattern_is_not_a_built_event() {
        let text = "match e {\n    FsEvent::FileCreated { ino, .. } => {}\n    FsEvent::Renamed { ino, old_parent_ino, new_parent_ino, old_name, new_name } | FsEvent::FileModified { ino, parent_ino } => {}\n}\nif let FsEvent::FileDeleted { ino } = e {}\nsend(FsEvent::DirectoryCreated { ino: 1, parent_ino: 2, name })";
        let built = built_events(text);
        assert_eq!(built.len(), 1);
        assert!(text[built[0]..].starts_with("FsEvent::DirectoryCreated"));
    }
}
