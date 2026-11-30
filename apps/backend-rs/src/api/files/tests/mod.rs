//! The tests of the file routes, one file per group (they were the
//! `#[cfg(test)]` modules of `files.rs`).

use super::*;

mod children_paging_tests;
/// SE-4: a folder's size is the caller's, not the whole subtree's.
mod folder_size_viewer_tests;
mod relative_reference_tests;
mod content_guard_tests;
mod rename_move_authz_tests;
mod recursive_acl_owner_tests;
mod delete_name_tests;
mod batch_copy_tests;
mod served_type_tests;
mod rotation_tests;
mod unseen_inode_tests;
mod relative_author_tests;
mod put_body_tests;
mod archive_extract_tests;
mod link_status_tests;
/// SE-54: the folder trees a move leaves are as deep as the paths that were
/// allowed, and what walks them must not take a call per level.
mod deep_tree_tests;
mod rom_detection_tests;
