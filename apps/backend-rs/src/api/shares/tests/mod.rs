//! The tests of the share routes, one file per group (they were the
//! `#[cfg(test)]` modules of `shares.rs`).

use super::*;

mod public_share_access_tests;
mod share_token_disclosure_tests;
mod public_disclosure_tests;
mod album_share_write_tests;
mod album_share_listing_tests;
mod share_reuse_tests;
mod share_search_scope_tests;
mod nameless_share_root_tests;
mod share_photo_path_oracle_tests;
mod empty_password_tests;
mod content_security_policy_tests;
mod share_page_html_tests;
mod share_upload_body_tests;
mod public_stream_tests;
/// SE-2: a delete or a rename through a writable share acts on the name the
/// path went through, not on the first name the store keeps for a file that
/// has more than one.
mod share_hardlink_name_tests;
/// SE-6: the path a public share shows for a file (the AI report's path, a
/// selection ZIP's entry names) is one of the file's names below the share
/// root, never the first name the store sorts to when that is outside it.
mod share_shown_path_tests;
/// AR-24: what a share's visitor does is recorded as coming through the
/// share — the creator's row, marked "(Share)" and naming the link — not as
/// the creator's own operation with the group 1000.
mod share_visitor_audit_tests;
/// security-review-fixes-2026-10-12.md SE-35: the body of an upload takes as long as
/// its sender likes, so what the share allowed when the request came in is
/// asked again once the body is in. A share deleted, a folder that is not the
/// one the request named, takes nothing - and an overwrite leaves the old
/// file.
mod public_upload_revalidation_tests;
mod share_write_answer_tests;
/// security-review-fixes-2026-10-12.md SE-68: the heavy-read gate counts a share
/// by the token the share is stored under, not by the way the request spelled
/// it in the path.
mod share_gate_key_tests;
/// security-review-fixes-2026-10-12.md SE-69: the share's similarity-group list
/// scans the share's photos like its sibling listings, so it goes through the
/// heavy-read gate and a worker thread as they do (SD-29).
mod share_similarity_groups_gate_tests;
mod password_share_cache_tests;
