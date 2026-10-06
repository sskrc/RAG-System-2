//! Which uids are the app's users.
//!
//! Every login comes from the identity provider or its LDAP directory, and
//! Authentik's LDAP provider numbers its accounts from one start upwards
//! (`uid_start_number`, AUTHENTIK_LDAP_UID_START in the setup). The host's
//! own accounts (root, the service users, the first human user) are below
//! it. The range decides who a name may be logged in as (SR-8) and whom an
//! ACL's `*` speaks for over the mount (SR-61), so both read it here.

use crate::common::env::env_optional_u64;

/// The first uid Authentik's LDAP provider hands out (its `uid_start_number`,
/// AUTHENTIK_LDAP_UID_START in the setup). A directory account is this plus
/// the user's id in Authentik.
const DEFAULT_DIRECTORY_UID_START: u32 = 10_000;
/// Below this are the host's own accounts (login.defs `UID_MIN`), whatever
/// the start is set to.
const MIN_DIRECTORY_UID_START: u32 = 1_000;

fn directory_uid_start() -> u32 {
    env_optional_u64("AUTHENTIK_LDAP_UID_START")
        .and_then(|value| u32::try_from(value).ok())
        .unwrap_or(DEFAULT_DIRECTORY_UID_START)
        .max(MIN_DIRECTORY_UID_START)
}

/// Whether `uid` is one of the directory's accounts: Authentik's LDAP range,
/// without the overflow ids (`nobody`, `(uid_t)-1`) and never uid 0
/// (security-review-2026-10-06.md SR-8, SR-61).
pub fn directory_uid_allowed(uid: u32) -> bool {
    directory_uid_allowed_from(uid, directory_uid_start())
}

pub(crate) fn directory_uid_allowed_from(uid: u32, start: u32) -> bool {
    uid != 0 && uid >= start && !matches!(uid, 65_534 | 65_535 | 4_294_967_294 | u32::MAX)
}
