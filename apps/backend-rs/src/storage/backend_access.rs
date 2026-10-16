//! Who owns, and who may use, the entries of a backend that keeps no owner or
//! ACL per entry: a directory on the host (`fs`) and Google Drive (`gdrive`).
//! Every entry of such a backend carries the one owner and ACL its settings
//! give (`owner_uid`, `owner_gid`, `acl` in the backend's definition).
//!
//! Unset, the backend belongs to root with an empty ACL: only admins see it.
//! fs answered every entry as uid 1000's with `*` reading, writing and
//! deleting, and gdrive did the same for `*` unless an ACL was set, so adding
//! either opened it to every user of the app and every local account on the
//! mount (security-review-fixes-2026-10-06.md SR-17). An admin who mounts one
//! decides who else may use it.

use crate::common::config::BackendConfig;
use crate::common::inode::{Acl, Inode, Permission};
use crate::common::metadata::InodeUpdate;
use std::collections::HashMap;

type BoxError = Box<dyn std::error::Error + Send + Sync>;

#[derive(Debug, Clone)]
pub struct BackendAccess {
    pub owner_uid: u32,
    pub owner_gid: u32,
    pub acl: Acl,
}

impl BackendAccess {
    /// Root's, with an empty ACL: admins only.
    pub fn admin_only() -> Self {
        Self {
            owner_uid: 0,
            owner_gid: 0,
            acl: Acl::default(),
        }
    }

    /// The owner and ACL the backend's settings give. The group defaults to
    /// the owner's uid (a user's private group), or root's when no owner is
    /// set. An ACL key that is neither a uid nor `*` is a settings error,
    /// not a grant to guess at.
    pub fn from_config(config: &BackendConfig) -> Result<Self, BoxError> {
        let entries: HashMap<String, Vec<Permission>> = match &config.acl {
            Some(entries) => {
                for principal in entries.keys() {
                    if principal != "*" && principal.parse::<u32>().is_err() {
                        return Err(format!("acl: '{principal}' is neither a uid nor \"*\"").into());
                    }
                }
                entries.clone()
            }
            None => HashMap::new(),
        };
        let owner_uid = config.owner_uid.unwrap_or(0);
        Ok(Self {
            owner_uid,
            owner_gid: config.owner_gid.unwrap_or(owner_uid),
            acl: Acl {
                entries,
                ..Acl::default()
            },
        })
    }

    /// Gives `inode` the backend's owner and ACL.
    pub fn stamp(&self, inode: &mut Inode) {
        inode.owner_uid = self.owner_uid;
        inode.owner_gid = self.owner_gid;
        inode.acl = self.acl.clone();
    }

    /// Why `update` cannot be applied: it changes the owner or the ACL, which
    /// the settings fix. The change used to be dropped and reported as done,
    /// so an `update_acl` that took someone off a folder answered 200 and
    /// left them on it (SR-17).
    pub fn refusal(&self, update: &InodeUpdate) -> Option<AccessFixedBySettings> {
        let owner_changes = update.owner_uid.is_some_and(|uid| uid != self.owner_uid)
            || update.owner_gid.is_some_and(|gid| gid != self.owner_gid);
        let acl_changes = update
            .acl
            .as_ref()
            .is_some_and(|acl| acl.entries != self.acl.entries);
        (owner_changes || acl_changes).then_some(AccessFixedBySettings)
    }
}

/// The error an owner or ACL change on such a backend fails with
/// ([`BackendAccess::refusal`]). A type of its own so the Web API can tell it
/// from a failure and say why (409) rather than answer 500.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AccessFixedBySettings;

impl std::fmt::Display for AccessFixedBySettings {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("this backend's owner and ACL come from its settings (owner_uid, owner_gid, acl)")
    }
}

impl std::error::Error for AccessFixedBySettings {}

impl AccessFixedBySettings {
    /// Whether `error` (as a `MetadataStore` returns it) is this refusal.
    pub fn is(error: &(dyn std::error::Error + Send + Sync + 'static)) -> bool {
        error.downcast_ref::<Self>().is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn backend(json: serde_json::Value) -> BackendConfig {
        serde_json::from_value(json).unwrap()
    }

    #[test]
    fn an_unset_backend_is_root_s_and_shared_with_nobody() {
        let access = BackendAccess::from_config(&backend(serde_json::json!({"name": "/d", "backend_type": "fs"}))).unwrap();
        assert_eq!((access.owner_uid, access.owner_gid), (0, 0));
        assert!(access.acl.entries.is_empty());

        let access = BackendAccess::from_config(&backend(serde_json::json!({
            "name": "/d", "backend_type": "fs", "owner_uid": 10001,
            "acl": {"*": ["Read", "Execute"], "10002": ["Read", "Write"]}
        })))
        .unwrap();
        assert_eq!((access.owner_uid, access.owner_gid), (10_001, 10_001), "the group follows the owner");
        assert_eq!(access.acl.entries["*"], vec![Permission::Read, Permission::Execute]);

        let mistyped = backend(serde_json::json!({"name": "/d", "backend_type": "fs", "acl": {"alice": ["Read"]}}));
        assert!(BackendAccess::from_config(&mistyped).is_err());
    }

    #[test]
    fn the_settings_owner_and_acl_cannot_be_changed_per_entry() {
        let access = BackendAccess {
            owner_uid: 10_001,
            owner_gid: 10_001,
            acl: Acl {
                entries: HashMap::from([("10002".to_string(), vec![Permission::Read])]),
                ..Acl::default()
            },
        };
        let refused = |update: InodeUpdate| access.refusal(&update).is_some();
        assert!(refused(InodeUpdate { acl: Some(Acl::default()), ..Default::default() }));
        assert!(refused(InodeUpdate { owner_uid: Some(10_002), ..Default::default() }));
        assert!(refused(InodeUpdate { owner_gid: Some(0), ..Default::default() }));
        // The same values (a `cp -p`, an ACL written back unchanged) and
        // everything else pass.
        assert!(!refused(InodeUpdate { owner_uid: Some(10_001), acl: Some(access.acl.clone()), ..Default::default() }));
        assert!(!refused(InodeUpdate { mode: Some(0o600), size: Some(3), ..Default::default() }));

        // Boxed the way a backend returns it, it is still recognised.
        let boxed: BoxError = access
            .refusal(&InodeUpdate { acl: Some(Acl::default()), ..Default::default() })
            .unwrap()
            .into();
        assert!(AccessFixedBySettings::is(boxed.as_ref()));
        let other: BoxError = "disk full".into();
        assert!(!AccessFixedBySettings::is(other.as_ref()));
    }
}
