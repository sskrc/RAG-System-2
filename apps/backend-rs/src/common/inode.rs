use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::time::SystemTime;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub enum Permission {
    Read,
    Write,
    Delete,
    Admin,   // Change Permissions
    Execute, // Traversal / Execution
}

impl Permission {
    /// Stable storage form (the `acls.permission` CHECK constraint lists
    /// exactly these values). Never derive this from `Debug`.
    pub fn as_str(&self) -> &'static str {
        match self {
            Permission::Read => "read",
            Permission::Write => "write",
            Permission::Delete => "delete",
            Permission::Admin => "admin",
            Permission::Execute => "execute",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "read" => Some(Permission::Read),
            "write" => Some(Permission::Write),
            "delete" => Some(Permission::Delete),
            "admin" => Some(Permission::Admin),
            "execute" => Some(Permission::Execute),
            _ => None,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct Acl {
    pub entries: HashMap<String, Vec<Permission>>, // "user_uid" -> [Permissions]
    pub inherit: bool,
    pub inherit_owner: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub enum FileKind {
    File,
    Directory,
    Symlink,
    NamedPipe,
    Socket,
}

/// One node of the tree.
///
/// The tree itself (which names live in which directory) is owned by the
/// metadata store's directory entries, not by this struct: use
/// `MetadataStore::readdir` / `lookup` / `link_child` / `unlink_child` /
/// `rename_entry`. `parent_id`, `name` and `nlink` are *derived* from those
/// entries when the inode is loaded (for a hard-linked file they describe its
/// first link) and are ignored by `save_inode`.
/// The native store's mount (`mounts` row 1): the tree's root and every
/// inode not under a mount of a host folder or a Drive.
pub const NATIVE_MOUNT: u64 = 1;

fn native_mount() -> u64 {
    NATIVE_MOUNT
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Inode {
    pub id: u64,
    /// Derived: parent of the first directory entry pointing at this inode
    /// (0 for the root and for inodes not linked anywhere).
    pub parent_id: u64,
    /// Derived: name of the first directory entry pointing at this inode.
    pub name: String,
    pub kind: FileKind,
    pub owner_uid: u32,
    pub owner_gid: u32,
    pub mode: u32,                    // Unix 9-bit permissions used by getattr
    pub acl: Acl,                     // New ACL field
    /// The inode's uuid (`inodes.uuid`): its name outside the tree (URLs,
    /// derivatives, vectors) and, for a file, its native blob's name
    /// `<pool>/<uuid>`. Set when the inode is made and never changed.
    pub file_uuid: String,
    pub size: u64,
    /// How many times the content was written (`inodes.content_version`):
    /// what derived state records it was made from (`ContentFingerprint`).
    /// Moved by the store only, on [`InodeUpdate::new_content`].
    ///
    /// [`InodeUpdate::new_content`]: crate::common::metadata::InodeUpdate::new_content
    #[serde(default)]
    pub content_version: u64,
    /// The mount whose source holds the content (`inodes.mount_id`):
    /// [`NATIVE_MOUNT`], or a host folder or Drive the settings mount.
    #[serde(default = "native_mount")]
    pub mount_id: u64,
    #[serde(with = "system_time_format")]
    pub atime: SystemTime,
    #[serde(with = "system_time_format")]
    pub mtime: SystemTime,
    #[serde(with = "system_time_format")]
    pub ctime: SystemTime,
    #[serde(with = "system_time_format")]
    pub crtime: SystemTime,
    /// Derived: number of directory entries pointing at this inode (files);
    /// directories report 1, as btrfs does, instead of 2 + subdirectories.
    pub nlink: u32,
    pub xattrs: HashMap<String, Vec<u8>>,
    /// Target path of a symbolic link (only for `FileKind::Symlink`).
    pub symlink_target: Option<String>,
}

/// Longest attribute name (Linux's XATTR_NAME_MAX).
pub const XATTR_NAME_MAX: usize = 255;
/// Largest attribute value (Linux's XATTR_SIZE_MAX).
pub const XATTR_VALUE_MAX: usize = 64 * 1024;
/// Most attributes one inode carries, whoever sets them: FUSE / SMB
/// (`setxattr`) or WebDAV (PROPPATCH's dead properties).
pub const XATTRS_MAX_PER_INODE: usize = 64;
/// Most bytes (names and values) of all of one inode's attributes.
pub const XATTRS_MAX_TOTAL_BYTES: usize = 256 * 1024;

/// Which limit an attribute would break ([`Inode::xattr_fits`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum XattrLimit {
    NameTooLong,
    ValueTooLarge,
    TooMany,
    TooLarge,
}

impl Inode {
    /// Whether setting attribute `name` to `value_len` bytes keeps this inode
    /// within the limits above; replacing a name already set does not count
    /// its old value. Every lookup, getattr, listing and PROPFIND loads all of
    /// an inode's attributes, and every change is announced to each open tab,
    /// which loads them again: FUSE capped only the name and the value, so a
    /// file could carry any number of them, past WebDAV's cap of 64
    /// (security-review-2026-10-06.md SR-20).
    pub fn xattr_fits(&self, name: &str, value_len: usize) -> Result<(), XattrLimit> {
        if name.len() > XATTR_NAME_MAX {
            return Err(XattrLimit::NameTooLong);
        }
        if value_len > XATTR_VALUE_MAX {
            return Err(XattrLimit::ValueTooLarge);
        }
        let others = self.xattrs.iter().filter(|(key, _)| key.as_str() != name);
        let (count, bytes) = others.fold((0usize, 0usize), |(count, bytes), (key, value)| {
            (count + 1, bytes + key.len() + value.len())
        });
        if count + 1 > XATTRS_MAX_PER_INODE {
            return Err(XattrLimit::TooMany);
        }
        if bytes + name.len() + value_len > XATTRS_MAX_TOTAL_BYTES {
            return Err(XattrLimit::TooLarge);
        }
        Ok(())
    }

    /// Who may change an inode's ACL: an admin, its owner, or someone its ACL
    /// gives Admin. The Web's `update_acl` and FUSE's `setxattr` /
    /// `removexattr("system.acl")` all ask this; the FUSE remove did not ask
    /// anything, so anyone who could see a directory could wipe its ACL (PA-27).
    pub fn can_change_acl(
        &self,
        uid: u32,
        is_admin: bool,
        admin_uids: &std::collections::HashSet<u32>,
    ) -> bool {
        is_admin || self.owner_uid == uid || self.check_acl(uid, Permission::Admin, admin_uids)
    }

    /// Who may set `new_uid` / `new_gid` (PA-68): the owner uid changes only by
    /// an admin; the owner may move the file to a group it belongs to
    /// (`is_member_of`), as chown(2) allows. FUSE let the owner give a file
    /// away to any uid, which the Web API never did.
    pub fn can_change_owner(
        &self,
        uid: u32,
        is_admin: bool,
        new_uid: Option<u32>,
        new_gid: Option<u32>,
        is_member_of: impl Fn(u32) -> bool,
    ) -> bool {
        if is_admin {
            return true;
        }
        if new_uid.is_some_and(|new_uid| new_uid != self.owner_uid) {
            return false;
        }
        match new_gid {
            Some(gid) if gid != self.owner_gid => self.owner_uid == uid && is_member_of(gid),
            _ => true,
        }
    }

    pub fn check_acl(
        &self,
        uid: u32,
        required: Permission,
        admin_uids: &std::collections::HashSet<u32>,
    ) -> bool {
        self.check_acl_as(uid, required, admin_uids, true)
    }

    /// [`Self::check_acl`], with `wildcard` saying whether the ACL's `*`
    /// speaks for `uid`. Over the mount it speaks only for the app's users,
    /// not for every local account (security-review-fixes-2026-10-06.md SR-61).
    pub fn check_acl_as(
        &self,
        uid: u32,
        required: Permission,
        admin_uids: &std::collections::HashSet<u32>,
        wildcard: bool,
    ) -> bool {
        // 1. Root Implementation
        if uid == 0 {
            return true;
        }

        // 2. Admin Implementation
        if admin_uids.contains(&uid) {
            return true;
        }

        // 3. Owner Implementation - Check Mode Bits
        if self.owner_uid == uid {
            match required {
                Permission::Read => return (self.mode & 0o400) != 0,
                Permission::Write => return (self.mode & 0o200) != 0,
                Permission::Execute => return (self.mode & 0o100) != 0,
                Permission::Admin => return true,
                Permission::Delete => return true,
            }
        }

        // 4. ACL Check, then 5. Wildcard Check
        let grants = |perms: &Vec<Permission>| {
            perms.contains(&required) || self.acl_read_searches(&required, perms)
        };
        if self.acl.entries.get(&uid.to_string()).is_some_and(grants) {
            return true;
        }
        if wildcard && self.acl.entries.get("*").is_some_and(grants) {
            return true;
        }

        false
    }

    /// On a directory, an ACL's Read also lets the holder search it (Execute).
    /// The Web shares folders as Read (+ Write) and never checks Execute, so
    /// without this a user given Read+Write could create a file over FUSE /
    /// SMB but not delete, rename or make a folder there (PA-67). The owner
    /// still follows the mode bits.
    fn acl_read_searches(&self, required: &Permission, perms: &[Permission]) -> bool {
        *required == Permission::Execute
            && self.kind == FileKind::Directory
            && perms.contains(&Permission::Read)
    }

    /// The owner, or an ACL Read for `uid` or `*`. The owner sees its own
    /// entries and attributes whatever the mode: after `chmod 000` it could
    /// otherwise neither see the file nor chmod or delete it again, over FUSE
    /// or the Web (PA-130). FUSE's open still follows the mode (`check_acl`).
    /// The Web has no content check apart from visibility, so there the owner
    /// also reads it: the mode only ever held back the owner, who can change
    /// it anyway. The SQL twin (`append_asset_visibility_filter`) and the
    /// search indexes' read principals follow the same rule.
    pub fn is_visible_by_owner_or_acl(&self, uid: u32) -> bool {
        self.is_visible_by_owner_or_acl_as(uid, true)
    }

    /// [`Self::is_visible_by_owner_or_acl`], with `wildcard` saying whether
    /// the ACL's `*` speaks for `uid` ([`Self::check_acl_as`]).
    pub fn is_visible_by_owner_or_acl_as(&self, uid: u32, wildcard: bool) -> bool {
        let reads = |principal: &str| {
            self.acl
                .entries
                .get(principal)
                .is_some_and(|perms| perms.contains(&Permission::Read))
        };
        self.owner_uid == uid || reads(&uid.to_string()) || (wildcard && reads("*"))
    }

    /// Principals (uid strings, or "*") that can see this inode directly:
    /// the owner and everyone granted Read by the ACL. This is what the
    /// descendant-visibility index propagates up the tree.
    pub fn direct_visible_principals(&self) -> std::collections::HashSet<String> {
        let mut users = std::collections::HashSet::new();
        users.insert(self.owner_uid.to_string());
        for (user, perms) in &self.acl.entries {
            if perms.contains(&Permission::Read) {
                users.insert(user.clone());
            }
        }
        users
    }

    /// [`Self::direct_visible_principals`] as a sorted list, for an event
    /// that outlives the inode: a deletion's subscribers can no longer ask
    /// the inode who may hear of it (security-review-fixes-2026-10-06.md SR-62).
    pub fn readers_for_event(&self) -> Vec<String> {
        let mut readers = self.direct_visible_principals().into_iter().collect::<Vec<_>>();
        readers.sort();
        readers
    }

    pub fn can_read(&self, uid: u32, _admin_gid: u32) -> bool {
        // Simple admin check based on UID 0 or a hypothetical admin GID if passed, but use check_acl
        let mut admins = std::collections::HashSet::new();
        admins.insert(0); // Assuming uid 0 is always admin
        self.check_acl(uid, Permission::Read, &admins)
    }

    pub fn can_write(&self, uid: u32, _admin_gid: u32) -> bool {
        let mut admins = std::collections::HashSet::new();
        admins.insert(0);
        self.check_acl(uid, Permission::Write, &admins)
    }
}

mod system_time_format {
    use serde::{self, Deserializer, Serializer};
    use std::time::SystemTime;

    pub fn serialize<S>(date: &SystemTime, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        let ms = date
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap_or(std::time::Duration::from_secs(0))
            .as_millis() as u64;
        serializer.serialize_u64(ms)
    }

    pub fn deserialize<'de, D>(deserializer: D) -> Result<SystemTime, D::Error>
    where
        D: Deserializer<'de>,
    {
        use serde::de::{self, MapAccess, Visitor};
        use std::fmt;

        struct SystemTimeVisitor;

        impl<'de> Visitor<'de> for SystemTimeVisitor {
            type Value = SystemTime;

            fn expecting(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
                formatter.write_str("a timestamp (u64) or a map with secs_since_epoch")
            }

            fn visit_u64<E>(self, value: u64) -> Result<Self::Value, E>
            where
                E: de::Error,
            {
                Ok(SystemTime::UNIX_EPOCH + std::time::Duration::from_millis(value))
            }

            fn visit_map<M>(self, mut map: M) -> Result<Self::Value, M::Error>
            where
                M: MapAccess<'de>,
            {
                let mut secs: Option<u64> = None;
                let mut nanos: Option<u32> = None;
                while let Some(key) = map.next_key::<String>()? {
                    if key == "secs_since_epoch" {
                        secs = Some(map.next_value()?);
                    } else if key == "nanos_since_epoch" {
                        nanos = Some(map.next_value()?);
                    } else {
                        let _ = map.next_value::<de::IgnoredAny>()?;
                    }
                }
                let secs = secs.ok_or_else(|| de::Error::missing_field("secs_since_epoch"))?;
                let nanos = nanos.unwrap_or(0);
                Ok(SystemTime::UNIX_EPOCH + std::time::Duration::new(secs, nanos))
            }
        }

        deserializer.deserialize_any(SystemTimeVisitor)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bare_inode() -> Inode {
        let now = SystemTime::UNIX_EPOCH;
        Inode {
            id: 2,
            parent_id: 1,
            name: "f".to_string(),
            kind: FileKind::File,
            owner_uid: 1001,
            owner_gid: 1001,
            mode: 0o644,
            acl: Acl::default(),
            file_uuid: "uuid-2".to_string(),
            size: 0,
            content_version: 0,
            mount_id: crate::common::inode::NATIVE_MOUNT,
            atime: now,
            mtime: now,
            ctime: now,
            crtime: now,
            nlink: 1,
            xattrs: HashMap::new(),
            symlink_target: None,
        }
    }

    /// SR-20: an inode carries at most XATTRS_MAX_PER_INODE attributes of
    /// at most XATTRS_MAX_TOTAL_BYTES in all; a name already set may be
    /// rewritten at the cap.
    #[test]
    fn attributes_are_capped_in_number_and_in_total() {
        let mut inode = bare_inode();
        assert_eq!(inode.xattr_fits(&"n".repeat(XATTR_NAME_MAX + 1), 1), Err(XattrLimit::NameTooLong));
        assert_eq!(inode.xattr_fits("user.v", XATTR_VALUE_MAX + 1), Err(XattrLimit::ValueTooLarge));

        for n in 0..XATTRS_MAX_PER_INODE {
            let name = format!("user.p{n}");
            inode.xattr_fits(&name, 1).unwrap();
            inode.xattrs.insert(name, vec![b'v']);
        }
        assert_eq!(inode.xattr_fits("user.one-more", 1), Err(XattrLimit::TooMany));
        assert_eq!(inode.xattr_fits("user.p0", 2), Ok(()), "a rewrite at the cap");

        let mut inode = bare_inode();
        let per_value = XATTR_VALUE_MAX;
        let mut n = 0;
        while inode.xattr_fits(&format!("user.big{n}"), per_value).is_ok() {
            inode.xattrs.insert(format!("user.big{n}"), vec![0; per_value]);
            n += 1;
        }
        assert_eq!(n, XATTRS_MAX_TOTAL_BYTES / (per_value + 1), "stopped by the total");
        assert_eq!(inode.xattr_fits(&format!("user.big{n}"), per_value), Err(XattrLimit::TooLarge));
        // Shrinking a value already there is always fine.
        assert_eq!(inode.xattr_fits("user.big0", 1), Ok(()));
    }
}
