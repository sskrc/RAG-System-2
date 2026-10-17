//! The mounts the settings name, put in the tree: each one's root folder at
//! its place (`FS_BACKENDS[].name`) and its source attached, the ones taken
//! out of the settings detached (architecture-review-2026-10-16.md 段 S13・
//! S14).

use crate::common::config::BackendConfig;
use crate::common::fs_error::FsError;
use crate::common::inode::{Acl, FileKind, Inode, NATIVE_MOUNT};
use crate::common::metadata::ROOT_INODE;
use crate::fsops::FileOps;
use crate::storage::drive::{Drive, DriveSettings};
use crate::storage::local_dir::LocalDir;
use crate::storage::sources::{AttachedMount, MountSource};
use crate::storage::tree::{MountKind, MountRow};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::SystemTime;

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
        let kind = match config.backend_type.as_str() {
            "object" => return Ok(None),
            "fs" => MountKind::LocalDir,
            "gdrive" => MountKind::Drive,
            other => return Err(format!("unknown backend type {other}")),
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
    match config.backend_type.as_str() {
        "fs" => {
            let path = config.path.as_deref().filter(|path| !path.trim().is_empty()).ok_or("a host folder's mount needs a path")?;
            let dir = LocalDir::new(std::path::Path::new(path)).map_err(|error| format!("{path}: {error}"))?;
            Ok(MountSource::Local(Arc::new(dir)))
        }
        "gdrive" => {
            let drive = Drive::new(DriveSettings::from_backend(config)?).map_err(|error| error.to_string())?;
            Ok(MountSource::Drive(Arc::new(drive)))
        }
        other => Err(format!("{other} is not an external mount")),
    }
}

impl FileOps {
    /// The external mounts `FS_BACKENDS` names (`fs`, `gdrive`): each one's
    /// root put in the tree and its source attached. A source that cannot
    /// be opened leaves its mount attached but empty of content, and is
    /// said so.
    pub fn attach_configured(&self, configs: &[BackendConfig]) {
        let external: Vec<&BackendConfig> = configs.iter().filter(|config| config.backend_type != "object").collect();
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
        for row in self.attach_mounts(&settings) {
            let Some(config) = external.iter().find(|config| config.name == row.config_id) else {
                continue;
            };
            match open_source(config) {
                Ok(source) => {
                    tracing::info!(mount = row.config_id, kind = row.kind.as_str(), "mount's source attached");
                    self.sources().attach(row.id, Some(AttachedMount { source, root_ino: row.root_ino }));
                }
                Err(error) => tracing::error!(mount = row.config_id, %error, "the mount's source cannot be opened"),
            }
        }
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
