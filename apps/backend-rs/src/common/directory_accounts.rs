//! Which uids are the app's users.
//!
//! Every login comes from the identity provider or its LDAP directory, and
//! Authentik's LDAP provider numbers its accounts from one start upwards
//! (`uid_start_number`, AUTHENTIK_LDAP_UID_START in the setup). The host's
//! own accounts (root, the service users, the first human user) are below
//! it. The range decides who a name may be logged in as (SR-8) and whom an
//! ACL's `*` speaks for over the mount (SR-61), so both read it here.
//!
//! The range has a top as well as a bottom (security-review-2026-10-10.md
//! SD-15). The converters' uids (`converter::CONVERTER_UID_BASE`, 3,000,000
//! and up) and systemd's dynamic users (61184 to 65519, `rag-convert@`) are
//! accounts of the host, not of the app's users, and `*` must not speak for
//! them: a converter that a crafted file took over would read what every
//! user may read, and write what every user may write.

use crate::common::env::env_optional_u64;

/// The first uid Authentik's LDAP provider hands out (its `uid_start_number`,
/// AUTHENTIK_LDAP_UID_START in the setup). A directory account is this plus
/// the user's id in Authentik.
const DEFAULT_DIRECTORY_UID_START: u32 = 10_000;
/// Below this are the host's own accounts (login.defs `UID_MIN`), whatever
/// the start is set to.
const MIN_DIRECTORY_UID_START: u32 = 1_000;
/// How many uids above the start are the directory's: Authentik numbers an
/// account from its start plus the user's id, and the setup keeps
/// `AUTHENTIK_LDAP_GID_START` a million above the start, so the accounts end
/// where the groups begin.
pub(crate) const DIRECTORY_UID_SPAN: u32 = 1_000_000;
/// The highest start the setup accepts: the span above it ends at the first
/// converter uid (`converter::CONVERTER_UID_BASE`), which a test holds to.
#[cfg(test)]
pub(crate) const MAX_DIRECTORY_UID_START: u32 = 2_000_000;
/// The uids systemd hands to dynamic users (`DynamicUser=`, the range
/// `uid_t`s 61184 to 65519 of `systemd.exec(5)`).
const DYNAMIC_USER_UIDS: std::ops::RangeInclusive<u32> = 61_184..=65_519;

fn directory_uid_start() -> u32 {
    env_optional_u64("AUTHENTIK_LDAP_UID_START")
        .and_then(|value| u32::try_from(value).ok())
        .unwrap_or(DEFAULT_DIRECTORY_UID_START)
        .max(MIN_DIRECTORY_UID_START)
}

/// Whether `uid` is one of the directory's accounts: Authentik's LDAP range,
/// without the overflow ids (`nobody`, `(uid_t)-1`), systemd's dynamic users
/// and everything above where the directory ends, and never uid 0
/// (security-review-2026-10-06.md SR-8, SR-61; 2026-10-10 SD-15).
pub fn directory_uid_allowed(uid: u32) -> bool {
    directory_uid_allowed_from(uid, directory_uid_start())
}

pub(crate) fn directory_uid_allowed_from(uid: u32, start: u32) -> bool {
    uid != 0
        && uid >= start
        && uid - start < DIRECTORY_UID_SPAN
        && !DYNAMIC_USER_UIDS.contains(&uid)
        && !matches!(uid, 65_534 | 65_535 | 4_294_967_294 | u32::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// SD-15: the converters' uids and systemd's dynamic users are not the
    /// directory's, whatever start the setup was given; and the converters
    /// stay above the directory for the highest start it accepts.
    #[test]
    fn the_directory_ends_below_the_converters_and_leaves_out_the_dynamic_users() {
        use crate::common::converter::{CONVERTER_UID_BASE, CONVERTER_UID_COUNT};
        for start in [MIN_DIRECTORY_UID_START, DEFAULT_DIRECTORY_UID_START, 20_000, MAX_DIRECTORY_UID_START] {
            let top = start + DIRECTORY_UID_SPAN;
            assert!(top <= CONVERTER_UID_BASE, "start {start}: the directory reaches {top}, the converters start at {CONVERTER_UID_BASE}");
            for converter in [CONVERTER_UID_BASE, CONVERTER_UID_BASE + 1, CONVERTER_UID_BASE + CONVERTER_UID_COUNT - 1] {
                assert!(!directory_uid_allowed_from(converter, start), "start {start}: converter uid {converter}");
            }
            assert!(directory_uid_allowed_from(start, start) && directory_uid_allowed_from(top - 1, start) || DYNAMIC_USER_UIDS.contains(&(top - 1)));
            assert!(!directory_uid_allowed_from(top, start));
        }
        for dynamic in [61_184, 61_185, 63_000, 65_519] {
            assert!(!directory_uid_allowed_from(dynamic, 10_000), "{dynamic}");
        }
        // The ends of the dynamic range are the only ones left out; the
        // numbers around it are the directory's.
        assert!(directory_uid_allowed_from(61_183, 10_000));
        assert!(directory_uid_allowed_from(65_520, 10_000));
        assert!(directory_uid_allowed_from(10_000 + 999_999, 10_000));
        assert!(!directory_uid_allowed_from(10_000 + 1_000_000, 10_000));
    }

    /// The setup refuses a start that would let the directory reach the
    /// converters, with the same limit as the code.
    #[test]
    fn the_setup_holds_the_start_to_the_limit_here() {
        let setup = std::fs::read_to_string(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../async-setup.sh")).unwrap();
        assert!(
            setup.contains(&format!("AUTHENTIK_LDAP_UID_START > {MAX_DIRECTORY_UID_START}")),
            "async-setup.sh does not refuse a start above {MAX_DIRECTORY_UID_START}"
        );
    }
}
