//! Admin rights learned from OIDC session claims.
//!
//! The API server records a grant whenever it sees a valid session that
//! carries the admin role, and the FUSE layer reads the same table, so SMB,
//! FUSE and WebDAV Basic callers get the admin bypass their Web session has.
//! Each grant ends when the admin session that carried it would: a role
//! revoked at the IdP therefore stops counting on every protocol within the
//! admin session lifetime (`FS_ADMIN_SESSION_MAX_AGE_SECONDS`), not only on
//! the Web where the cookie itself expires. Logging out ends it at once.

use std::collections::HashMap;
use std::sync::RwLock;

#[derive(Default)]
pub struct OidcAdminGrants {
    /// uid -> unix seconds at which the grant stops counting.
    until: RwLock<HashMap<u32, u64>>,
}

fn unix_now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

impl OidcAdminGrants {
    /// Record, or extend, `uid`'s grant until `until` (unix seconds).
    pub fn grant(&self, uid: u32, until: u64) {
        let now = unix_now_secs();
        let mut map = self.until.write().unwrap_or_else(|p| p.into_inner());
        map.retain(|_, expires| *expires > now);
        let entry = map.entry(uid).or_insert(until);
        *entry = (*entry).max(until);
    }

    /// Drop `uid`'s grant (logout, or a session that no longer says admin).
    pub fn revoke(&self, uid: u32) {
        self.until
            .write()
            .unwrap_or_else(|p| p.into_inner())
            .remove(&uid);
    }

    pub fn is_admin(&self, uid: u32) -> bool {
        self.is_admin_at(uid, unix_now_secs())
    }

    fn is_admin_at(&self, uid: u32, now: u64) -> bool {
        self.until
            .read()
            .unwrap_or_else(|p| p.into_inner())
            .get(&uid)
            .is_some_and(|expires| now < *expires)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_grant_ends_when_its_session_would() {
        let grants = OidcAdminGrants::default();
        grants.grant(1000, 2_000);
        assert!(grants.is_admin_at(1000, 1_999));
        assert!(!grants.is_admin_at(1000, 2_000));
        assert!(!grants.is_admin_at(1001, 1_000));
    }

    #[test]
    fn a_newer_session_extends_and_logout_revokes() {
        let grants = OidcAdminGrants::default();
        let far = unix_now_secs() + 3_600;
        grants.grant(1000, far);
        grants.grant(1000, far - 100);
        assert!(grants.is_admin_at(1000, far - 1));
        grants.revoke(1000);
        assert!(!grants.is_admin(1000));
    }
}
