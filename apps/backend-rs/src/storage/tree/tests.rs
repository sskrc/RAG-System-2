use super::*;

fn store() -> TreeStore {
    TreeStore::new(Arc::new(Database::open_temp().unwrap())).unwrap()
}

fn create_test_inode(id: u64) -> Inode {
    Inode {
        id,
        parent_id: 0,
        name: String::new(),
        kind: FileKind::File,
        owner_uid: 1000,
        owner_gid: 1000,
        mode: 0o644,
        acl: Acl::default(),
        file_uuid: uuid::Uuid::new_v4().to_string(),
        size: 0,
        content_version: 0,
        mount_id: crate::common::inode::NATIVE_MOUNT,
        atime: SystemTime::now(),
        mtime: SystemTime::now(),
        ctime: SystemTime::now(),
        crtime: SystemTime::now(),
        nlink: 1,
        xattrs: HashMap::new(),
        symlink_target: None,
    }
}

fn create_test_dir(id: u64) -> Inode {
    let mut d = create_test_inode(id);
    d.kind = FileKind::Directory;
    d.mode = 0o755;
    d
}

/// PA-86: two changes made from copies read before either lands both
/// stay, and each touches only its own columns, ACL rows and xattrs.
#[test]
fn column_updates_do_not_undo_each_other() {
    use crate::common::metadata::InodeUpdate;
    let store = store();
    let mut file = create_test_inode(10);
    file.file_uuid = "blob-10".to_string();
    file.acl.entries.insert("1001".to_string(), vec![Permission::Read]);
    file.xattrs.insert("user.keep".to_string(), b"k".to_vec());
    file.xattrs.insert("user.drop".to_string(), b"d".to_vec());
    store.create_linked_inode(Arc::new(file), ROOT_INODE, "a.txt").unwrap();

    // What save_inode of a copy read before the first write did: the
    // ACL revoked by the first writer came back with the second's size.
    store
        .update_inode(10, &InodeUpdate { acl: Some(Acl::default()), ..Default::default() })
        .unwrap();
    store.update_inode(10, &InodeUpdate { size: Some(42), ..Default::default() }).unwrap();
    store.update_inode(10, &InodeUpdate { mode: Some(0o600), owner_gid: Some(7), ..Default::default() }).unwrap();
    store
        .update_inode(
            10,
            &InodeUpdate {
                set_xattrs: vec![("user.new".to_string(), b"n".to_vec())],
                remove_xattrs: vec!["user.drop".to_string()],
                ..Default::default()
            },
        )
        .unwrap();

    let now = store.get_inode(10).unwrap().unwrap();
    assert!(now.acl.entries.is_empty(), "the revoked ACL stays revoked");
    assert_eq!(now.size, 42);
    assert_eq!((now.mode, now.owner_uid, now.owner_gid), (0o600, 1000, 7));
    let mut names: Vec<&str> = now.xattrs.keys().map(String::as_str).collect();
    names.sort();
    assert_eq!(names, vec!["user.keep", "user.new"]);
    // The uuid is the inode's for good.
    assert_eq!(now.file_uuid, "blob-10");
    assert!(!store.update_inode(999, &InodeUpdate { size: Some(1), ..Default::default() }).unwrap());
}


/// The content version moves on a write of the content and on nothing
/// else: not a touch, a chmod, or a whole row saved again from a copy.
#[test]
fn the_content_version_moves_with_the_content_only() {
    use crate::common::metadata::InodeUpdate;
    let store = store();
    let file = create_test_inode(10);
    store.create_linked_inode(Arc::new(file.clone()), ROOT_INODE, "a.txt").unwrap();
    let version = |store: &TreeStore| store.get_inode(10).unwrap().unwrap().content_version;
    assert_eq!(version(&store), 0);
    store.update_inode(10, &InodeUpdate::content_written(Some(3), SystemTime::now())).unwrap();
    assert_eq!(version(&store), 1);
    let dated = store.get_inode(10).unwrap().unwrap().mtime;
    store.update_inode(10, &InodeUpdate::content_rewritten(Some(3), SystemTime::now())).unwrap();
    assert_eq!(version(&store), 2);
    assert_eq!(store.get_inode(10).unwrap().unwrap().mtime, dated, "a rewrite keeps the date");
    let touch = InodeUpdate { mtime: Some(SystemTime::UNIX_EPOCH), mode: Some(0o600), ..Default::default() };
    store.update_inode(10, &touch).unwrap();
    assert_eq!(version(&store), 2, "a touch and a chmod");
    store.save_inode(Arc::new(file)).unwrap();
    assert_eq!(version(&store), 2, "a stale copy saved again");
}

/// PA-78: the inode and its name go in together. When the name is taken,
/// the new inode is not left behind unreachable.
#[test]
fn a_new_inode_and_its_name_go_in_together() {
    let store = store();
    let mut first = create_test_inode(10);
    first.file_uuid = "blob-10".to_string();
    store.create_linked_inode(Arc::new(first), ROOT_INODE, "a.txt").unwrap();
    assert_eq!(store.lookup(ROOT_INODE, "a.txt").unwrap(), Some(10));
    assert_eq!(store.get_path(10).unwrap().as_deref(), Some("/a.txt"));

    let mut second = create_test_inode(11);
    second.file_uuid = "blob-11".to_string();
    let error = store.create_linked_inode(Arc::new(second), ROOT_INODE, "a.txt").unwrap_err();
    assert_eq!(crate::common::fs_error::FsError::errno_of(&*error), libc::EEXIST, "{error}");
    assert!(store.get_inode(11).unwrap().is_none(), "no unreachable inode");
    assert_eq!(store.lookup(ROOT_INODE, "a.txt").unwrap(), Some(10));
}

/// Save `inode` and link it as `parent/name`.
fn add(store: &TreeStore, inode: Inode, parent: u64, name: &str) -> u64 {
    let id = inode.id;
    store.save_inode(Arc::new(inode)).unwrap();
    store.link_child(parent, name, id).unwrap();
    id
}

/// 段 S11 (AR-15): every SQL form of the ACL rule says what
/// `common::acl` says, for every case of owner, mode and ACL and every
/// kind of caller: what a listing and the photo catalog let a caller
/// read and write of a file, and a folder's visibility set (seeing a
/// folder through what is below it).
#[test]
fn the_sql_forms_of_the_acl_say_what_the_rust_says() {
    use crate::common::acl::{self, push_reads, push_writes};
    let store = store();
    let count = |sql: &str, params: Vec<Box<dyn rusqlite::ToSql>>| -> bool {
        let conn = store.reader();
        conn.query_row(sql, params_from_iter(params.iter().map(|p| p.as_ref())), |row| row.get::<_, i64>(0)).unwrap() > 0
    };
    for (n, case) in acl::tests::cases().into_iter().enumerate() {
        // Each case alone in a folder only root reads.
        let folder_id = 1_000 + 2 * n as u64;
        let mut folder = create_test_dir(folder_id);
        folder.owner_uid = 0;
        folder.mode = 0o700;
        add(&store, folder, ROOT_INODE, &format!("case-{n}"));
        let mut item = case.clone();
        item.id = folder_id + 1;
        item.file_uuid = uuid::Uuid::new_v4().to_string();
        add(&store, item, folder_id, "item");
        let item = store.get_inode(folder_id + 1).unwrap().unwrap();
        for subject in acl::tests::subjects() {
            let what = format!("{:?} mode {:o} acl {:?}, {subject:?}", item.kind, item.mode, item.acl.entries);
            let mut sql = "SELECT COUNT(*) FROM inodes i WHERE i.ino = ?".to_string();
            let mut params: Vec<Box<dyn rusqlite::ToSql>> = vec![Box::new(item.id as i64)];
            push_reads(&mut sql, &mut params, "i", subject);
            assert_eq!(count(&sql, params), acl::reads(&item, subject), "reads: {what}");

            let mut sql = "SELECT COUNT(*) FROM inodes i WHERE i.ino = ?".to_string();
            let mut params: Vec<Box<dyn rusqlite::ToSql>> = vec![Box::new(item.id as i64)];
            push_writes(&mut sql, &mut params, "i", subject, false);
            assert_eq!(count(&sql, params), acl::writes(&item, subject), "writes: {what}");

            assert_eq!(
                store.is_visible_via_descendants(folder_id, subject.uid).unwrap(),
                acl::reads(&item, subject),
                "the folder's visibility set: {what}"
            );
        }
    }
}

/// Two names of one inode in one folder are two entries of its listing.
#[test]
fn both_names_of_a_hard_link_in_one_folder_are_listed() {
    let store = store();
    let dir = add(&store, create_test_dir(10), ROOT_INODE, "d");
    let file = add(&store, create_test_inode(11), dir, "a");
    store.link_child(dir, "b", file).unwrap();
    let names: Vec<String> = store.get_children_metadata(dir).unwrap().iter().map(|child| child.name.clone()).collect();
    assert_eq!(names, vec!["a".to_string(), "b".to_string()]);
}

#[test]
fn descendant_files_come_from_one_path_range_query() {
    let store = store();
    let a = add(&store, create_test_dir(10), ROOT_INODE, "a");
    let b = add(&store, create_test_dir(11), a, "b");
    let mut x = create_test_inode(20);
    x.file_uuid = "blob-x".to_string();
    add(&store, x, a, "x.txt");
    let mut y = create_test_inode(21);
    y.file_uuid = "blob-y".to_string();
    add(&store, y, b, "y.txt");
    let c = add(&store, create_test_dir(12), ROOT_INODE, "ab"); // shares the "/a" prefix bytes
    let mut z = create_test_inode(22);
    z.file_uuid = "blob-z".to_string();
    add(&store, z, c, "z.txt");

    let under_a = store.list_descendant_files(a, 100).unwrap().unwrap();
    let mut paths: Vec<_> = under_a.iter().map(|f| f.path.as_str()).collect();
    paths.sort();
    assert_eq!(paths, vec!["/a/b/y.txt", "/a/x.txt"], "no directories, nothing from /ab");
    assert_eq!(
        under_a.iter().find(|f| f.path == "/a/x.txt").unwrap().file_uuid,
        "blob-x"
    );

    let everything = store.list_descendant_files(ROOT_INODE, 100).unwrap().unwrap();
    assert_eq!(everything.len(), 3);

    let capped = store.list_descendant_files(ROOT_INODE, 2).unwrap().unwrap();
    assert_eq!(capped.len(), 2);

    assert!(store.list_descendant_files(9_999, 10).unwrap().is_none(), "unknown dir → None");
}

#[test]
fn root_is_seeded_with_path_and_guest_acl() {
    let store = store();
    let root = store.get_inode(ROOT_INODE).unwrap().unwrap();
    assert_eq!(root.kind, FileKind::Directory);
    assert_eq!(root.parent_id, 0);
    assert!(root.acl.entries.get("*").unwrap().contains(&Permission::Read));
    assert_eq!(store.get_path(ROOT_INODE).unwrap().as_deref(), Some("/"));
    assert!(store.readdir(ROOT_INODE).unwrap().is_empty());
}

#[test]
fn test_acl_persistence() {
    let store = store();
    let mut acl = Acl::default();
    acl.entries.insert(
        "user:1001".to_string(),
        vec![Permission::Read, Permission::Write],
    );
    acl.entries
        .insert("group:staff".to_string(), vec![Permission::Read]);
    let inode = Inode {
        acl: acl.clone(),
        ..create_test_inode(100)
    };
    store.save_inode(Arc::new(inode.clone())).unwrap();

    let loaded = store.get_inode(100).unwrap().expect("Inode should exist");
    let user_perms = loaded.acl.entries.get("user:1001").unwrap();
    assert!(user_perms.contains(&Permission::Read));
    assert!(user_perms.contains(&Permission::Write));
    assert_eq!(loaded.acl.entries.get("group:staff").unwrap().len(), 1);

    // Permissions are stored in their stable lowercase form.
    let stored: Vec<String> = {
        let conn = store.writer();
        let mut stmt = conn
            .prepare("SELECT permission FROM acls WHERE ino = 100 ORDER BY permission")
            .unwrap();
        stmt.query_map([], |r| r.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    };
    assert_eq!(stored, vec!["read", "read", "write"]);

    // Re-saving with a smaller ACL removes only the dropped rows.
    let mut smaller = inode.clone();
    smaller.acl.entries.remove("group:staff");
    store.save_inode(Arc::new(smaller)).unwrap();
    let loaded = store.get_inode(100).unwrap().unwrap();
    assert!(!loaded.acl.entries.contains_key("group:staff"));
    assert_eq!(loaded.acl.entries.get("user:1001").unwrap().len(), 2);
}

#[test]
fn xattrs_round_trip_and_diff() {
    let store = store();
    let mut inode = create_test_inode(5);
    inode.xattrs.insert("user.a".into(), b"1".to_vec());
    inode.xattrs.insert("user.b".into(), b"2".to_vec());
    store.save_inode(Arc::new(inode.clone())).unwrap();
    assert_eq!(store.get_inode(5).unwrap().unwrap().xattrs.len(), 2);

    inode.xattrs.remove("user.a");
    inode.xattrs.insert("user.b".into(), b"changed".to_vec());
    store.save_inode(Arc::new(inode)).unwrap();
    let loaded = store.get_inode(5).unwrap().unwrap();
    assert_eq!(loaded.xattrs.len(), 1);
    assert_eq!(loaded.xattrs.get("user.b").unwrap(), b"changed");
}

#[test]
fn tree_is_derived_from_dir_entries() {
    let store = store();
    let a = add(&store, create_test_dir(2), ROOT_INODE, "a");
    let b = add(&store, create_test_dir(3), a, "b");
    let f = add(&store, create_test_inode(4), b, "f.txt");

    assert_eq!(store.lookup(ROOT_INODE, "a").unwrap(), Some(a));
    assert_eq!(store.lookup(a, "b").unwrap(), Some(b));
    assert_eq!(store.lookup(a, "nope").unwrap(), None);
    assert_eq!(
        store.readdir(a).unwrap(),
        vec![DirEntry {
            name: "b".into(),
            ino: b
        }]
    );

    let loaded = store.get_inode(f).unwrap().unwrap();
    assert_eq!(loaded.parent_id, b);
    assert_eq!(loaded.name, "f.txt");
    assert_eq!(loaded.nlink, 1);
    assert_eq!(store.get_path(f).unwrap().as_deref(), Some("/a/b/f.txt"));
    assert_eq!(store.get_path(b).unwrap().as_deref(), Some("/a/b"));

    let children = store.get_children_metadata(b).unwrap();
    assert_eq!(children.len(), 1);
    assert_eq!(children[0].name, "f.txt");
    assert_eq!(children[0].parent_id, b);

    // Duplicate names are rejected.
    assert!(store.link_child(a, "b", f).is_err());
}

#[test]
fn hard_links_have_two_entries_and_two_paths() {
    let store = store();
    let a = add(&store, create_test_dir(2), ROOT_INODE, "a");
    let f = add(&store, create_test_inode(4), ROOT_INODE, "f");
    store.link_child(a, "g", f).unwrap();

    let loaded = store.get_inode(f).unwrap().unwrap();
    assert_eq!(loaded.nlink, 2);
    assert_eq!(loaded.parent_id, ROOT_INODE); // first link wins
    assert_eq!(loaded.name, "f");
    // Listed under the name it has in each directory.
    assert_eq!(store.get_children_metadata(a).unwrap()[0].name, "g");
    // The path is that of the name it shows, not the first by sort order.
    assert_eq!(store.get_path(f).unwrap().as_deref(), Some("/f"));

    assert_eq!(store.unlink_child(ROOT_INODE, "f").unwrap(), Some(f));
    let loaded = store.get_inode(f).unwrap().unwrap();
    assert_eq!(loaded.nlink, 1);
    assert_eq!(loaded.parent_id, a);
    assert_eq!(store.get_path(f).unwrap().as_deref(), Some("/a/g"));
    assert_eq!(store.unlink_child(ROOT_INODE, "f").unwrap(), None);
}

#[test]
fn rename_rewrites_subtree_paths() {
    let store = store();
    let a = add(&store, create_test_dir(2), ROOT_INODE, "a");
    let b = add(&store, create_test_dir(3), a, "b");
    let f = add(&store, create_test_inode(4), b, "f");
    let c = add(&store, create_test_dir(5), ROOT_INODE, "c");

    // Rename in place.
    store.rename_entry(a, "b", a, "bb").unwrap();
    assert_eq!(store.get_path(f).unwrap().as_deref(), Some("/a/bb/f"));
    assert_eq!(store.get_inode(b).unwrap().unwrap().name, "bb");

    // Move to another directory.
    store.rename_entry(a, "bb", c, "moved").unwrap();
    assert_eq!(store.lookup(a, "bb").unwrap(), None);
    assert_eq!(store.lookup(c, "moved").unwrap(), Some(b));
    assert_eq!(store.get_path(f).unwrap().as_deref(), Some("/c/moved/f"));
    assert_eq!(store.get_inode(b).unwrap().unwrap().parent_id, c);

    // Target exists / into itself / missing source.
    assert!(store.rename_entry(ROOT_INODE, "a", ROOT_INODE, "c").is_err());
    assert!(store.rename_entry(ROOT_INODE, "c", b, "loop").is_err());
    assert!(store.rename_entry(ROOT_INODE, "ghost", ROOT_INODE, "x").is_err());

    // A prefix that merely shares characters is untouched.
    let a2 = add(&store, create_test_dir(6), ROOT_INODE, "a2");
    store.rename_entry(ROOT_INODE, "a", ROOT_INODE, "z").unwrap();
    assert_eq!(store.get_path(a2).unwrap().as_deref(), Some("/a2"));
}

#[test]
fn remove_inode_cascades_entries_and_paths() {
    let store = store();
    let a = add(&store, create_test_dir(2), ROOT_INODE, "a");
    let f = add(&store, create_test_inode(3), a, "f");
    store.unlink_child(a, "f").unwrap();
    store.remove_inode(f).unwrap();
    store.unlink_child(ROOT_INODE, "a").unwrap();
    store.remove_inode(a).unwrap();
    assert!(store.get_inode(f).unwrap().is_none());
    let rows: i64 = store
        .writer()
        .query_row("SELECT COUNT(*) FROM inode_paths", [], |r| r.get(0))
        .unwrap();
    assert_eq!(rows, 1, "only the root path remains");
}

// --- SE-19: a name is taken out, or moved, only as the inode that was
// authorized for it ----------------------------------------------------

fn path_rows(store: &TreeStore) -> i64 {
    store
        .writer()
        .query_row("SELECT COUNT(*) FROM inode_paths", [], |r| r.get(0))
        .unwrap()
}

#[test]
fn unlink_child_if_takes_out_only_the_authorized_inode() {
    let store = store();
    let a = add(&store, create_test_inode(2), ROOT_INODE, "x");
    // A move puts another inode under the name after `a` was looked up.
    store.rename_entry(ROOT_INODE, "x", ROOT_INODE, "y").unwrap();
    let b = add(&store, create_test_inode(3), ROOT_INODE, "x");

    assert_eq!(store.unlink_child_if(ROOT_INODE, "x", a).unwrap(), UnlinkOutcome::NameChanged);
    assert_eq!(store.lookup(ROOT_INODE, "x").unwrap(), Some(b), "nothing changed");
    assert_eq!(store.lookup(ROOT_INODE, "y").unwrap(), Some(a));
    assert_eq!(store.unlink_child_if(ROOT_INODE, "ghost", a).unwrap(), UnlinkOutcome::NameChanged);

    assert_eq!(
        store.unlink_child_if(ROOT_INODE, "x", b).unwrap(),
        UnlinkOutcome::Removed { last_name: true }
    );
    assert_eq!(store.lookup(ROOT_INODE, "x").unwrap(), None);
}

/// The last name is counted when the name goes, not read before it.
#[test]
fn unlink_child_if_counts_the_other_names_in_the_same_step() {
    let store = store();
    let dir = add(&store, create_test_dir(2), ROOT_INODE, "dir");
    let f = add(&store, create_test_inode(3), ROOT_INODE, "f");

    // Read as one name, then a second one is added.
    assert_eq!(store.get_inode(f).unwrap().unwrap().nlink, 1);
    store.link_child(dir, "also", f).unwrap();
    assert_eq!(
        store.unlink_child_if(ROOT_INODE, "f", f).unwrap(),
        UnlinkOutcome::Removed { last_name: false },
        "another name keeps the inode"
    );
    assert!(store.get_inode(f).unwrap().is_some());
    assert_eq!(
        store.unlink_child_if(dir, "also", f).unwrap(),
        UnlinkOutcome::Removed { last_name: true }
    );
}

/// A second name is added only to an inode that still has one: after the
/// last name went (the inode waits for its removal) the new name would be
/// cascaded away with the row.
#[test]
fn link_existing_child_adds_a_name_only_to_an_inode_that_has_one() {
    let store = store();
    let dir = add(&store, create_test_dir(2), ROOT_INODE, "dir");
    let f = add(&store, create_test_inode(3), ROOT_INODE, "f");

    assert!(store.link_existing_child(dir, "also", f).unwrap());
    assert_eq!(store.lookup(dir, "also").unwrap(), Some(f));
    assert!(store.link_existing_child(dir, "also", f).is_err(), "a taken name is refused as link_child does");

    assert_eq!(store.unlink_child_if(ROOT_INODE, "f", f).unwrap(), UnlinkOutcome::Removed { last_name: false });
    assert_eq!(store.unlink_child_if(dir, "also", f).unwrap(), UnlinkOutcome::Removed { last_name: true });
    // The caller's lookup was before the last name went; the removal is
    // still to come.
    assert!(!store.link_existing_child(dir, "late", f).unwrap());
    assert_eq!(store.lookup(dir, "late").unwrap(), None, "no name was added");
    store.remove_inode(f).unwrap();
    assert!(store.get_inode(f).unwrap().is_none());
}

#[test]
fn unlink_child_if_refuses_a_folder_with_entries() {
    let store = store();
    let dir = add(&store, create_test_dir(2), ROOT_INODE, "dir");
    let f = add(&store, create_test_inode(3), dir, "f");
    assert_eq!(store.unlink_child_if(ROOT_INODE, "dir", dir).unwrap(), UnlinkOutcome::NotEmpty);
    assert_eq!(store.lookup(ROOT_INODE, "dir").unwrap(), Some(dir));
    assert_eq!(store.lookup(dir, "f").unwrap(), Some(f));
}

#[test]
fn remove_empty_directory_checks_the_name_and_the_entries_in_one_step() {
    let store = store();
    let d = add(&store, create_test_dir(2), ROOT_INODE, "d");
    let f = add(&store, create_test_inode(3), ROOT_INODE, "f");

    // Not a directory, and not the inode the name points at.
    assert_eq!(store.remove_empty_directory(ROOT_INODE, "f", f).unwrap(), RemoveDirOutcome::NotADirectory);
    assert_eq!(store.remove_empty_directory(ROOT_INODE, "d", f).unwrap(), RemoveDirOutcome::NameChanged);
    assert_eq!(store.remove_empty_directory(ROOT_INODE, "ghost", d).unwrap(), RemoveDirOutcome::NameChanged);

    // An entry that arrived after an emptiness check: it is still there
    // afterwards, named, and so is the directory.
    let late = add(&store, create_test_inode(4), d, "late");
    assert_eq!(store.remove_empty_directory(ROOT_INODE, "d", d).unwrap(), RemoveDirOutcome::NotEmpty);
    assert_eq!(store.lookup(d, "late").unwrap(), Some(late));
    assert!(store.get_inode(d).unwrap().is_some());

    store.unlink_child(d, "late").unwrap();
    store.remove_inode(late).unwrap();
    assert_eq!(store.remove_empty_directory(ROOT_INODE, "d", d).unwrap(), RemoveDirOutcome::Removed);
    assert_eq!(store.lookup(ROOT_INODE, "d").unwrap(), None);
    assert!(store.get_inode(d).unwrap().is_none(), "the directory's row goes with its name");
    assert_eq!(path_rows(&store), 2, "the root and f");
}

/// SE-21: the sequence that used to lose names. A folder and a file move
/// into `d` after an emptiness check; the removal then refuses and
/// nothing is nameless. Once `d` has gone, nothing can be moved into it
/// (its row is the foreign key), so no entry is ever cascaded away.
#[test]
fn entries_that_arrive_before_a_folder_removal_keep_their_names() {
    let store = store();
    let p = add(&store, create_test_dir(2), ROOT_INODE, "p");
    let d = add(&store, create_test_dir(3), p, "d");
    let x = add(&store, create_test_dir(4), ROOT_INODE, "x");
    let f = add(&store, create_test_inode(5), x, "f.txt");
    assert!(store.readdir(d).unwrap().is_empty(), "the check that passed");

    store.rename_entry(ROOT_INODE, "x", d, "x").unwrap();
    let new = add(&store, create_test_inode(7), d, "new.txt");

    assert_eq!(store.remove_empty_directory(p, "d", d).unwrap(), RemoveDirOutcome::NotEmpty);
    assert_eq!(store.lookup(d, "x").unwrap(), Some(x));
    assert_eq!(store.lookup(x, "f.txt").unwrap(), Some(f));
    assert_eq!(store.lookup(d, "new.txt").unwrap(), Some(new));
    assert!(store.list_nameless_inodes().unwrap().is_empty());

    // Emptied, it goes; a move to it afterwards is refused whole.
    store.unlink_child(d, "new.txt").unwrap();
    store.remove_inode(new).unwrap();
    store.rename_entry(d, "x", ROOT_INODE, "x").unwrap();
    assert_eq!(store.remove_empty_directory(p, "d", d).unwrap(), RemoveDirOutcome::Removed);
    assert!(store.rename_entry(ROOT_INODE, "x", d, "x").is_err());
    assert_eq!(store.lookup(ROOT_INODE, "x").unwrap(), Some(x));
    assert_eq!(store.lookup(x, "f.txt").unwrap(), Some(f));
    assert!(store.list_nameless_inodes().unwrap().is_empty());
}

/// `depth` folders called `name`, each in the one before, numbered from
/// `first_id`: the first and the deepest.
fn folder_chain(store: &TreeStore, first_id: u64, parent: u64, name: &str, depth: usize) -> (u64, u64) {
    let mut cursor = parent;
    let mut first = 0;
    for n in 0..depth {
        cursor = add(store, create_test_dir(first_id + n as u64), cursor, name);
        if n == 0 {
            first = cursor;
        }
    }
    (first, cursor)
}

fn all_paths(store: &TreeStore) -> Vec<(String, i64)> {
    let conn = store.writer();
    let mut stmt = conn.prepare("SELECT path, ino FROM inode_paths ORDER BY path").unwrap();
    let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
    let paths: Vec<(String, i64)> = rows.map(|row| row.unwrap()).collect();
    paths
}

/// SE-54: a folder tree moved or renamed is held to the path limit the
/// folder creations keep (SD-12), by its deepest folder; a file has no
/// folders to measure, and a tree that stays within the limit moves.
#[test]
fn a_move_that_would_pass_the_path_limit_changes_nothing() {
    let store = store();
    // "/a" ... 2,000 deep: 4,000 bytes. "/b" ... 1,000 deep: 2,000 bytes.
    let (tall, _) = folder_chain(&store, 10, ROOT_INODE, "a", 2000);
    let (_, bottom) = folder_chain(&store, 10_000, ROOT_INODE, "b", 1000);
    let before = all_paths(&store);

    assert_eq!(
        store.rename_entry_if(ROOT_INODE, "a", tall, bottom, "a", None).unwrap(),
        RenameOutcome::PathTooLong
    );
    assert!(store.rename_entry(ROOT_INODE, "a", bottom, "a").is_err());
    assert_eq!(store.lookup(ROOT_INODE, "a").unwrap(), Some(tall));
    assert!(store.readdir(bottom).unwrap().is_empty());
    assert_eq!(all_paths(&store), before, "no path row changed");

    // The same tree renamed to a name longer than the limit leaves room
    // for; a short one is fine (4,001 bytes).
    let long = "x".repeat(200);
    assert_eq!(
        store.rename_entry_if(ROOT_INODE, "a", tall, ROOT_INODE, &long, None).unwrap(),
        RenameOutcome::PathTooLong
    );
    assert_eq!(all_paths(&store), before);
    assert!(matches!(
        store.rename_entry_if(ROOT_INODE, "a", tall, ROOT_INODE, "bb", None).unwrap(),
        RenameOutcome::Renamed { .. }
    ));

    // A file is not a folder: it goes anywhere a name is free; so does a
    // folder that fits.
    let file = add(&store, create_test_inode(20_000), ROOT_INODE, "f.txt");
    assert!(matches!(
        store.rename_entry_if(ROOT_INODE, "f.txt", file, bottom, "f.txt", None).unwrap(),
        RenameOutcome::Renamed { .. }
    ));
    let small = add(&store, create_test_dir(20_001), ROOT_INODE, "s");
    assert!(matches!(
        store.rename_entry_if(ROOT_INODE, "s", small, bottom, "s", None).unwrap(),
        RenameOutcome::Renamed { .. }
    ));
}

/// A rename over a name that goes out of the way is one transaction: a
/// refusal for the path puts the replaced name back.
#[test]
fn a_refused_move_leaves_the_name_it_would_have_replaced() {
    let store = store();
    let (tall, _) = folder_chain(&store, 10, ROOT_INODE, "a", 2000);
    let name = "t".repeat(200);
    let target = add(&store, create_test_dir(20_000), ROOT_INODE, &name);
    let before = all_paths(&store);

    let outcome = store
        .rename_entry_if(ROOT_INODE, "a", tall, ROOT_INODE, &name, Some(target))
        .unwrap();

    assert_eq!(outcome, RenameOutcome::PathTooLong);
    assert_eq!(store.lookup(ROOT_INODE, &name).unwrap(), Some(target));
    assert!(store.get_inode(target).unwrap().is_some());
    assert_eq!(store.lookup(ROOT_INODE, "a").unwrap(), Some(tall));
    assert_eq!(all_paths(&store), before);
}

#[test]
fn rename_entry_if_moves_only_the_authorized_inode() {
    let store = store();
    let a = add(&store, create_test_inode(2), ROOT_INODE, "x");
    store.rename_entry(ROOT_INODE, "x", ROOT_INODE, "y").unwrap();
    let b = add(&store, create_test_inode(3), ROOT_INODE, "x");

    assert_eq!(
        store.rename_entry_if(ROOT_INODE, "x", a, ROOT_INODE, "z", None).unwrap(),
        RenameOutcome::NameChanged
    );
    assert_eq!(store.lookup(ROOT_INODE, "x").unwrap(), Some(b), "the other inode was not moved");
    assert_eq!(store.lookup(ROOT_INODE, "z").unwrap(), None);

    assert_eq!(
        store.rename_entry_if(ROOT_INODE, "y", a, ROOT_INODE, "z", None).unwrap(),
        RenameOutcome::Renamed { replaced: None }
    );
    assert_eq!(store.lookup(ROOT_INODE, "z").unwrap(), Some(a));
    assert_eq!(store.get_path(a).unwrap().as_deref(), Some("/z"));

    // A taken name is not replaced unless the caller said it replaces that inode.
    assert_eq!(
        store.rename_entry_if(ROOT_INODE, "z", a, ROOT_INODE, "x", None).unwrap(),
        RenameOutcome::TargetTaken
    );
    assert_eq!(
        store.rename_entry_if(ROOT_INODE, "z", a, ROOT_INODE, "x", Some(a)).unwrap(),
        RenameOutcome::TargetTaken,
        "the name holds another inode than the one named"
    );
    assert_eq!(store.lookup(ROOT_INODE, "z").unwrap(), Some(a));
    assert_eq!(store.lookup(ROOT_INODE, "x").unwrap(), Some(b));
}

#[test]
fn rename_entry_if_replaces_the_authorized_target_in_the_same_step() {
    let store = store();
    let dir = add(&store, create_test_dir(2), ROOT_INODE, "dir");
    let src = add(&store, create_test_inode(3), ROOT_INODE, "src");
    let dst = add(&store, create_test_inode(4), ROOT_INODE, "dst");
    store.link_child(dir, "dst-too", dst).unwrap();

    assert_eq!(
        store.rename_entry_if(ROOT_INODE, "src", src, ROOT_INODE, "dst", Some(dst)).unwrap(),
        RenameOutcome::Renamed { replaced: Some(ReplacedName { ino: dst, last_name: false }) },
        "dst keeps its name in dir"
    );
    assert_eq!(store.lookup(ROOT_INODE, "dst").unwrap(), Some(src));
    assert_eq!(store.lookup(dir, "dst-too").unwrap(), Some(dst));
    assert!(store.get_inode(dst).unwrap().is_some());

    // A folder is replaced only while it is empty, and goes with its row.
    let d1 = add(&store, create_test_dir(5), ROOT_INODE, "d1");
    let d2 = add(&store, create_test_dir(6), ROOT_INODE, "d2");
    let inside = add(&store, create_test_inode(7), d2, "inside");
    assert_eq!(
        store.rename_entry_if(ROOT_INODE, "d1", d1, ROOT_INODE, "d2", Some(d2)).unwrap(),
        RenameOutcome::TargetNotEmpty
    );
    assert_eq!(store.lookup(d2, "inside").unwrap(), Some(inside), "nothing changed");
    store.unlink_child(d2, "inside").unwrap();
    store.remove_inode(inside).unwrap();
    assert_eq!(
        store.rename_entry_if(ROOT_INODE, "d1", d1, ROOT_INODE, "d2", Some(d2)).unwrap(),
        RenameOutcome::Renamed { replaced: Some(ReplacedName { ino: d2, last_name: true }) }
    );
    assert_eq!(store.lookup(ROOT_INODE, "d2").unwrap(), Some(d1));
    assert!(store.get_inode(d2).unwrap().is_none());
    assert_eq!(store.get_path(d1).unwrap().as_deref(), Some("/d2"));
}

/// A move that cannot happen puts back what it would have replaced.
#[test]
fn a_failed_rename_entry_if_leaves_the_target_alone() {
    let store = store();
    let a = add(&store, create_test_dir(2), ROOT_INODE, "a");
    let b = add(&store, create_test_dir(3), a, "b");
    let before = path_rows(&store);
    // Moving `a` into its own subtree, over the name `b` holds.
    assert!(store.rename_entry_if(ROOT_INODE, "a", a, a, "b", Some(b)).is_err());
    assert_eq!(store.lookup(a, "b").unwrap(), Some(b));
    assert_eq!(store.lookup(ROOT_INODE, "a").unwrap(), Some(a));
    assert_eq!(path_rows(&store), before);
}

/// AR-16: every change to the tree keeps the visibility sets right in its
/// own transaction, and says which folders' sets changed. Nothing has to
/// be refreshed after it.
#[test]
fn descendant_visibility_follows_every_change_of_the_tree() {
    let store = store();
    let (events, mut heard) = tokio::sync::broadcast::channel(64);
    store.announce_visibility_to(Arc::new(crate::common::event::EventBus::new(events)));
    let mut announced = || {
        let mut inos = Vec::new();
        while let Ok(crate::common::event::FsEvent::AclUpdated { ino, .. }) = heard.try_recv() {
            inos.push(ino);
        }
        inos
    };
    // Root(1) -> A(2) -> B(3) -> C(4); only C is readable by 1001.
    let a = add(&store, create_test_dir(2), ROOT_INODE, "A");
    let b = add(&store, create_test_dir(3), a, "B");
    announced();
    let mut c = create_test_inode(4);
    c.acl.entries.insert("1001".to_string(), vec![Permission::Read]);
    let c = add(&store, c, b, "C");
    let changed = announced();
    assert!(changed.contains(&b) && changed.contains(&a), "{changed:?}");
    for dir in [b, a, ROOT_INODE] {
        assert!(store.is_visible_via_descendants(dir, 1001).unwrap());
    }
    assert!(!store.is_visible_via_descendants(a, 1002).unwrap());
    // The owner (1000) is a direct principal of every node too.
    assert!(store.is_visible_via_descendants(a, 1000).unwrap());

    // Read taken away: the set retracts all the way up.
    let mut c_inode = (*store.get_inode(c).unwrap().unwrap()).clone();
    c_inode.acl.entries.clear();
    store.save_inode(Arc::new(c_inode.clone())).unwrap();
    assert!(!store.is_visible_via_descendants(b, 1001).unwrap());
    assert!(!store.is_visible_via_descendants(ROOT_INODE, 1001).unwrap());

    // A second visible child keeps the folder visible after one is gone.
    let mut d = create_test_inode(5);
    d.acl.entries.insert("1001".to_string(), vec![Permission::Read]);
    add(&store, d, b, "D");
    c_inode.acl.entries.insert("1001".to_string(), vec![Permission::Read]);
    store.save_inode(Arc::new(c_inode)).unwrap();
    store.unlink_child(b, "C").unwrap();
    store.remove_inode(c).unwrap();
    assert!(store.is_visible_via_descendants(b, 1001).unwrap());
    assert!(store.is_visible_via_descendants(a, 1001).unwrap());
    assert!(!store.is_visible_via_descendants(a, 4242).unwrap());

    // A move takes it out of one folder and into another.
    let e = add(&store, create_test_dir(6), ROOT_INODE, "E");
    store.rename_entry(b, "D", e, "D").unwrap();
    assert!(!store.is_visible_via_descendants(b, 1001).unwrap());
    assert!(store.is_visible_via_descendants(e, 1001).unwrap());
    assert!(store.verify_visibility().unwrap().is_empty());
}

/// The sets are kept without reading every entry of a folder
/// (performance-2026-12-26.md): after any change they are still what all of
/// the entries give.
#[test]
fn the_sets_are_what_a_full_look_gives_after_any_change() {
    use crate::common::metadata::InodeUpdate;
    let store = store();
    // A fixed sequence (xorshift), the same in every run.
    let mut state = 0x9e37_79b9_7f4a_7c15_u64;
    let mut pick = |n: usize| {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        (state % n as u64) as usize
    };
    let principals = ["1001", "1002", "*"];
    let mut folders = vec![ROOT_INODE];
    // Every name: its folder, itself, what it names, whether that is a folder.
    let mut names: Vec<(u64, String, u64, bool)> = Vec::new();
    for step in 0..600u64 {
        let folder = folders[pick(folders.len())];
        match pick(8) {
            0 | 1 => {
                let is_folder = pick(3) == 0;
                let ino = 100 + step;
                let mut inode = if is_folder { create_test_dir(ino) } else { create_test_inode(ino) };
                inode.owner_uid = 1000 + pick(3) as u32;
                if pick(2) == 0 {
                    inode.acl.entries.insert(principals[pick(3)].to_string(), vec![Permission::Read]);
                }
                let name = format!("n{step}");
                add(&store, inode, folder, &name);
                names.push((folder, name, ino, is_folder));
                if is_folder {
                    folders.push(ino);
                }
            }
            2 if !names.is_empty() => {
                let (_, _, ino, _) = names[pick(names.len())];
                let entries = (pick(2) == 0).then(|| (principals[pick(3)].to_string(), vec![Permission::Read]));
                let acl = Acl { entries: entries.into_iter().collect(), ..Acl::default() };
                let update = InodeUpdate { acl: Some(acl), owner_uid: Some(1000 + pick(3) as u32), ..Default::default() };
                store.update_inode(ino, &update).unwrap();
            }
            3 | 4 if !names.is_empty() => {
                let at = pick(names.len());
                let (from, name, ino, _) = names[at].clone();
                let to = format!("m{step}");
                // Refused for a folder into itself: nothing changes then.
                if let Ok(RenameOutcome::Renamed { .. }) = store.rename_entry_if(from, &name, ino, folder, &to, None) {
                    names[at].0 = folder;
                    names[at].1 = to;
                }
            }
            5 if names.len() > 1 => {
                // A file over another file of any folder.
                let (at, over) = (pick(names.len()), pick(names.len()));
                let (from, name, ino, is_folder) = names[at].clone();
                let (to, to_name, target, target_is_folder) = names[over].clone();
                if !is_folder && !target_is_folder && ino != target {
                    store.rename_entry_if(from, &name, ino, to, &to_name, Some(target)).unwrap();
                    names[at].0 = to;
                    names[at].1 = to_name;
                    names.remove(over);
                }
            }
            6 if !names.is_empty() => {
                let at = pick(names.len());
                let (from, name, ino, is_folder) = names[at].clone();
                let gone = if is_folder {
                    store.remove_empty_directory(from, &name, ino).unwrap() == RemoveDirOutcome::Removed
                } else {
                    store.unlink_files_if(from, &[(&name, ino)]).unwrap();
                    true
                };
                if gone {
                    names.remove(at);
                    folders.retain(|folder| *folder != ino);
                }
            }
            7 if !names.is_empty() => {
                let (_, _, ino, is_folder) = names[pick(names.len())].clone();
                if !is_folder {
                    let name = format!("l{step}");
                    store.link_child(folder, &name, ino).unwrap();
                    names.push((folder, name, ino, false));
                }
            }
            _ => {}
        }
        assert_eq!(store.verify_visibility().unwrap(), Vec::<u64>::new(), "after step {step}");
    }
    assert!(names.len() > 20 && folders.len() > 5, "the walk kept something: {} {}", names.len(), folders.len());
}

/// SD-55: a file named in two folders. Read taken away from it is taken
/// out of both folders and everything above them, not only from the
/// folder of its first name.
#[test]
fn a_hard_linked_file_is_refreshed_above_every_name() {
    let store = store();
    // Root -> A -> B and Root -> C -> D; f is named in B and in D.
    let a = add(&store, create_test_dir(2), ROOT_INODE, "A");
    let b = add(&store, create_test_dir(3), a, "B");
    let c = add(&store, create_test_dir(4), ROOT_INODE, "C");
    let d = add(&store, create_test_dir(5), c, "D");
    let mut f = create_test_inode(6);
    f.acl.entries.insert("1001".to_string(), vec![Permission::Read]);
    let f = add(&store, f, b, "f");
    store.link_child(d, "g", f).unwrap();
    for dir in [b, a, d, c] {
        assert!(store.is_visible_via_descendants(dir, 1001).unwrap());
    }
    let mut inode = (*store.get_inode(f).unwrap().unwrap()).clone();
    inode.acl.entries.clear();
    store.save_inode(Arc::new(inode)).unwrap();
    for dir in [b, a, d, c, ROOT_INODE] {
        assert!(!store.is_visible_via_descendants(dir, 1001).unwrap());
    }
    // The owner stays: the file is still theirs.
    assert!(store.is_visible_via_descendants(c, 1000).unwrap());
}

/// The rebuild lets the writer go between batches (it used to hold it for
/// the whole tree): a write made from `between` would wait forever
/// otherwise.
#[test]
fn the_visibility_rebuild_frees_the_writer_between_batches() {
    let store = store();
    let a = add(&store, create_test_dir(2), ROOT_INODE, "A");
    add(&store, create_test_dir(3), a, "B");
    store.writer().execute("DELETE FROM inode_visibility", []).unwrap();
    let mut gaps = 0;
    let rewritten = store
        .rebuild_visibility_in(1, &mut || {
            gaps += 1;
            store.writer().execute("DELETE FROM inode_visibility WHERE ino = -1", []).unwrap();
        })
        .unwrap();
    assert_eq!(gaps, 2);
    assert_eq!(rewritten, 2);
    assert_eq!(store.rebuild_visibility().unwrap(), 0);
    assert!(store.verify_visibility().unwrap().is_empty());
}

/// AR-16: sets that went wrong (a store from before, a write made around
/// the store) are found, and rebuilt from the deepest folder up.
#[test]
fn wrong_visibility_sets_are_found_and_rebuilt() {
    let store = store();
    let a = add(&store, create_test_dir(2), ROOT_INODE, "A");
    let b = add(&store, create_test_dir(3), a, "B");
    let mut f = create_test_inode(4);
    f.acl.entries.insert("1001".to_string(), vec![Permission::Read]);
    add(&store, f, b, "f");
    assert!(store.verify_visibility().unwrap().is_empty());
    store.writer().execute("DELETE FROM inode_visibility", []).unwrap();
    let mut wrong = store.verify_visibility().unwrap();
    wrong.sort();
    assert_eq!(wrong, vec![ROOT_INODE, a, b]);
    assert_eq!(store.rebuild_visibility().unwrap(), 3);
    assert!(store.verify_visibility().unwrap().is_empty());
    assert!(store.is_visible_via_descendants(ROOT_INODE, 1001).unwrap());
}


#[test]
fn file_uuid_lookup_uses_an_index() {
    let store = store();
    let conn = store.writer();
    let mut stmt = conn
        .prepare("EXPLAIN QUERY PLAN SELECT ino FROM inodes WHERE uuid = 'x'")
        .unwrap();
    let plan: Vec<String> = stmt
        .query_map([], |row| row.get::<_, String>(3))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert!(plan.iter().any(|line| line.contains("INDEX")), "{plan:?}");
}

#[test]
fn get_inode_by_uuid_round_trips() {
    let store = store();
    let mut inode = create_test_inode(30);
    inode.file_uuid = "uuid-30".to_string();
    store.save_inode(Arc::new(inode)).unwrap();
    assert_eq!(store.get_inode_by_uuid("uuid-30").unwrap().unwrap().id, 30);
    assert!(store.get_inode_by_uuid("missing").unwrap().is_none());
}

#[test]
fn rich_metadata_is_stored_separately_and_cascades() {
    let store = store();
    store.save_inode(Arc::new(create_test_inode(7))).unwrap();
    assert_eq!(store.get_rich_metadata(7).unwrap(), None);
    store.set_rich_metadata(7, 3, Some("{\"a\":1}")).unwrap();
    assert_eq!(
        store.get_rich_metadata(7).unwrap(),
        Some(RichMetadataRow { source_version: 3, json: Some("{\"a\":1}".to_string()) })
    );
    // Re-saving the inode does not touch it.
    store.save_inode(Arc::new(create_test_inode(7))).unwrap();
    assert!(store.get_rich_metadata(7).unwrap().is_some());
    // Extracted again, and found nothing.
    store.set_rich_metadata(7, 4, None).unwrap();
    assert_eq!(store.get_rich_metadata(7).unwrap(), Some(RichMetadataRow { source_version: 4, json: None }));
    store.remove_inode(7).unwrap();
    assert_eq!(store.get_rich_metadata(7).unwrap(), None);
}

#[test]
fn every_inode_has_its_own_uuid_and_symlinks_keep_their_target() {
    let store = store();
    let mut f = create_test_inode(20);
    f.file_uuid = "blob-20".to_string();
    store.save_inode(Arc::new(f)).unwrap();

    // One uuid, one inode: a second inode with the same uuid is refused,
    // so in-place writes can never leak into another file.
    let mut g = create_test_inode(21);
    g.file_uuid = "blob-20".to_string();
    assert!(store.save_inode(Arc::new(g)).is_err());
    assert!(store.get_inode(21).unwrap().is_none());
    // Saved again with another, it keeps its first; saved without one,
    // it is refused.
    let mut h = create_test_inode(22);
    h.file_uuid = "blob-22".to_string();
    store.save_inode(Arc::new(h.clone())).unwrap();
    h.file_uuid = "blob-22-again".to_string();
    store.save_inode(Arc::new(h)).unwrap();
    assert_eq!(store.get_inode(22).unwrap().unwrap().file_uuid, "blob-22");
    let mut nameless = create_test_inode(23);
    nameless.file_uuid = String::new();
    assert!(store.save_inode(Arc::new(nameless)).is_err());

    let mut link = create_test_inode(30);
    link.kind = FileKind::Symlink;
    link.mode = 0o777;
    link.symlink_target = Some("/somewhere/else".to_string());
    store.save_inode(Arc::new(link)).unwrap();
    let loaded = store.get_inode(30).unwrap().unwrap();
    assert_eq!(loaded.symlink_target.as_deref(), Some("/somewhere/else"));
    // The CHECK constraint refuses a symlink without a target.
    let mut broken = create_test_inode(31);
    broken.kind = FileKind::Symlink;
    assert!(store.save_inode(Arc::new(broken)).is_err());
}

#[test]
fn next_inode_never_reuses_an_existing_id() {
    let store = store();
    store.save_inode(Arc::new(create_test_inode(500))).unwrap();
    assert_eq!(store.next_inode().unwrap(), 501);
    assert_eq!(store.next_inode().unwrap(), 502);
}

/// The numbers taken together are given out one by one, past an inode saved
/// in the middle of them, and none comes back after a restart.
#[test]
fn next_inode_goes_past_a_number_taken_meanwhile_and_a_restart() {
    let db = Arc::new(Database::open_temp().unwrap());
    let store = TreeStore::new(db.clone()).unwrap();
    let first = store.next_inode().unwrap();
    assert_eq!(store.next_inode().unwrap(), first + 1);
    store.save_inode(Arc::new(create_test_inode(first + 5))).unwrap();
    let past = store.next_inode().unwrap();
    assert!(past > first + 5);
    drop(store);
    assert!(TreeStore::new(db).unwrap().next_inode().unwrap() > past);
}

/// performance-2026-12-26.md: rows and names are kept between writes, and
/// the first read after any write sees it, by whichever store it was made.
#[test]
fn what_was_read_is_kept_until_something_is_written() {
    use crate::common::metadata::InodeUpdate;
    let db = Arc::new(Database::open_temp().unwrap());
    let store = TreeStore::new(db.clone()).unwrap();
    assert_eq!(store.lookup(ROOT_INODE, "a").unwrap(), None);
    let file = add(&store, create_test_inode(10), ROOT_INODE, "a");
    assert_eq!(store.lookup(ROOT_INODE, "a").unwrap(), Some(file));

    let read = store.get_inode(file).unwrap().unwrap();
    assert!(Arc::ptr_eq(&read, &store.get_inode(file).unwrap().unwrap()), "read again with nothing written");
    let shared = Acl { entries: HashMap::from([("1001".to_string(), vec![Permission::Read])]), ..Acl::default() };
    store.update_inode(file, &InodeUpdate { acl: Some(shared), ..Default::default() }).unwrap();
    assert_eq!(store.get_inode(file).unwrap().unwrap().acl.entries.len(), 1);

    // Another store's write, on the same writer.
    db.writer().execute("UPDATE inodes SET size = 7 WHERE ino = ?1", params![file as i64]).unwrap();
    assert_eq!(store.get_inode(file).unwrap().unwrap().size, 7);

    // While the writer is out, nothing is given out and nothing kept.
    {
        let writer = db.writer();
        assert_eq!(db.settled(), None);
        writer.execute("UPDATE inodes SET size = 8 WHERE ino = ?1", params![file as i64]).unwrap();
        assert_eq!(store.get_inode(file).unwrap().unwrap().size, 8);
    }
    store.unlink_child(ROOT_INODE, "a").unwrap();
    assert_eq!(store.lookup(ROOT_INODE, "a").unwrap(), None);
    store.remove_inode(file).unwrap();
    assert!(store.get_inode(file).unwrap().is_none());
}

/// A change no writer of this process made is seen within a second.
#[test]
fn a_change_made_around_the_store_is_seen_soon() {
    let db = Arc::new(Database::open_temp().unwrap());
    let store = TreeStore::new(db.clone()).unwrap();
    let file = add(&store, create_test_inode(10), ROOT_INODE, "a");
    store.get_inode(file).unwrap();
    db.open_connection().unwrap().execute("UPDATE inodes SET size = 9 WHERE ino = ?1", params![file as i64]).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(1100));
    assert_eq!(store.get_inode(file).unwrap().unwrap().size, 9);
}

/// A row too large to hold thousands of is read each time.
#[test]
fn a_large_row_is_not_kept() {
    let store = store();
    let mut file = create_test_inode(10);
    file.xattrs.insert("user.big".to_string(), vec![0; 10_000]);
    let file = add(&store, file, ROOT_INODE, "big");
    let read = store.get_inode(file).unwrap().unwrap();
    assert!(!Arc::ptr_eq(&read, &store.get_inode(file).unwrap().unwrap()));
}

#[test]
fn recursive_size_sums_files_below_a_directory() {
    let store = store();
    let a = add(&store, create_test_dir(2), ROOT_INODE, "a");
    let b = add(&store, create_test_dir(3), a, "b");
    let mut f1 = create_test_inode(4);
    f1.size = 10;
    add(&store, f1, a, "f1");
    let mut f2 = create_test_inode(5);
    f2.size = 32;
    add(&store, f2, b, "f2");
    assert_eq!(store.get_recursive_size(a).unwrap(), 42);
    // The batch form answers every directory in one query, and has to
    // agree with the single one for each.
    let empty = add(&store, create_test_dir(6), ROOT_INODE, "empty");
    let batch = store.get_recursive_sizes(&[a, b, 5, empty, 9999]).unwrap();
    assert_eq!(batch.get(&a), Some(&42));
    assert_eq!(batch.get(&b), Some(&32));
    // A file is not a directory: the batch form only walks dir_entries, so
    // a leaf simply has no descendants. Callers ask it only for
    // directories, and a missing key means 0.
    assert_eq!(batch.get(&5), None);
    assert_eq!(batch.get(&empty), None, "an empty directory has no rows");
    assert_eq!(batch.get(&9999), None, "an unknown ino is absent, not an error");
    assert!(store.get_recursive_sizes(&[]).unwrap().is_empty());
    assert_eq!(store.get_recursive_size(b).unwrap(), 32);
    assert_eq!(store.get_recursive_size(5).unwrap(), 32);
}

/// SE-4: a folder's size for one caller counts only the files that
/// caller could see, not the whole subtree.
#[test]
fn recursive_size_for_a_viewer_counts_only_the_files_the_viewer_sees() {
    let store = store();
    // /F is shared by Read; its files belong to 10001 (the owner), 10002
    // (the reader), or are readable by 10002 / everyone through the ACL.
    let dir = add(&store, create_test_dir(2), ROOT_INODE, "F");
    let sub = add(&store, create_test_dir(3), dir, "sub");
    let mut hidden = create_test_inode(4);
    hidden.owner_uid = 10001;
    hidden.size = 1000;
    add(&store, hidden, dir, "hidden");
    let mut hidden_deep = create_test_inode(5);
    hidden_deep.owner_uid = 10001;
    hidden_deep.size = 7000;
    add(&store, hidden_deep, sub, "hidden-deep");
    let mut own = create_test_inode(6);
    own.owner_uid = 10002;
    own.size = 5;
    add(&store, own, sub, "own");
    let mut by_acl = create_test_inode(7);
    by_acl.owner_uid = 10001;
    by_acl.size = 20;
    by_acl.acl.entries.insert("10002".to_string(), vec![Permission::Read]);
    add(&store, by_acl, dir, "by-acl");
    let mut by_star = create_test_inode(8);
    by_star.owner_uid = 10001;
    by_star.size = 300;
    by_star.acl.entries.insert("*".to_string(), vec![Permission::Read]);
    add(&store, by_star, sub, "by-star");
    let mut write_only = create_test_inode(9);
    write_only.owner_uid = 10001;
    write_only.size = 40000;
    write_only.acl.entries.insert("10002".to_string(), vec![Permission::Write]);
    add(&store, write_only, dir, "write-only");

    let all = 1000 + 7000 + 5 + 20 + 300 + 40000;
    assert_eq!(store.get_recursive_sizes(&[dir]).unwrap()[&dir], all);

    let seen = |uid: u32| store.get_recursive_sizes_visible_to(&[dir, sub], uid).unwrap();
    // 10002: its own file, the ACL grant and the `*` grant. Not the
    // others' files, and not a Write that carries no Read.
    let reader = seen(10002);
    assert_eq!(reader[&dir], 5 + 20 + 300);
    assert_eq!(reader[&sub], 5 + 300);
    // The owner sees what it owns (not the reader's file), and `*` still
    // reaches a stranger.
    assert_eq!(seen(10001)[&dir], all - 5, "all but the reader's own file");
    assert_eq!(seen(10003)[&dir], 300);
    // Nothing visible is an absent key, which the caller reads as 0.
    assert_eq!(seen(10003).get(&sub), Some(&300));
    assert_eq!(store.get_recursive_sizes_visible_to(&[dir], 14242).unwrap()[&dir], 300);
}

/// More folders than SQLite takes parameters in one statement (32766 in
/// the bundled build): the batch is chunked, not an error a caller reads
/// as "every size is 0" (explorer-huge-folders-2026-12-11.md).
#[test]
fn recursive_sizes_answer_more_folders_than_one_statement_takes() {
    let store = store();
    let a = add(&store, create_test_dir(2), ROOT_INODE, "a");
    let mut f = create_test_inode(3);
    f.size = 7;
    add(&store, f, a, "f");
    // Unknown inos are absent, not an error, so the batch needs no rows.
    let mut inos: Vec<u64> = (1_000_000..1_040_000).collect();
    inos.push(a);
    assert_eq!(store.get_recursive_sizes(&inos).unwrap().get(&a), Some(&7));
    assert_eq!(store.get_recursive_sizes_visible_to(&inos, 1000).unwrap().get(&a), Some(&7));
}

#[test]
fn read_connection_sees_committed_writes_on_disk_db() {
    let dir = std::env::temp_dir().join(format!(
        "metadata-store-read-conn-{}-{}",
        std::process::id(),
        uuid::Uuid::new_v4()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("metadata.db");
    let store = TreeStore::new(Arc::new(Database::open(&path, &crate::stores::db::METADATA).unwrap())).unwrap();
    let mut inode = create_test_inode(40);
    inode.file_uuid = "uuid-40".to_string();
    store.save_inode(Arc::new(inode)).unwrap();
    assert!(store.get_inode(40).unwrap().is_some());
    assert_eq!(store.get_inode_by_uuid("uuid-40").unwrap().unwrap().id, 40);
    store.remove_inode(40).unwrap();
    assert!(store.get_inode(40).unwrap().is_none());
    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
}



/// SR-12: who wrote an inode's content is kept apart from its owner, and
/// a later save of the whole row does not drop it.
#[test]
fn the_content_writer_is_recorded_and_survives_a_save() {
    let store = store();
    let file = add(&store, create_test_inode(2), ROOT_INODE, "a.txt");
    assert_eq!(store.get_content_writer(file).unwrap(), None);
    store.note_content_writer(file, 2002).unwrap();
    assert_eq!(store.get_content_writer(file).unwrap(), Some(2002));
    let inode = store.get_inode(file).unwrap().unwrap();
    store.save_inode(inode).unwrap();
    assert_eq!(store.get_content_writer(file).unwrap(), Some(2002));
    store.note_content_writer(file, 2003).unwrap();
    assert_eq!(store.get_content_writer(file).unwrap(), Some(2003));
    assert_eq!(store.get_content_writer(999).unwrap(), None);
}


#[test]
fn listing_a_directory_loads_children_in_bulk() {
    let store = store();
    let dir = add(&store, create_test_dir(2), ROOT_INODE, "d");
    for i in 0..50u64 {
        add(&store, create_test_inode(100 + i), dir, &format!("f{i:02}"));
    }
    let children = store.get_children_metadata(dir).unwrap();
    assert_eq!(children.len(), 50);
    assert_eq!(children[0].name, "f00");
    assert_eq!(children[49].name, "f49");
}
