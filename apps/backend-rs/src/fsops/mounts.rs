//! The mounts the settings name, put in the tree: each one's root folder at
//! its place (`FS_BACKENDS[].name`) and its source attached, the ones taken
//! out of the settings detached (architecture-review-2026-10-16.md 段 S13・
//! S14).

use crate::common::config::{BackendConfig, BackendType};
use crate::common::fs_error::FsError;
use crate::common::inode::{Acl, FileKind, Inode, NATIVE_MOUNT};
use crate::common::metadata::ROOT_INODE;
use crate::fsops::effects::Op;
use crate::fsops::{FileOps, OpCtx};
use crate::storage::drive::{Drive, DriveSettings};
use crate::storage::local_dir::LocalDir;
use crate::storage::sources::{AttachedMount, MountSource};
use crate::storage::tree::{MountKind, MountRow};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::SystemTime;

/// One external mount, as the admin's list shows it.
#[derive(Debug, Clone, serde::Serialize)]
pub struct MountListing {
    pub id: u64,
    /// Its place in the tree, as the settings named it.
    pub config_id: String,
    pub kind: &'static str,
    /// Whether the settings name it (a detached one keeps its inodes until
    /// it is removed or named again).
    pub attached: bool,
    /// How many inodes it holds.
    pub entries: u64,
}

/// A mount the settings ask for.
#[derive(Debug, Clone)]
pub struct MountSetting {
    /// Its place in the tree, `/folder/name`; the settings' name for it.
    pub config_id: String,
    pub kind: MountKind,
    /// The root's owner and group: root (0) when the settings say nothing.
    pub owner_uid: u32,
    pub owner_gid: u32,
    /// What the root grants, inherited by what is below it. A principal that
    /// is neither a uid nor `*` makes it grant nothing: the mount is then the
    /// owner's and the admins' (security-review-fixes-2026-10-06.md SR-17).
    pub acl: Acl,
}

impl MountSetting {
    /// The mount of one `FS_BACKENDS` entry: `None` for the native store.
    pub fn from_backend(config: &BackendConfig) -> Result<Option<Self>, String> {
        let kind = match config.backend_type {
            BackendType::Object => return Ok(None),
            BackendType::Fs => MountKind::LocalDir,
            BackendType::Gdrive => MountKind::Drive,
        };
        let owner_uid = config.owner_uid.unwrap_or(0);
        let mut acl = Acl { inherit: true, ..Acl::default() };
        if let Some(grants) = &config.acl {
            if grants.keys().all(|principal| principal == "*" || principal.parse::<u32>().is_ok()) {
                acl.entries = grants.clone();
            } else {
                tracing::warn!(mount = config.name, "a principal of the mount's ACL is neither a uid nor *: the mount grants nothing");
            }
        }
        Ok(Some(Self {
            config_id: config.name.clone(),
            kind,
            owner_uid,
            owner_gid: config.owner_gid.unwrap_or(owner_uid),
            acl,
        }))
    }
}

/// The source of one `fs` or `gdrive` entry of `FS_BACKENDS`, opened.
fn open_source(config: &BackendConfig) -> Result<MountSource, String> {
    match config.backend_type {
        BackendType::Fs => {
            let path = config.path.as_deref().filter(|path| !path.trim().is_empty()).ok_or("a host folder's mount needs a path")?;
            let dir = LocalDir::new(std::path::Path::new(path)).map_err(|error| format!("{path}: {error}"))?;
            Ok(MountSource::Local(Arc::new(dir)))
        }
        BackendType::Gdrive => {
            let drive = Drive::new(DriveSettings::from_backend(config)?).map_err(|error| error.to_string())?;
            Ok(MountSource::Drive(Arc::new(drive)))
        }
        BackendType::Object => Err("the native store is not an external mount".to_string()),
    }
}

impl FileOps {
    /// The external mounts `FS_BACKENDS` names (`fs`, `gdrive`): each one's
    /// root put in the tree and its source attached. A source that cannot
    /// be opened leaves its mount attached but empty of content, and is
    /// said so.
    pub fn attach_configured(&self, configs: &[BackendConfig]) {
        let external: Vec<&BackendConfig> = configs.iter().filter(|config| config.backend_type != BackendType::Object).collect();
        let settings: Vec<MountSetting> = external
            .iter()
            .filter_map(|config| match MountSetting::from_backend(config) {
                Ok(setting) => setting,
                Err(error) => {
                    tracing::error!(mount = config.name, %error, "the mount's settings are not usable");
                    None
                }
            })
            .collect();
        let attached = self.attach_mounts(&settings);
        for row in &attached {
            let Some(config) = external.iter().find(|config| config.name == row.config_id) else {
                continue;
            };
            match open_source(config) {
                Ok(source) => {
                    tracing::info!(mount = row.config_id, kind = row.kind.as_str(), "mount's source attached");
                    self.sources().attach(row.id, Some(AttachedMount { source, root_ino: row.root_ino }));
                }
                Err(error) => {
                    tracing::error!(mount = row.config_id, %error, "the mount's source cannot be opened");
                    self.sources().attach(row.id, None);
                }
            }
        }
        // A mount the settings dropped (or could not attach) has no source.
        for row in self.metadata().list_mounts().unwrap_or_default() {
            if row.id != NATIVE_MOUNT && !attached.iter().any(|kept| kept.id == row.id) {
                self.sources().attach(row.id, None);
            }
        }
    }

    /// The external mounts, the detached ones too, with how many inodes each
    /// holds (the admin's list).
    pub fn list_external_mounts(&self) -> Result<Vec<MountListing>, FsError> {
        let store = self.metadata();
        store
            .list_mounts()
            .map_err(FsError::from_store)?
            .into_iter()
            .filter(|row| row.id != NATIVE_MOUNT)
            .map(|row| {
                Ok(MountListing {
                    entries: store.count_mount_inodes(row.id).map_err(FsError::from_store)?,
                    id: row.id,
                    config_id: row.config_id,
                    kind: row.kind.as_str(),
                    attached: row.attached,
                })
            })
            .collect()
    }

    /// Remove mount `id`, which the settings no longer name: every inode of
    /// it goes from the tree (its shares, pages, photos and vectors with it,
    /// as when its source deletes a file), then its row. The source is left
    /// alone: the host folder's files and the Drive's stay. An admin's act;
    /// a mount still attached is [`FsError::Busy`] (take it out of the
    /// settings first). Returns how many inodes went.
    pub fn delete_mount(&self, ctx: &OpCtx, id: u64) -> Result<usize, FsError> {
        if !self.policy().is_admin(ctx.actor.authority()) {
            return Err(FsError::Denied("Only an administrator can remove a mount".to_string()));
        }
        let store = self.metadata();
        let row = store
            .list_mounts()
            .map_err(FsError::from_store)?
            .into_iter()
            .find(|row| row.id == id)
            .ok_or(FsError::NotFound)?;
        if row.id == NATIVE_MOUNT {
            return Err(FsError::Denied("The native store is not a mount to remove".to_string()));
        }
        if row.attached {
            return Err(FsError::Busy);
        }
        self.sources().attach(id, None);
        let removed = self.forget_mount_inodes(&row)?;
        // Their rows go on the removal thread (one a handle holds, at its
        // last close: the row stays until then, and so does the mount's).
        self.lifecycle().settle();
        store.remove_mount_row(id).map_err(FsError::from_store)?;
        if row.kind == MountKind::Drive {
            crate::storage::drive::forget_default_cache(&row.config_id);
        }
        self.audit(ctx, Op::Delete, row.root_ino, &row.config_id, Some(format!("mount, {removed} entries")));
        tracing::info!(mount = row.config_id, removed, "mount removed");
        Ok(removed)
    }

    /// Put the mounts of `settings` in the tree and detach the ones the
    /// settings no longer name. A mount is attached where its name says,
    /// in a folder that must be there already; one whose place is taken by
    /// something else is left out, and said so. Returns the attached rows.
    pub fn attach_mounts(&self, settings: &[MountSetting]) -> Vec<MountRow> {
        let store = self.metadata();
        let known: HashMap<String, MountRow> = match store.list_mounts() {
            Ok(rows) => rows.into_iter().map(|row| (row.config_id.clone(), row)).collect(),
            Err(error) => {
                tracing::error!(%error, "the mounts could not be listed");
                return Vec::new();
            }
        };
        let mut attached = Vec::new();
        for setting in settings {
            match self.attach_mount(setting, known.get(&setting.config_id)) {
                Ok(row) => attached.push(row),
                Err(error) => tracing::error!(mount = setting.config_id, %error, "the mount is not attached"),
            }
        }
        for row in known.values() {
            let named = settings.iter().any(|setting| setting.config_id == row.config_id);
            if row.id == NATIVE_MOUNT || named || !row.attached {
                continue;
            }
            match store.place_mount(row.id, None) {
                Ok(()) => tracing::info!(mount = row.config_id, "the settings no longer name the mount: detached"),
                Err(error) => tracing::error!(mount = row.config_id, %error, "the mount could not be detached"),
            }
        }
        attached
    }

    fn attach_mount(&self, setting: &MountSetting, known: Option<&MountRow>) -> Result<MountRow, FsError> {
        let (parent, name) = self.mount_place(&setting.config_id)?;
        let store = self.metadata();
        if let Some(row) = known {
            if row.kind != setting.kind {
                return Err(FsError::Denied(format!(
                    "{} was a {} mount; a mount keeps its kind",
                    row.config_id,
                    row.kind.as_str()
                )));
            }
            store.place_mount(row.id, Some((parent, &name))).map_err(FsError::from_store)?;
            return Ok(MountRow { attached: true, ..row.clone() });
        }
        let now = SystemTime::now();
        let root = Inode {
            id: store.next_inode().map_err(FsError::from_store)?,
            parent_id: parent,
            name: name.clone(),
            kind: FileKind::Directory,
            owner_uid: setting.owner_uid,
            owner_gid: setting.owner_gid,
            mode: 0o755,
            acl: setting.acl.clone(),
            file_uuid: uuid::Uuid::new_v4().to_string(),
            size: 0,
            content_version: 0,
            mount_id: NATIVE_MOUNT,
            atime: now,
            mtime: now,
            ctime: now,
            crtime: now,
            nlink: 1,
            xattrs: HashMap::new(),
            symlink_target: None,
        };
        let row = store
            .create_mount(&setting.config_id, setting.kind, &root, parent, &name)
            .map_err(FsError::from_store)?;
        tracing::info!(mount = row.config_id, id = row.id, kind = row.kind.as_str(), "mount made");
        Ok(row)
    }

    /// The folder and the name a mount's root goes to: `a/b` (the settings
    /// screen keeps no leading `/`; one is fine too) is `b` in the folder
    /// `/a`, which must exist in the native store.
    fn mount_place(&self, config_id: &str) -> Result<(u64, String), FsError> {
        let rest = config_id.trim_matches('/');
        let mut names: Vec<&str> = rest.split('/').collect();
        let Some(name) = names.pop().filter(|name| !name.is_empty()) else {
            return Err(FsError::InvalidName("the root of the tree is the native store's".to_string()));
        };
        let mut folder = ROOT_INODE;
        for part in names {
            crate::common::names::validate_component_name(part).map_err(FsError::InvalidName)?;
            folder = self
                .metadata()
                .lookup(folder, part)
                .map_err(FsError::from_store)?
                .ok_or(FsError::NotFound)?;
        }
        crate::common::names::validate_component_name(name).map_err(FsError::InvalidName)?;
        let parent = self.inode(folder)?;
        if parent.kind != FileKind::Directory || parent.mount_id != NATIVE_MOUNT {
            return Err(FsError::Denied(format!("{config_id}: a mount goes in a folder of the native store")));
        }
        Ok((folder, name.to_string()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::test_support::test_state;
    use crate::common::inode::Permission;

    fn local(config_id: &str) -> MountSetting {
        let mut acl = Acl { inherit: true, ..Acl::default() };
        acl.entries.insert("1000".to_string(), vec![Permission::Read, Permission::Execute]);
        MountSetting { config_id: config_id.to_string(), kind: MountKind::LocalDir, owner_uid: 0, owner_gid: 0, acl }
    }

    /// A mount's root goes to its place, as the first inode of its mount; a
    /// mount the settings drop is detached and comes back as it was.
    #[test]
    fn a_mount_is_attached_detached_and_attached_again() {
        let state = test_state();
        let attached = state.files.attach_mounts(&[local("/host")]);
        assert_eq!(attached.len(), 1);
        let row = &attached[0];
        let root_ino = state.metadata.lookup(ROOT_INODE, "host").unwrap().unwrap();
        assert_eq!(root_ino, row.root_ino);
        let root = state.metadata.get_inode(root_ino).unwrap().unwrap();
        assert_eq!((root.kind.clone(), root.mount_id), (FileKind::Directory, row.id));
        assert_ne!(row.id, NATIVE_MOUNT);
        assert!(root.acl.entries.contains_key("1000"));

        // Gone from the settings: the name goes, the root stays.
        state.files.attach_mounts(&[]);
        assert_eq!(state.metadata.lookup(ROOT_INODE, "host").unwrap(), None);
        assert!(state.metadata.get_inode(root_ino).unwrap().is_some());
        assert!(!state.metadata.list_mounts().unwrap().iter().find(|mount| mount.id == row.id).unwrap().attached);

        // Back: the same root, the same mount.
        let again = state.files.attach_mounts(&[local("/host")]);
        assert_eq!((again[0].id, again[0].root_ino), (row.id, root_ino));
        assert_eq!(state.metadata.lookup(ROOT_INODE, "host").unwrap(), Some(root_ino));
    }

    /// A place taken by a native folder, the tree's root, a missing folder:
    /// the mount is left out.
    #[test]
    fn a_mount_needs_a_free_place_in_a_native_folder() {
        let state = test_state();
        let mut taken = crate::api::test_support::make_inode(5, ROOT_INODE, "taken", FileKind::Directory, 0);
        taken.file_uuid = "taken".to_string();
        state.metadata.create_linked_inode(std::sync::Arc::new(taken), ROOT_INODE, "taken").unwrap();
        assert!(state.files.attach_mounts(&[local("/taken"), local("/"), local(""), local("/no/such")]).is_empty());
        // The settings screen keeps no leading `/`.
        assert_eq!(state.files.attach_mounts(&[local("bare")]).len(), 1);
        assert!(state.metadata.lookup(ROOT_INODE, "bare").unwrap().is_some());
        assert_eq!(state.metadata.list_mounts().unwrap().len(), 2, "the native store and bare");
    }

    /// 段 S13c: what FileOps does in a host folder's mount is done to the
    /// folder first, and the tree records it: folders, files, new contents,
    /// renames and deletes. A name does not move to another mount, and a
    /// mount's root (and a folder holding one) neither moves nor goes.
    #[tokio::test]
    async fn file_ops_in_a_host_folder_change_the_folder() {
        use crate::fsops::{Contents, OpCtx, Origin, Source};
        use crate::storage::local_dir::LocalDir;
        use crate::storage::sources::{AttachedMount, MountSource};
        use std::sync::Arc;
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let host = std::env::temp_dir().join(format!("rag-mount-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&host).unwrap();
        let row = state.files.attach_mounts(&[local("/host")]).remove(0);
        let dir = Arc::new(LocalDir::new(&host).unwrap());
        state.files.sources().attach(row.id, Some(AttachedMount { source: MountSource::Local(dir), root_ino: row.root_ino }));
        let root = OpCtx::user(0, Source::Web);

        let folder = state.files.mkdir(&root, row.root_ino, "docs", None).unwrap();
        assert!(host.join("docs").is_dir());
        assert_eq!(folder.mount_id, row.id);
        let source = pool.join("hello.txt");
        std::fs::write(&source, "hello").unwrap();
        let plan = state.files.plan_create(&root, folder.id, "a.txt", false).unwrap();
        let written = state.files.commit_create(&root, &plan, Origin::Kept(&source)).await.unwrap();
        assert_eq!(std::fs::read_to_string(host.join("docs/a.txt")).unwrap(), "hello");
        let entry = state.metadata.external_entry(written.inode.id).unwrap().unwrap();
        assert_eq!(entry.mount_id, row.id);
        let read = state.files.read(&written.inode).unwrap();
        assert_eq!(std::fs::read_to_string(read.path()).unwrap(), "hello");

        let replaced = state.files.replace_contents(&root, written.inode.id, Contents::Bytes(b"bye".to_vec())).await.unwrap();
        assert_eq!(std::fs::read_to_string(host.join("docs/a.txt")).unwrap(), "bye");
        assert_eq!((replaced.content_version, replaced.size), (1, 3));
        assert_ne!(state.metadata.external_entry(replaced.id).unwrap().unwrap().key, entry.key, "renamed into place");

        let file = state.metadata.get_inode(written.inode.id).unwrap().unwrap();
        state.files.rename(&root, &file, folder.id, "b.txt").unwrap();
        assert!(host.join("docs/b.txt").exists() && !host.join("docs/a.txt").exists());
        let file = state.metadata.get_inode(written.inode.id).unwrap().unwrap();
        let native = state.files.mkdir(&root, ROOT_INODE, "native", None).unwrap();
        assert_eq!(state.files.rename(&root, &file, native.id, "b.txt").unwrap_err(), FsError::CrossDevice);

        let mount_root = state.metadata.get_inode(row.root_ino).unwrap().unwrap();
        assert_eq!(state.files.rename(&root, &mount_root, native.id, "moved").unwrap_err(), FsError::Busy);
        assert_eq!(state.files.delete(&root, &mount_root).await.unwrap_err(), FsError::Busy);
        assert!(host.join("docs/b.txt").exists(), "nothing below the root went");

        let docs = state.metadata.get_inode(folder.id).unwrap().unwrap();
        state.files.delete(&root, &docs).await.unwrap();
        assert!(!host.join("docs").exists());
        assert_eq!(state.metadata.lookup(row.root_ino, "docs").unwrap(), None);
        let _ = std::fs::remove_dir_all(&host);
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// 段 S13f: a mount the settings dropped is removed by an admin, with
    /// every inode of it (each file's deletion announced with its uuid), and
    /// its row; the host's files stay. An attached mount, the native store,
    /// and a user who is not an admin are refused.
    #[tokio::test]
    async fn an_admin_removes_a_detached_mount_and_its_inodes() {
        use crate::common::event::FsEvent;
        use crate::fsops::{OpCtx, Source};
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let host = std::env::temp_dir().join(format!("rag-mount-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(host.join("d")).unwrap();
        std::fs::write(host.join("d/a.txt"), "a").unwrap();
        let config: BackendConfig = serde_json::from_value(serde_json::json!({
            "name": "/host", "backend_type": "fs", "path": host, "acl": {"*": ["Read"]}
        }))
        .unwrap();
        state.files.attach_configured(std::slice::from_ref(&config));
        let row = state.metadata.list_mounts().unwrap().into_iter().find(|row| row.config_id == "/host").unwrap();
        let root = state.metadata.get_inode(row.root_ino).unwrap().unwrap();
        state.files.reconcile_folder(&root).unwrap();
        let d = state.metadata.lookup(row.root_ino, "d").unwrap().unwrap();
        state.files.reconcile_folder(&state.metadata.get_inode(d).unwrap().unwrap()).unwrap();
        let a = state.metadata.lookup(d, "a.txt").unwrap().unwrap();
        let a_uuid = state.metadata.get_inode(a).unwrap().unwrap().file_uuid.clone();
        let admin = OpCtx::user(0, Source::Web);
        assert_eq!(state.files.delete_mount(&admin, row.id), Err(FsError::Busy), "still in the settings");
        assert!(matches!(state.files.delete_mount(&admin, NATIVE_MOUNT), Err(FsError::Denied(_))));

        state.files.attach_configured(&[]);
        assert!(state.files.sources().mount(row.id).is_none(), "a dropped mount has no source");
        let detached_root = state.metadata.get_inode(row.root_ino).unwrap().unwrap();
        assert_eq!(detached_root.parent_id, 0);
        assert_eq!(state.files.delete(&admin, &detached_root).await, Err(FsError::Busy), "the root goes with its mount");
        let listed = state.files.list_external_mounts().unwrap();
        assert_eq!((listed.len(), listed[0].attached, listed[0].entries), (1, false, 3));
        assert!(matches!(state.files.delete_mount(&OpCtx::user(1000, Source::Web), row.id), Err(FsError::Denied(_))));

        let mut events = state.event_tx.subscribe();
        assert_eq!(state.files.delete_mount(&admin, row.id), Ok(3));
        for ino in [row.root_ino, d, a] {
            assert!(state.metadata.get_inode(ino).unwrap().is_none());
        }
        assert!(state.files.list_external_mounts().unwrap().is_empty());
        assert!(host.join("d/a.txt").exists(), "the host's files stay");
        let deleted = std::iter::from_fn(|| events.try_recv().ok()).find_map(|event| match event {
            FsEvent::FileDeleted { file_uuid, path, .. } => Some((file_uuid, path)),
            _ => None,
        });
        assert_eq!(deleted, Some((Some(a_uuid), "/host/d/a.txt".to_string())));
        let _ = std::fs::remove_dir_all(&host);
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// Saved settings take effect at once: a mount whose folder changed
    /// reads the new folder, and one dropped loses its source.
    #[test]
    fn changed_settings_attach_the_mounts_again() {
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let first = std::env::temp_dir().join(format!("rag-mount-{}", uuid::Uuid::new_v4()));
        let second = std::env::temp_dir().join(format!("rag-mount-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&first).unwrap();
        std::fs::create_dir_all(&second).unwrap();
        std::fs::write(second.join("only-here.txt"), "x").unwrap();
        let config = |path: &std::path::Path| -> BackendConfig {
            serde_json::from_value(serde_json::json!({"name": "/host", "backend_type": "fs", "path": path})).unwrap()
        };
        state.files.attach_configured(&[config(&first)]);
        let row = state.metadata.list_mounts().unwrap().into_iter().find(|row| row.config_id == "/host").unwrap();
        let root = state.metadata.get_inode(row.root_ino).unwrap().unwrap();
        assert_eq!(state.files.reconcile_folder(&root).unwrap().found, 0);

        state.files.attach_configured(&[config(&second)]);
        assert_eq!(state.files.reconcile_folder(&root).unwrap().found, 1);
        assert!(state.metadata.lookup(row.root_ino, "only-here.txt").unwrap().is_some());

        state.files.attach_configured(&[]);
        assert!(state.files.sources().mount(row.id).is_none());
        assert_eq!(state.metadata.lookup(ROOT_INODE, "host").unwrap(), None);
        for dir in [first, second, pool] {
            let _ = std::fs::remove_dir_all(dir);
        }
    }

    /// The settings' ACL: a mistyped principal grants nothing at all.
    #[test]
    fn a_mistyped_principal_makes_the_mount_grant_nothing() {
        let mut config: BackendConfig = serde_json::from_value(serde_json::json!({
            "name": "/host", "backend_type": "fs", "path": "/srv/host",
            "acl": {"1000": ["Read"], "alice": ["Read"]}
        }))
        .unwrap();
        let setting = MountSetting::from_backend(&config).unwrap().unwrap();
        assert!(setting.acl.entries.is_empty());
        config.acl = Some(HashMap::from([("*".to_string(), vec![Permission::Read])]));
        let setting = MountSetting::from_backend(&config).unwrap().unwrap();
        assert_eq!(setting.acl.entries.len(), 1);
        assert_eq!((setting.owner_uid, setting.owner_gid), (0, 0));
    }
}
