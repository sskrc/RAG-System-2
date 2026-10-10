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
use parking_lot::Mutex;
use std::collections::HashMap;
use std::time::{Duration, Instant};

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

/// How long what the directory said, about an account or about itself, is kept.
/// An account taken away at the identity provider stops being served this
/// long after sssd stops knowing it.
const ACCOUNT_VERDICT_TTL: Duration = Duration::from_secs(60);
/// The most accounts kept at once; the cache is emptied when it fills.
const ACCOUNT_CACHE_LIMIT: usize = 4096;

/// Where the answers come from: NSS (sssd, behind the LDAP outpost), or what
/// a test says.
pub trait DirectorySource: Send + Sync {
    /// Whether NSS has an account with this uid.
    fn has_account(&self, uid: u32) -> bool;
    /// Whether the directory answers, asked of something it always has: an
    /// admin group. `None` when there is nothing to ask.
    fn answers(&self) -> Option<bool>;
}

/// The host's NSS.
pub struct NssDirectory;

impl DirectorySource for NssDirectory {
    fn has_account(&self, uid: u32) -> bool {
        users::get_user_by_uid(uid).is_some()
    }

    fn answers(&self) -> Option<bool> {
        crate::common::admin_groups::resolver().directory_answers()
    }
}

/// Whether the accounts that things were made by are still the directory's.
///
/// A share link and a published page act as the account that made them. An
/// account taken away at the identity provider (or disabled there) leaves
/// every one of them working, and the uid's files and the ACLs that name it
/// stay in the inodes, so the person who is gone keeps reading, and with a
/// writable share writing, through the link (security-review-2026-10-10.md
/// SD-43). The public routes ask here: a creator the directory no longer has
/// serves nothing.
///
/// "No longer has" needs the directory to be answering. When sssd or the LDAP
/// outpost is down every lookup fails, and every link would go dark with it,
/// so an account counts as gone only while an admin group (something that is
/// always there) still resolves. The cleanup of sessions asks the same thing
/// before it logs anyone out (SD-48). Nothing is asked in no-auth mode (the
/// one operator is a host account), for root, or where there is no admin
/// group to ask.
pub struct Directory {
    source: Box<dyn DirectorySource>,
    verdicts: Mutex<HashMap<u32, (bool, Instant)>>,
    answering: Mutex<Option<(Option<bool>, Instant)>>,
}

impl Directory {
    pub fn new() -> Self {
        Self::over(Box::new(NssDirectory))
    }

    pub fn over(source: Box<dyn DirectorySource>) -> Self {
        Self { source, verdicts: Mutex::new(HashMap::new()), answering: Mutex::new(None) }
    }

    /// Whether `uid` is an account the directory has taken away.
    pub fn account_is_gone(&self, uid: u32) -> bool {
        if uid == 0 || crate::common::no_auth::auth_disabled() {
            return false;
        }
        if let Some((gone, at)) = self.verdicts.lock().get(&uid) {
            if at.elapsed() < ACCOUNT_VERDICT_TTL {
                return *gone;
            }
        }
        let gone = !self.source.has_account(uid) && self.is_answering() == Some(true);
        let mut verdicts = self.verdicts.lock();
        if verdicts.len() >= ACCOUNT_CACHE_LIMIT {
            verdicts.clear();
        }
        verdicts.insert(uid, (gone, Instant::now()));
        gone
    }

    /// Whether the directory answers right now, as far as it can be told:
    /// `Some(true)` the admin group resolves, `Some(false)` it does not (sssd
    /// or the outpost is down, or the group is gone), `None` there is no group
    /// to ask. Kept for half of [`ACCOUNT_VERDICT_TTL`].
    pub fn is_answering(&self) -> Option<bool> {
        if let Some((answer, at)) = *self.answering.lock() {
            if at.elapsed() < ACCOUNT_VERDICT_TTL / 2 {
                return answer;
            }
        }
        let answer = self.source.answers();
        *self.answering.lock() = Some((answer, Instant::now()));
        answer
    }

    /// Which of `uids` the directory no longer has, asked directly of the
    /// source (no cache: the sweep runs every few minutes). Empty when the
    /// directory is not answering. With no admin group to ask, it falls back
    /// to what the users alone say: if none of them is found, it is taken
    /// for the directory not answering.
    pub fn departed(&self, uids: &[u32]) -> Vec<u32> {
        let departed: Vec<u32> = uids.iter().copied().filter(|uid| !self.source.has_account(*uid)).collect();
        match self.source.answers() {
            Some(true) => departed,
            Some(false) => Vec::new(),
            None if !uids.is_empty() && departed.len() == uids.len() => Vec::new(),
            None => departed,
        }
    }
}

impl Default for Directory {
    fn default() -> Self {
        Self::new()
    }
}

/// A directory a test writes by hand. `accounts` of `None` is a directory
/// that has every uid (what the tests of everything else run over).
#[cfg(test)]
pub struct ScriptedDirectory {
    pub accounts: Mutex<Option<std::collections::HashSet<u32>>>,
    pub answers: Mutex<Option<bool>>,
}

#[cfg(test)]
impl ScriptedDirectory {
    pub fn everyone() -> std::sync::Arc<Self> {
        std::sync::Arc::new(Self { accounts: Mutex::new(None), answers: Mutex::new(Some(true)) })
    }

    pub fn of(accounts: &[u32], answers: Option<bool>) -> std::sync::Arc<Self> {
        std::sync::Arc::new(Self { accounts: Mutex::new(Some(accounts.iter().copied().collect())), answers: Mutex::new(answers) })
    }

    /// A [`Directory`] over this script.
    pub fn directory(self: &std::sync::Arc<Self>) -> std::sync::Arc<Directory> {
        std::sync::Arc::new(Directory::over(Box::new(ScriptHandle(self.clone()))))
    }
}

#[cfg(test)]
struct ScriptHandle(std::sync::Arc<ScriptedDirectory>);

#[cfg(test)]
impl DirectorySource for ScriptHandle {
    fn has_account(&self, uid: u32) -> bool {
        self.0.accounts.lock().as_ref().is_none_or(|accounts| accounts.contains(&uid))
    }

    fn answers(&self) -> Option<bool> {
        *self.0.answers.lock()
    }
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

    /// SD-43, SD-48: an account is gone only while the directory answers; root
    /// never is; the verdict is kept for a while; and the sweep's list is
    /// empty for a directory that does not answer.
    #[test]
    fn an_account_is_gone_only_while_the_directory_answers() {
        let script = ScriptedDirectory::of(&[20_001], Some(true));
        let directory = script.directory();
        assert!(!directory.account_is_gone(20_001));
        assert!(directory.account_is_gone(20_002));
        assert!(!directory.account_is_gone(0), "root is never the directory's to take away");
        // Kept: the account that came back, and a silent directory, are not
        // seen until the verdict is old.
        script.accounts.lock().as_mut().unwrap().insert(20_002);
        *script.answers.lock() = Some(false);
        assert!(directory.account_is_gone(20_002));
        // A directory that is silent from the start: nobody is gone.
        let silent = ScriptedDirectory::of(&[20_001], Some(false)).directory();
        assert!(!silent.account_is_gone(20_002));
        let unasked = ScriptedDirectory::of(&[20_001], None).directory();
        assert!(!unasked.account_is_gone(20_002), "no group to ask: left alone");

        let script = ScriptedDirectory::of(&[20_001, 20_003], Some(true));
        let directory = script.directory();
        assert_eq!(directory.departed(&[20_001, 20_002, 20_003]), vec![20_002]);
        assert_eq!(directory.departed(&[20_002, 20_004]), vec![20_002, 20_004], "the directory answers: all of them are gone");
        *script.answers.lock() = Some(false);
        assert!(directory.departed(&[20_002, 20_004]).is_empty());
        *script.answers.lock() = None;
        assert!(directory.departed(&[20_002, 20_004]).is_empty(), "with nothing to ask, none found means silent");
        assert_eq!(directory.departed(&[20_001, 20_002]), vec![20_002]);
        assert!(directory.departed(&[]).is_empty());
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
