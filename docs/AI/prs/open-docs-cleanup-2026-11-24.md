# open の調査と方針の片付け: コードの分 (2026-11-24)

方針: `open-docs-cleanup-2026-11-24.md` (plan)。調べたこと: `open-docs-review-2026-11-24.md` (research)。

## 変えたこと

- **`ai_chat_http_allow_hosts` の検査**: 規則 (`host_is_allowed`・`allow_hosts_problem`) を `rag-core` の
  `allow_hosts.rs` に移し、Harness の `http_request.rs` は再輸出する。設定は `check(allow_hosts_check)` で、
  使えない最初の項目を `Invalid::HostPattern { entry }` として返す (画面の文は `settings.invalid.host_pattern`)。
  `*.com` を「すべての .com」として読む前に断る。
- **設定の誤りの種類の掃除**: 作られない `GroupOfItsOwn`・`IdTaken`・`NotAnLlmRow` を消し、生成した型
  (`settings.generated.ts`) を作り直した。辞書から、もう無い種類 (`secret_in_url`・`not_a_chat_token`) と
  この 3 つの文を消した。
- **空き容量の下限**: 顔のクロップ (`photo_index_worker.rs`) とストーリーボード (`services/storyboards.rs`) は、
  書く前に `derivative_room` を取り、足りなければ次の巡回に回す (サムネイルと同じ)。
- **依存**: 画面 (ag-psd 31・DOMPurify 3.5・KaTeX 0.19.1 に一本化・i18next 26・follow-redirects・ip-address) と
  Rust (rusqlite 0.43・zip 9・jsonwebtoken 12・openidconnect 4.1・ほか版の範囲の中)。API の変わった所:
  zip の `file_names()`・`name()` (読めない名前は飛ばし、一覧は `name_raw()` を渡す)、`EncodingKey/DecodingKey::from_secret`
  (WOPI)、`Connection::set_limit` (利用者の DB を開くとき、上限が掛からなければ開かない)。
  `pnpm audit --prod` と `cargo audit` はどちらも終了コード 0 (除外は足していない)。
- **clippy**: ワークスペースで 0 件。もとからの分 (使わない import・公開範囲・試験だけが使う関数を `#[cfg(test)]`・
  使わない関数 `may_use_router`・`dump_all_but_settings`・`setup_script.rs` の試験用の 3 つ・書き方) を直した。
- **iframe の決まり**: `BrowserPanel.tsx` の枠に `no-sandbox:` の理由を書き、例外の一覧に足した。
- **`scripts/dead-pub-scan.sh`**: 写しに `vendor/` を繋いで、組めるようにした (11-24 の指摘は 31 件。0 にはしない)。

## 試験

- `cargo test --workspace --lib`: fs 1,571 件・Harness 274 件・rag-core 329 件ほか全部通った。
  rag-core に `a_list_that_would_be_every_site_is_named`、設定の `validate_names_each_wrong_value` に
  `ai_chat_http_allow_hosts` の行を足した。
- `cargo clippy --workspace --all-targets -- -D warnings`: 0 件。
- 画面: tsc 0 件。vitest は全体で 3,911 件通り、残る失敗は今回直した `iframeSandbox` だけだった。負荷の下で時間切れに
  なった `threeHost`・`textEditorAssetBase`・`scoreViewFailure` は単独で通る。
- KaTeX: e2e の `vwb-latex` で LaTeX のビューアを撮って崩れないことを見た。rehype-katex と mermaid が解決する
  `katex` が 0.19.1 であること (`node_modules/.pnpm/<pkg>/node_modules/katex`) を確かめた。
