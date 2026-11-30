# ハーネスの `mcp.rs` を責務ごとのディレクトリに分ける (2026-11-30)

Issue #13 の S3。段と決めは `backend-large-file-split-2026-11-24.md` (plan)。振る舞いは変えていない。
分けるだけの段で、直しは混ぜていない。項目の名前も変えていない。

## 変えたこと

4,343 行の `chat/harness/src/mcp.rs` を `chat/harness/src/mcp/` にした (plan の 4,446 行は数えた日の数で、いまは 4,343 行)。
型 (構造体と列挙) は `mod.rs` に残し、小さい `impl` (`McpFailureCode::ALL`・`McpFailure` の `new`・`Display`・`From`、
`AiChatMcpClientHandler::new`・`McpHost` の `Default`・`InFlight` の `Drop`・`FileTo::of_turn`) も型の隣に置いたままにした。
処理の `impl` と関数は片に移した。各片は `use super::*;`。

| ファイル | 行 | 中身 |
| --- | --- | --- |
| `mod.rs` | 318 | import・型 (`McpToolMapping`・`McpFailureCode`・`McpFailure`・`McpServerSpec`・`AiChatMcpClientHandler`・`StdioRun`・`McpHostState`・`McpHost`・`McpConnection`・`ConnectionUse`・`InFlight`・`McpSlot`・`McpPool`・`McpReply`・`DiscoveredServer`・`McpMedia`・`McpSink`・`FileTo`・`FiledMedia`) と上の小さい `impl`・片の宣言と名前の再輸出 |
| `launch.rs` | 641 | 起動と stdio: `STDIO_*` の定数・`is_root`・`stdio_launch_taking_out`・`stdio_launch`・環境の名前の確かめ (`valid_env_name`・`reserved_env_name`)・`launch_environment`・`impl StdioRun`。末尾に試験 `launch_tests` (約 370 行) |
| `client.rs` | 147 | SDK のクライアント: `ClientHandler` の `impl` (根の一覧)・`mcp_client_details`・`create_mcp_client`・送りと要求の options・`optional_headers` |
| `connection.rs` | 469 | つなぎの表: `classify_sdk_error`・出口の中継 (`mcp_egress`・`egress_problem`・`library_problem_here`)・`MCP_PING_AFTER`・`impl McpConnection`・`impl McpPool`・`connect`・`connect_with`・`watch_idle`・`is_connection_error`・`not_delivered`・`request`・`list_server` |
| `config.rs` | 334 | パスと設定の手伝い: `impl McpServerSpec` (定義の読み)・`root_from_value`・`path_to_file_uri`・`expand_user_path`・`lexical_normalize_path`・値の読み (`value_string_list` ほか)・`extract_servers`・`redacted_config`・`is_secret_mcp_key`・`safe_name_with_fallback`・`merge_json_values` |
| `reply.rs` | 230 | 結果の文字: `mcp_structured_content`・`mcp_tool_content`・`mcp_clean_text`・`mcp_field_any`・`mcp_visible_images`・`result_of_reply`・`generated_of` |
| `media.rs` | 162 | 結果の絵と音: `MCP_MEDIA_*`・`strip_media_data`・`sniff_audio`・`file_media`・`keep` |
| `cards.rs` | 133 | 承認のカード: `mcp_pending_operation`・`mcp_approval_key`・`impl McpToolMapping`・`card_matches_mapping`・`MCP_CARD_ARGUMENT_CHARS`・`mcp_arguments_for_card` |
| `host.rs` | 482 | 見つける側: `mcp_host_status`・`status_value`・`impl McpHost` のうち `new` から `close_all` まで (設定・状態・一覧・掃き出し・`with_client`)・名前の表 (`plain_name_owners`・`register_discovered_tool`)・`resource_tools`・`prompt_tools` |
| `calls.rs` | 217 | 呼び出し: `impl McpHost` のうち `call_tool` から `execute_mcp_call` まで |
| `server_free_tests.rs` | 1,276 | 元の `mod server_free_tests { … }` の中身 (字下げを 4 つ減らした)。宣言と `///` は `mod.rs` の末尾 |

plan の 4 つ (起動と stdio・パスと設定の手伝い・結果の文字・つなぎの表) に、コードにある群として、SDK のクライアント・
結果の絵と音・承認のカード・ホストの見つける側と呼び出しを足した。`impl McpHost` (約 520 行) は `close_all` と
`call_tool` の間で 2 つの `impl` に分けた (`host.rs` と `calls.rs`。分けたために `impl McpHost {` と `}` が 1 組増えた)。

形の決め:

- **名前の再輸出は名指しで、私的なグロブ import は置かない。** plan の決め (片を私的なグロブで引き上げる) から外れた。
  `mcp.rs` の項目はほぼ全部 `pub` で、クレートの根が `pub use mcp::*;` で出し、fs が `ai_harness::…` で呼ぶ。
  道と可視性をそのまま残すため、片の `pub` の項目を全部 `pub use launch::{…};` のように名指しで出した。
  すると私的なグロブは引き上げるものが無く、clippy (`-D warnings`) が使われていない import として落とす。
  `#[allow]` で残すことはしなかった。
- 片に移した私的な項目で、ほかの片や試験から見えなければならないのは `STDIO_ROOT_PATH` 1 つ
  (`server_free_tests` の `stdio_env_tests` が読む)。`pub(super)` にして、`mod.rs` の末尾で
  `#[cfg(test)] use launch::STDIO_ROOT_PATH;` と名指しで引き上げた。見える範囲は元の `mcp` とその子と同じ。
  `is_root`・`STDIO_RLIMITS`・`STDIO_DEFAULT_PATH`・`mcp_egress`・`egress_problem`・`library_problem_here` は、
  使う関数と同じ片にあるので私的なまま。
- `launch_tests` はファイルにせず、`launch.rs` の末尾に `#[cfg(test)] mod launch_tests { … }` のまま置いた。
  試験の道は `mcp::launch_tests::*` から `mcp::launch::launch_tests::*` に変わった (11 件)。ファイルにしなかったのは、
  ハーネスの番人の多く (`code_lines`) が、ファイルの文字を最初の `#[cfg(test)]` で切って前だけを読むため。
  `launch_tests` の中には `#[cfg(test)]` が 1 つも無く、ファイルにすると全体が読まれて、試験の
  `std::process::Command::new(` やアプリの名前の文字 (`a_program_is_started_through_the_converter`・
  `the_harness_says_nothing_of_the_app`) に当たる。`launch.rs` に置けば、`super::is_root()` も私的な定数も広げずに済む。
- `server_free_tests` は中身の頭が `use` 2 行で、その次が `#[cfg(test)] mod status_tests`。ファイルにしても番人が読むのは
  `use` の 2 行だけなので、`server_free_tests.rs` にした。道 `mcp::server_free_tests::*` は変わらない。字下げを 4 つ減らした中に
  複数行の文字列は 2 つあるが、どれも行末の `\` で続く行 (次の行の頭の空白は文字列に入らない) なので、文字列は変わらない。
- `#[cfg(test)]` は `mod.rs` の末尾 2 か所 (`use launch::STDIO_ROOT_PATH;` と `mod server_free_tests;` の真上) だけ。
  `code_lines` は `mod.rs` をそこで切るので、型の部分は前と同じく読まれる。`source_tokens::test_only_files` は
  `#[cfg(test)]` の真上の `mod server_free_tests;` で試験のファイルを外す。

## 名前を名指す番人と道

- `chat/harness/src/guards.rs`:
  - `a_static_that_changes_is_the_process_s_and_listed` の `PROCESS_WIDE`: `("mcp.rs", "EGRESS")` を
    `("connection.rs", "EGRESS")` にした。`static EGRESS` は `mcp_egress` の中にあり、`connection.rs` に入った。
  - `a_program_is_started_through_the_converter` の `ELSEWHERE`: `["mcp.rs"]` を `["launch.rs"]` にした (`setpriv` の起動の片)。
    この番人は `Command::new(` を探すが、元の `mcp.rs` の試験より前にも、分けた 11 ファイルの最初の `#[cfg(test)]` より前にも
    `Command::new(` は無い (どちらも数えて 0)。例外は前から実際には何も外しておらず、いまも同じ。
  - `connect_asks_the_real_check_of_the_environment`: 読むファイルを `src/mcp.rs` から `src/mcp/connection.rs` にした。
    探す 3 つ (`library_problem_here` の本番の定義・`connect` の呼び出し・`connect_with` の `egress_problem`) は全部
    `connection.rs` にあり、`library_problem_here` は私的なまま (探す文字に `fn library_problem_here` が入っている)。
  - `the_harness_reads_no_environment_variable_itself` の見本の `harness_environment_findings("mcp.rs", …)` は直していない。
    見本に付ける名前で、`deployment.rs` でなければ何でもよく、ファイルを読まない。
- 散文の道: `chat/base/src/confine.rs` の `//!` (起動の場所) を `mcp/launch.rs` に、`docs/chat-harness.md` の
  `connect_with` と `classify_sdk_error` の場所を `chat/harness/src/mcp/connection.rs` にした。
- 直していないもの: `core/src/converter.rs` の `every_program_the_crate_starts_is_accounted_for` にある
  `src/ai_chat/mcp.rs` は前からの古い行で、その番人の `rust_sources` は `src`・`core/src`・`contract/src` だけを読み、
  `chat/` を読まない。`docs/AI/` の済んだ記録と `imported/` の `mcp.rs` は当時の記録なので触っていない。
- `include_str!` で道を書いたもの、`mcp.rs` の名前を読むほかの走査 (fs・core・ほかの chat のクレート) は無かった。
  chat のクレート全部を読む番人 (`chat_sources`) は中身の字句を読むだけで、ファイルの名前を見ない。

## 確かめたこと

- `fn|struct|enum|const|static|type|trait|impl|mod` の名前: 元の 225 種は全部残り、増えたのは片の `mod` 9 個だけ (234 種)。
  数え上げでは 241 から 251 で、差は `mod` 9 個と、2 つに分けた `impl McpHost` の 1 個。
- 行の多重集合 (左右の空白を除き、空行を除いて並べたもの) の差は、片と試験の `mod` の宣言、`use super::*;` (片 9 つ)、
  名前の再輸出 8 行とその注釈、`STDIO_ROOT_PATH` の `pub(super)` と `#[cfg(test)] use`、片の頭の `//!`、
  `impl McpHost {` (と `mod server_free_tests {` の閉じの `}` と入れ替わった `}`) だけ。
- `cargo clippy --workspace --all-targets -- -D warnings`: 0 件。
- `cargo test -p ai-harness --lib`: 分ける前 290 件・分けた後 290 件が通り、落ちたもの・ignore は前後とも 0。
  試験の名前の並びは、`mcp::launch_tests::*` (11 件) が `mcp::launch::launch_tests::*` になったほかは同じ。
  道を直した番人 3 つ (`a_static_that_changes_is_the_process_s_and_listed`・`a_program_is_started_through_the_converter`・
  `connect_asks_the_real_check_of_the_environment`) と `the_harness_reads_no_environment_variable_itself` も通る。
- `cargo test -p fs --lib`: 1,644 件 (1 件は前からの ignore)。分ける前の数は S1・S2 の記録の 1,643 件が通り 1 件 ignore
  (S2 のコミットの上で分けたので、流し直していない)。分けた後は 2 回流し、どちらも 1,642 件が通り 1 件が落ちた。
  落ちたのは 1 回目が `ai_chat::turns::media::tests::a_program_is_held_to_its_room_and_its_time` (殺した後の大きさが
  16 バイト増えた)、2 回目が `workers::rag_index_worker::ingestion::window_wait_tests::a_file_fails_when_the_router_gave_no_window_past_the_limit`
  で、どちらも時間に頼る試験。ホストの load average は 17 (ほかのセッションの重い作業) だった。
  どちらも単独で流すと通り、もう一方の全体の回では通っている。`mcp` の片が触る道ではない。

## 後から直したこと (同じ日)

- 画面の試験 `src/chat/__tests__/cardPreview.test.ts` (`secret key words > are the server's`) が、`is_secret_mcp_key` を読むために
  `harness/src/mcp.rs` を名指ししていて落ちた。分けたときの洗い出しが Rust の木の中だけで、画面の試験がバックエンドのソースを読む
  道 (`backendSource`・`chatSource`) を見ていなかった。`harness/src/mcp/config.rs` に向け直した (`chatSource.ts` のコメントも)。
  ほかに画面から読まれている Rust のファイルは `core/src/media_types.rs`・`src/api/files.rs` (S6 で分ける)・`src/api/upload.rs`・
  `harness/src/simulation.rs`。
