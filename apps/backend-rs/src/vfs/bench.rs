//! What the mount's requests cost inside the process, the kernel left out.
//! Not a test of anything: run it before and after a change of the paths a
//! request takes.
//!
//! `cargo test --release -p fs --lib vfs::bench -- --ignored --nocapture`

use super::def::{tests::create_test_vfs, Caller};
use crate::common::inode::{Acl, Permission};
use crate::common::metadata::InodeUpdate;
use std::collections::HashMap;
use std::ffi::OsString;
use std::time::Instant;

const FILES: usize = 1000;
const OWNER: u32 = 10_001;
/// Reads what `OWNER` has through the ACL.
const READER: u32 = 10_002;

/// How often each place took the writer so far, and for how long.
fn holds() -> HashMap<String, (u64, u64)> {
    crate::stores::db::writer_holds_by_site().into_iter().map(|(at, count, us)| (at, (count, us))).collect()
}

/// Prints what one of `count` rounds of `work` took, and the places that took
/// the writer meanwhile: how often in a round, and how long each time.
fn timed(what: &str, count: usize, mut work: impl FnMut()) {
    let before = holds();
    let started = Instant::now();
    work();
    println!("{what:<34} {:>9.1} us", started.elapsed().as_secs_f64() * 1e6 / count as f64);
    for (at, (times, us)) in holds() {
        let (times_before, us_before) = before.get(&at).copied().unwrap_or_default();
        let times = times - times_before;
        if times > 0 {
            println!("    {:>5.2} x {:>7.1} us  {at}", times as f64 / count as f64, (us - us_before) as f64 / times as f64);
        }
    }
}

#[test]
#[ignore = "a measurement"]
fn what_a_request_costs() {
    let (vfs, _root) = create_test_vfs();
    // The mount's users are no admins: the root folder is one of theirs.
    let owner = Caller::new(OWNER, OWNER);
    let root = Caller::new(0, 0);
    let ctx = crate::vfs::VirtualFS::ctx(&owner);
    let folder = vfs.files.mkdir(&crate::vfs::VirtualFS::ctx(&root), 1, "d", Some(0o755)).unwrap().id;
    let shared = HashMap::from([(READER.to_string(), vec![Permission::Read])]);
    let given = InodeUpdate {
        owner_uid: Some(OWNER),
        owner_gid: Some(OWNER),
        acl: Some(Acl { entries: shared, inherit: true, ..Acl::default() }),
        ..Default::default()
    };
    assert!(vfs.metadata.update_inode(folder, &given).unwrap());
    let names: Vec<OsString> = (0..FILES).map(|i| OsString::from(format!("f{i:04}.bin"))).collect();
    let body = [7u8; 4096];

    timed("create, write 4 KiB, close", FILES, || {
        for name in &names {
            let node = crate::fsops::names::Node::File;
            let inode = vfs.files.make_node(&ctx, folder, name.to_str().unwrap(), node, Some(0o644)).unwrap();
            let fh = vfs.open_inner(&owner, inode.id, libc::O_WRONLY).unwrap();
            vfs.write_inner(&owner, inode.id, fh, 0, &body).unwrap();
            vfs.flush_open_file(inode.id, fh).unwrap();
            vfs.release_inner(&owner, fh);
        }
    });

    let inos: Vec<u64> = names.iter().map(|name| vfs.lookup_inner(&owner, folder, name).unwrap().0.id).collect();
    timed("lookup", FILES * 5, || {
        for _ in 0..5 {
            for name in &names {
                vfs.lookup_inner(&owner, folder, name).unwrap();
            }
        }
    });
    let reader = Caller::new(READER, READER);
    timed("lookup by an ACL's reader", FILES, || {
        for name in &names {
            vfs.lookup_inner(&reader, folder, name).unwrap();
        }
    });
    timed("lookup of the folder", FILES, || {
        for _ in 0..FILES {
            vfs.lookup_inner(&owner, 1, std::ffi::OsStr::new("d")).unwrap();
        }
    });
    timed("lookup of a missing name", FILES, || {
        for i in 0..FILES {
            vfs.lookup_inner(&owner, folder, &OsString::from(format!("no{i}"))).unwrap_err();
        }
    });
    timed("open, read 4 KiB, close", FILES, || {
        for ino in &inos {
            let fh = vfs.open_inner(&owner, *ino, libc::O_RDONLY).unwrap();
            vfs.read_handle(OWNER, OWNER, fh, *ino, 0, 4096).unwrap();
            vfs.release_inner(&owner, fh);
        }
    });
    timed("a lookup after each write", FILES, || {
        for name in &names {
            vfs.metadata.mark_writing(1).unwrap();
            vfs.lookup_inner(&owner, folder, name).unwrap();
        }
    });
    timed("list the folder", 1, || {
        assert_eq!(vfs.metadata.get_children_metadata(folder).unwrap().len(), FILES);
    });
    timed("rename", FILES, || {
        for name in &names {
            let mut new = name.clone();
            new.push("x");
            vfs.rename_inner(&owner, folder, name, folder, &new, 0).unwrap();
        }
    });
    timed("unlink", FILES, || {
        for name in &names {
            let mut new = name.clone();
            new.push("x");
            vfs.unlink_inner(&owner, folder, &new).unwrap();
        }
    });
}
