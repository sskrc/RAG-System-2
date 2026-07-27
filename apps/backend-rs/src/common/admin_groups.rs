// Admin resolution from NSS group membership.
//
// The Web session path learns admin status from OIDC role claims, but that
// only populates the shared admin set after the user logs into the Web UI.
// SMB/FUSE (and WebDAV) sessions have no OIDC claims, so this resolver
// answers the same question — "is this uid in an FS_OIDC_ADMIN_ROLES group?"
// — directly through NSS, which SSSD backs with the Authentik LDAP outpost.
// Both paths therefore derive from the same source of truth (Authentik group
// membership); this one just doesn't require a prior web login.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// How long a per-uid verdict is trusted before NSS is consulted again.
/// Grants and revocations in Authentik take at most this long to apply.
const CACHE_TTL: Duration = Duration::from_secs(60);

pub struct GroupAdminResolver {
    /// Lowercased group names that confer admin, parsed like the OIDC role
    /// check in api::auth (FS_OIDC_ADMIN_ROLES, comma-separated).
    admin_groups: Vec<String>,
    cache: Mutex<HashMap<u32, (bool, Instant)>>,
}

impl GroupAdminResolver {
    fn from_env() -> Self {
        let admin_groups = std::env::var("FS_OIDC_ADMIN_ROLES")
            .ok()
            .map(|v| {
                v.split(',')
                    .map(|s| s.trim().to_ascii_lowercase())
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        Self {
            admin_groups,
            cache: Mutex::new(HashMap::new()),
        }
    }

    pub fn is_admin(&self, uid: u32) -> bool {
        if self.admin_groups.is_empty() {
            return false;
        }
        {
            let cache = self.cache.lock().unwrap();
            if let Some((verdict, resolved_at)) = cache.get(&uid) {
                if resolved_at.elapsed() < CACHE_TTL {
                    return *verdict;
                }
            }
        }
        let verdict = self.lookup(uid);
        self.cache
            .lock()
            .unwrap()
            .insert(uid, (verdict, Instant::now()));
        verdict
    }

    fn lookup(&self, uid: u32) -> bool {
        let Some(user) = users::get_user_by_uid(uid) else {
            return false;
        };
        let Some(groups) = users::get_user_groups(user.name(), user.primary_group_id()) else {
            return false;
        };
        groups.iter().any(|group| {
            let name = group.name().to_string_lossy().to_ascii_lowercase();
            self.admin_groups.iter().any(|admin| admin == &name)
        })
    }
}

/// Process-wide resolver instance (the group list is env-derived and static).
pub fn resolver() -> &'static GroupAdminResolver {
    static RESOLVER: OnceLock<GroupAdminResolver> = OnceLock::new();
    RESOLVER.get_or_init(GroupAdminResolver::from_env)
}
