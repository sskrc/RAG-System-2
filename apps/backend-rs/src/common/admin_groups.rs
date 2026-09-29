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
use parking_lot::Mutex;
use std::sync::OnceLock;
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
        let admin_groups = crate::common::env::env_raw("FS_OIDC_ADMIN_ROLES")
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
            let cache = self.cache.lock();
            if let Some((verdict, resolved_at)) = cache.get(&uid) {
                if resolved_at.elapsed() < CACHE_TTL {
                    return *verdict;
                }
            }
        }
        let verdict = self.lookup(uid);
        self.cache
            .lock()
            .insert(uid, (verdict, Instant::now()));
        verdict
    }

    fn lookup(&self, uid: u32) -> bool {
        let Some(user) = users::get_user_by_uid(uid) else {
            return false;
        };
        let primary_gid = user.primary_group_id();
        let Some(groups) = users::get_user_groups(user.name(), primary_gid) else {
            return false;
        };
        groups.iter().any(|group| {
            let name = group.name().to_string_lossy().to_ascii_lowercase();
            if !self.admin_groups.iter().any(|admin| admin == &name) {
                return false;
            }
            confirm_membership(group.gid(), primary_gid, user.name())
        })
    }
}

/// Re-check one membership against the group's own entry.
///
/// `users` 0.11 appends `root` to every listing it returns
/// (RUSTSEC-2025-0040, no fixed release), so a deployment that names `root`
/// in `FS_OIDC_ADMIN_ROLES` would otherwise hand admin to every account. The
/// listing is still how we discover candidate groups — it is the only call
/// that understands NSS/SSSD name resolution — but a hit is confirmed by
/// looking the group up by gid and checking the member list, which the bug
/// does not touch. Cheap: it runs only for groups already named as admin.
fn confirm_membership(gid: u32, primary_gid: u32, username: &std::ffi::OsStr) -> bool {
    if gid == primary_gid {
        return true;
    }
    use users::os::unix::GroupExt;
    let Some(group) = users::get_group_by_gid(gid) else {
        return false;
    };
    group
        .members()
        .iter()
        .any(|member: &std::ffi::OsString| member.as_os_str() == username)
}

/// Whether `uid` belongs to group `gid` (its primary group, or a member of
/// the group's entry). Confirmed the same way as an admin group, because of
/// the `users` bug above.
pub fn uid_is_member_of(uid: u32, gid: u32) -> bool {
    let Some(user) = users::get_user_by_uid(uid) else {
        return false;
    };
    confirm_membership(gid, user.primary_group_id(), user.name())
}

/// Process-wide resolver instance (the group list is env-derived and static).
pub fn resolver() -> &'static GroupAdminResolver {
    static RESOLVER: OnceLock<GroupAdminResolver> = OnceLock::new();
    RESOLVER.get_or_init(GroupAdminResolver::from_env)
}
