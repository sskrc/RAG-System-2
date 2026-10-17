//! Who is an admin, decided in one place for the API, the mount and the file
//! operations: root, the no-auth operator, a uid an admin session granted, or
//! a member of an admin group by NSS. The API and FUSE each had their own
//! test, and they had drifted (FUSE left root out and checked it beside every
//! call); the group resolver and the authentication switch were statics
//! beside this (architecture-review-2026-10-10.md AR-7).

use crate::common::admin_grants::OidcAdminGrants;
use crate::common::admin_groups::GroupAdminResolver;
use crate::common::no_auth::AuthSwitch;
use std::sync::Arc;

pub struct AdminResolver {
    grants: Arc<OidcAdminGrants>,
    groups: Arc<GroupAdminResolver>,
    auth: Arc<AuthSwitch>,
}

impl AdminResolver {
    pub fn new(grants: Arc<OidcAdminGrants>, groups: Arc<GroupAdminResolver>, auth: Arc<AuthSwitch>) -> Self {
        Self { grants, groups, auth }
    }

    /// No grants yet, the admin groups `FS_OIDC_ADMIN_ROLES` names, and
    /// authentication on until the start says otherwise.
    pub fn from_env() -> Self {
        Self::new(
            Arc::new(OidcAdminGrants::default()),
            Arc::new(GroupAdminResolver::from_env()),
            Arc::new(AuthSwitch::default()),
        )
    }

    /// The admin sessions' grants, which logins add and logouts take away.
    pub fn grants(&self) -> &OidcAdminGrants {
        &self.grants
    }

    /// The admin groups by NSS (and whether the directory answers).
    pub fn groups(&self) -> &Arc<GroupAdminResolver> {
        &self.groups
    }

    /// Whether authentication is off now (`common::no_auth`).
    pub fn auth(&self) -> &Arc<AuthSwitch> {
        &self.auth
    }

    /// Root; the no-auth operator (the one uid a no-auth deployment's
    /// requests are attributed to, `common::no_auth`); a uid an admin session
    /// granted; or a member of an admin group by NSS, which covers callers
    /// that carry no session (SMB, FUSE, WebDAV Basic).
    pub fn is_admin(&self, uid: u32) -> bool {
        uid == 0 || self.auth.is_operator(uid) || self.grants.is_admin(uid) || self.groups.is_admin(uid)
    }
}
