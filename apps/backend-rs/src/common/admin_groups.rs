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
    /// The same names as written: NSS looks a group up by its exact name
    /// (the directory's `RAG-Admin` is not found as `rag-admin`).
    group_names: Vec<String>,
    cache: Mutex<HashMap<u32, (bool, Instant)>>,
}

impl GroupAdminResolver {
    fn from_env() -> Self {
        let group_names = crate::common::env::env_raw("FS_OIDC_ADMIN_ROLES")
            .map(|v| {
                v.split(',')
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let admin_groups = group_names.iter().map(|name| name.to_ascii_lowercase()).collect();
        Self {
            admin_groups,
            group_names,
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

    /// Whether the directory answers right now, asked of something it always
    /// has and that does not depend on who has signed in: an admin group.
    /// `Some(false)` is sssd or the LDAP outpost not answering (or the group
    /// gone); `None` is nothing to ask, no admin group being configured.
    /// Without this, "the directory does not know these users" and "the
    /// directory is not answering" look the same from the users alone
    /// (security-review-2026-10-10.md SD-48).
    pub fn directory_answers(&self) -> Option<bool> {
        if self.group_names.is_empty() {
            return None;
        }
        Some(self.group_names.iter().any(|name| {
            users::get_group_by_name(name).is_some() || users::get_group_by_name(&name.to_ascii_lowercase()).is_some()
        }))
    }

    fn lookup(&self, uid: u32) -> bool {
        let Some(user) = users::get_user_by_uid(uid) else {
            return false;
        };
        let primary_gid = user.primary_group_id();
        let Some(groups) = users::get_user_groups(user.name(), primary_gid) else {
            return false;
        };
        let groups: Vec<(u32, String)> = groups
            .iter()
            .map(|group| (group.gid(), group.name().to_string_lossy().into_owned()))
            .collect();
        admin_by_groups(&groups, &self.admin_groups, |gid| listed_member(gid, user.name()))
    }
}

/// Whether one of `groups` (gid, name) is an admin group whose own entry
/// lists the user (`listed`). The user's primary group counts only that way
/// too: it used to count without a look, and the directory numbered users'
/// primary groups and groups from the same start, so a user whose number
/// came out as the admin group's was an admin without being in it
/// (security-review-2026-10-07.md SC-32).
fn admin_by_groups(groups: &[(u32, String)], admin_groups: &[String], listed: impl Fn(u32) -> bool) -> bool {
    groups.iter().any(|(gid, name)| {
        let name = name.to_ascii_lowercase();
        admin_groups.iter().any(|admin| admin == &name) && listed(*gid)
    })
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
    gid == primary_gid || listed_member(gid, username)
}

/// Whether the entry of group `gid` lists `username` as a member.
fn listed_member(gid: u32, username: &std::ffi::OsStr) -> bool {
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

#[cfg(test)]
mod tests {
    use super::*;

    /// SC-32: an admin group is admin only for the members its entry lists,
    /// the user's primary group included.
    #[test]
    fn an_admin_group_counts_only_for_its_listed_members() {
        let admin = vec!["rag-admin".to_string()];
        let primary_is_admin = [(10_042u32, "RAG-Admin".to_string())];
        assert!(!admin_by_groups(&primary_is_admin, &admin, |_| false), "a number that matches is not membership");
        assert!(admin_by_groups(&primary_is_admin, &admin, |gid| gid == 10_042));
        let other = [(2_000_007u32, "staff".to_string())];
        assert!(!admin_by_groups(&other, &admin, |_| true));
        assert!(!admin_by_groups(&primary_is_admin, &[], |_| true));
    }
}
