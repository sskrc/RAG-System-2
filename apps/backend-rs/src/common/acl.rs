//! One reading of an inode's owner, mode and ACL
//! (architecture-review-acl-2026-10-17.md, AR-15).
//!
//! Two things decide every check:
//!
//! - **the names a caller answers to** ([`Subject::names`]): its uid, and
//!   `*` when it is one of the app's users. `*` means the directory's
//!   accounts (SR-8), not the service users and other local accounts beside
//!   them, which reach the mount too (SR-61), and not a caller with no
//!   identity (SE-17);
//! - **who reads an inode directly** ([`readers`]): its owner, whatever the
//!   mode (PA-130), and every principal its ACL grants Read.
//!
//! What may be seen, written or done ([`reads`], [`writes`], [`grants`]) is
//! read from those, and so is every other form of the same rule: the SQL
//! predicates the listings and the photo catalog filter by ([`push_reads`],
//! [`push_writes`]), the folders' visibility sets ([`readers_sql`] of what is
//! below), and the search indexes' payload and filter
//! (`acl_principals` = [`readers`], matched against [`Subject::names`]).
//! Admins are not here: they pass every check, and the caller asks
//! [`crate::fsops::Policy`] first.

use crate::common::inode::{Acl, FileKind, Inode, Permission};
use rusqlite::ToSql;
use std::collections::BTreeSet;

/// A caller, as an ACL sees it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Subject {
    pub uid: u32,
    /// Whether the ACL's `*` speaks for it.
    pub wildcard: bool,
}

impl Subject {
    /// `uid`, with `*` speaking for it when it is one of the app's users.
    pub fn of(uid: u32) -> Self {
        Self { uid, wildcard: crate::common::directory_accounts::directory_uid_allowed(uid) }
    }

    /// The principals an ACL entry may name for it.
    pub fn names(&self) -> Vec<String> {
        let mut names = vec![self.uid.to_string()];
        if self.wildcard {
            names.push("*".to_string());
        }
        names
    }

    /// [`Self::names`] as a JSON array, for `json_each` in SQL.
    pub fn names_json(&self) -> String {
        serde_json::to_string(&self.names()).unwrap_or_else(|_| "[]".to_string())
    }

    fn named(&self, acl: &Acl, permission: Permission) -> bool {
        self.names()
            .iter()
            .any(|name| acl.entries.get(name).is_some_and(|granted| granted.contains(&permission)))
    }
}

/// Who reads `owner_uid`'s entry with `acl` directly: the owner and every
/// principal granted Read.
pub fn readers_of(owner_uid: u32, acl: &Acl) -> BTreeSet<String> {
    let mut readers = BTreeSet::from([owner_uid.to_string()]);
    for (principal, granted) in &acl.entries {
        if granted.contains(&Permission::Read) {
            readers.insert(principal.clone());
        }
    }
    readers
}

/// Who reads `inode` directly. A folder is also seen by whoever reads
/// something below it (the folders' visibility sets, made of these).
pub fn readers(inode: &Inode) -> BTreeSet<String> {
    readers_of(inode.owner_uid, &inode.acl)
}

/// [`readers`] as a sorted list (an event's, or a search payload's).
pub fn reader_list(inode: &Inode) -> Vec<String> {
    readers(inode).into_iter().collect()
}

/// Whether `subject` reads `inode` directly: it owns it, or its ACL grants
/// Read to a name of the subject's.
pub fn reads(inode: &Inode, subject: Subject) -> bool {
    inode.owner_uid == subject.uid || subject.named(&inode.acl, Permission::Read)
}

/// Whether `subject` may write `inode`: the owner while the mode lets the
/// owner write, or Write granted to a name of the subject's.
pub fn writes(inode: &Inode, subject: Subject) -> bool {
    (inode.owner_uid == subject.uid && inode.mode & 0o200 != 0) || subject.named(&inode.acl, Permission::Write)
}

/// Whether `inode` grants `permission` to `subject`. The owner follows the
/// mode bits (and may always change the ACL and delete); anyone else what
/// the ACL grants a name of theirs. On a folder, Read also lets the holder
/// search it (Execute): the Web shares folders as Read (+ Write), and
/// without it a user given Read + Write could create a file over the mount
/// but not delete, rename or make a folder there (PA-67).
pub fn grants(inode: &Inode, subject: Subject, permission: Permission) -> bool {
    if inode.owner_uid == subject.uid {
        return match permission {
            Permission::Read => inode.mode & 0o400 != 0,
            Permission::Write => inode.mode & 0o200 != 0,
            Permission::Execute => inode.mode & 0o100 != 0,
            Permission::Admin | Permission::Delete => true,
        };
    }
    subject.named(&inode.acl, permission.clone())
        || (permission == Permission::Execute
            && inode.kind == FileKind::Directory
            && subject.named(&inode.acl, Permission::Read))
}

/// Whether a stored set of principals (a deletion's readers, a search
/// payload's) names `subject`.
pub fn names_any(stored: &[String], subject: Subject) -> bool {
    subject.names().iter().any(|name| stored.contains(name))
}

/// The principals that read the inodes `inos` (an SQL expression: a
/// parameter, or a subquery of inode numbers) directly, in SQL
/// ([`readers`]): one column of principals.
pub fn readers_sql(inos: &str) -> String {
    format!(
        "SELECT CAST(i.uid AS TEXT) FROM inodes i WHERE i.ino IN ({inos})
         UNION SELECT a.principal FROM acls a WHERE a.ino IN ({inos}) AND a.permission = 'read'"
    )
}

/// ` AND <alias> is read by the subject` ([`reads`]), its parameters pushed.
pub fn push_reads(sql: &mut String, params: &mut Vec<Box<dyn ToSql>>, alias: &str, subject: Subject) {
    sql.push_str(&format!(
        " AND ({alias}.uid = ?
             OR EXISTS (SELECT 1 FROM acls ac
                        WHERE ac.ino = {alias}.ino AND ac.permission = 'read'
                          AND ac.principal IN (SELECT value FROM json_each(?))))"
    ));
    params.push(Box::new(subject.uid as i64));
    params.push(Box::new(subject.names_json()));
}

/// ` AND <alias> may be written by the subject` ([`writes`]), or with
/// `negated` may not, its parameters pushed.
pub fn push_writes(sql: &mut String, params: &mut Vec<Box<dyn ToSql>>, alias: &str, subject: Subject, negated: bool) {
    let not = if negated { "NOT " } else { "" };
    sql.push_str(&format!(
        " AND {not}(({alias}.uid = ? AND ({alias}.mode & 128) != 0)
             OR EXISTS (SELECT 1 FROM acls ac
                        WHERE ac.ino = {alias}.ino AND ac.permission = 'write'
                          AND ac.principal IN (SELECT value FROM json_each(?))))"
    ));
    params.push(Box::new(subject.uid as i64));
    params.push(Box::new(subject.names_json()));
}

/// ` <column> IN (the subject's names)`, its parameter pushed: a stored
/// principal (a visibility set's, a search payload's) the subject answers
/// to.
pub fn push_names_match(sql: &mut String, params: &mut Vec<Box<dyn ToSql>>, column: &str, subject: Subject) {
    sql.push_str(&format!(" {column} IN (SELECT value FROM json_each(?))"));
    params.push(Box::new(subject.names_json()));
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::common::inode::Acl;
    use std::collections::HashMap;

    /// Uids from the directory's range (the default start is 10000), a local
    /// account below it, and nobody.
    const ALICE: u32 = 10_001;
    const BOB: u32 = 10_002;
    const LOCAL: u32 = 500;
    const NOBODY: u32 = u32::MAX;

    fn inode(kind: FileKind, mode: u32, entries: &[(&str, &[Permission])]) -> Inode {
        let mut inode = crate::api::test_support::make_inode(2, 1, "x", kind, ALICE);
        inode.mode = mode;
        inode.acl = Acl {
            entries: entries.iter().map(|(name, granted)| (name.to_string(), granted.to_vec())).collect::<HashMap<_, _>>(),
            ..Acl::default()
        };
        inode
    }

    /// The cases the table test runs: every way an ACL and the mode can
    /// grant or keep back, for a file and a folder.
    pub(crate) fn cases() -> Vec<Inode> {
        use Permission::*;
        let acls: &[&[(&str, &[Permission])]] = &[
            &[],
            &[("10002", &[Read])],
            &[("10002", &[Write])],
            &[("*", &[Read])],
            &[("*", &[Read, Write])],
            &[("500", &[Read, Write])],
            &[("10002", &[Execute]), ("*", &[Write])],
        ];
        let mut cases = Vec::new();
        for kind in [FileKind::File, FileKind::Directory] {
            for mode in [0o644, 0o000, 0o200, 0o755] {
                for acl in acls {
                    cases.push(inode(kind.clone(), mode, acl));
                }
            }
        }
        cases
    }

    pub(crate) fn subjects() -> Vec<Subject> {
        [ALICE, BOB, LOCAL, NOBODY].into_iter().map(Subject::of).collect()
    }

    #[test]
    fn the_wildcard_speaks_for_the_apps_users_only() {
        assert_eq!(Subject::of(BOB).names(), vec!["10002".to_string(), "*".to_string()]);
        assert_eq!(Subject::of(LOCAL).names(), vec!["500".to_string()]);
        assert_eq!(Subject::of(NOBODY).names(), vec![NOBODY.to_string()]);
        assert_eq!(Subject::of(0).names(), vec!["0".to_string()]);
    }

    /// The owner sees its entry whatever the mode, but reads and writes its
    /// content as the mode says; a folder's Read searches it.
    #[test]
    fn owner_mode_and_acl_grant_what_they_say() {
        use Permission::*;
        let locked = inode(FileKind::File, 0o000, &[]);
        assert!(reads(&locked, Subject::of(ALICE)));
        assert!(!grants(&locked, Subject::of(ALICE), Read));
        assert!(!writes(&locked, Subject::of(ALICE)));
        assert!(grants(&locked, Subject::of(ALICE), Delete));

        let shared = inode(FileKind::Directory, 0o755, &[("*", &[Read])]);
        assert!(reads(&shared, Subject::of(BOB)) && grants(&shared, Subject::of(BOB), Execute));
        assert!(!reads(&shared, Subject::of(LOCAL)), "a local account is not one of the app's users");
        assert!(!reads(&shared, Subject::of(NOBODY)));
        assert_eq!(readers(&shared), BTreeSet::from(["10001".to_string(), "*".to_string()]));
    }

    /// The search indexes' form of [`reads`]: the payload's principals meet
    /// the caller's names (or the caller owns it).
    #[test]
    fn the_search_filter_says_what_reads_says() {
        for inode in cases() {
            for subject in subjects() {
                let filtered = names_any(&reader_list(&inode), subject) || inode.owner_uid == subject.uid;
                assert_eq!(filtered, reads(&inode, subject), "{:?} {:?} {subject:?}", inode.mode, inode.acl.entries);
            }
        }
    }
}
