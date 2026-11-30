# rag-core の使われない `probe_status` を消した (2026-11-30)

Issue #14。裏取りは `github-issues-12-18-triage-2026-11-30.md` (research)、段は `github-issues-12-18-2026-11-30.md` (plan) の A1。

## 変えたこと

- `apps/backend-rs/core/src/http.rs` から `ProbeOutcome`・`StatusProbe`・`probe_status` を消した。呼び手は
  AI を AI-Router へ分けたとき (C5、11-01) に無くなっていた。つながらなかった理由を `error.to_string()`
  (要求の URL を含む) で作る形のまま残っていたので、後でこのまま使い始めると、URL の利用者名・パスワード・
  問い合わせが状態の文に出るところだった。
- `AI_STATUS_MAX_BYTES` と `read_status_json` は、ほかが使うので残した。

AI-Router の側の写し (`ai-router-core`) は、向こうで `without_url()` に直してある (`issue-audit-fixes-2026-11-24.md`)。

## 確かめたこと

- `cargo clippy -p rag-core --all-targets -- -D warnings`: 0 件。
