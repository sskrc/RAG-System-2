# `api/webdav.rs` を責務ごとのディレクトリに分ける (2026-11-30)

Issue #13 の S7 の 2 つめ。段と決めは `backend-large-file-split-2026-11-24.md` (plan)。1 つめは
`backend-split-storage-tree-2026-11-30.md`。振る舞いは変えていない。分けるだけの段で、直しは混ぜていない。項目の名前も変えていない。

## 変えたこと

2,673 行の `src/api/webdav.rs` を `src/api/webdav/mod.rs` と片にした。手は行の範囲で片に切り出すだけで、関数の中は
触っていない。型 (`DavDepth`・`PropfindMode`・`ProppatchInstruction`・`PropertyValue`・`DavError`) と型の隣の小さい `impl`
(`DavDepth::child_depth`、`DavError` の `new`・`internal`・`response`) は `mod.rs` に残し、処理の関数は片に移した。
各片は `use super::*;`。

| ファイル | 行 | 中身 |
| --- | --- | --- |
| `mod.rs` | 123 | import・片の宣言と名前の引き上げ・`DAV_ALLOW`・型と上の小さい `impl`・`xml_escape` の import (元の位置の注釈ごと)・`XML_BODY_LIMIT`・試験の宣言 2 つ |
| `xml.rs` | 189 | 答えの XML: `dav_status_line`・`has_reserved_pi`・`xml_namespace_prefix`・`qname_from_node`・`qname_to_xml_name`・`serialize_xml_text`・`serialize_xml_node`・`serialize_xml_fragment` |
| `request.rs` | 277 | 要求の読み: `request_charset`・`decode_utf16_body`・`body_to_xml_string`・`parse_depth_header`・`prefer_contains`・`parse_body_xml`・`parse_propfind_request`・`parse_proppatch_request` |
| `dispatch.rs` | 76 | ルーターが呼ぶ入口とメソッドの振り分け: `handle`・`options_response`・`method_not_allowed_response`・`empty_response`・`refused` |
| `resolve.rs` | 143 | 要求のパス: `dav_segments_from_uri`・`normalize_dav_path`・`percent_decode`・`resolve_existing`・`resolve_with_parent`・`resolve_parent` |
| `propfind.rs` | 423 | PROPFIND と、その XML の組み立て: `handle_propfind`・`propfind_finite_depth_response`・`collect_propfind_entries`・`append_propfind_response`・`append_propstat`・`append_property_element`・`available_properties_for_inode`・`live_properties_for_inode`・`dead_properties_for_inode`・`is_well_formed_fragment`・`href_for_segments`・`http_date`・`iso_date`・`etag` |
| `proppatch.rs` | 140 | PROPPATCH: `handle_proppatch`・`DEAD_PROP_MAX_VALUE_BYTES` (元から `#[cfg(test)]`)・`apply_proppatch_instruction` |
| `content.rs` | 110 | GET・HEAD・PUT: `handle_get`・`handle_put`・`common_file_builder`・`source_file` |
| `mkcol_delete.rs` | 85 | MKCOL・DELETE: `handle_mkcol`・`handle_delete` |
| `copy_move.rs` | 154 | COPY・MOVE: `handle_copy_move`・`refused_move_across`・`destination_segments`・`overwrite_enabled` |
| `tests.rs` | 920 | 元の `mod tests { … }` の中身 (字下げを 4 つ減らした。下の文字列を除く) |
| `deep_tree_tests.rs` | 77 | 元の `mod deep_tree_tests { … }` の中身 (字下げを 4 つ減らした) |

plan の 2 つ (PROPFIND の XML の組み立て・HTTP のメソッドごとの処理) は、`xml.rs`・`propfind.rs` と、メソッドの群ごとの
`propfind.rs`・`proppatch.rs`・`content.rs`・`mkcol_delete.rs`・`copy_move.rs` にあたる。コードにある群として、要求の読み
(`request.rs`)・入口 (`dispatch.rs`)・パスの解決 (`resolve.rs`) を足した。日付と ETag (`http_date`・`iso_date`・`etag`) は
生きたプロパティ (`getlastmodified`・`creationdate`・`getetag`) を作るので `propfind.rs` に置き、GET の見出しはそれを呼ぶ。

形の決め:

- **私的な項目を片の間や試験で使うものは `pub(super)` にした。** 見える範囲は元の `api::webdav` とその子で、広げてはいない。
  ほかの片が呼ぶもの: `handle_get`・`handle_put`・`handle_copy_move`・`handle_mkcol`・`handle_delete`・`handle_propfind`・
  `handle_proppatch` (入口が振り分ける)・`empty_response`・`refused`・`append_property_element`・`href_for_segments`・
  `http_date`・`etag`・`parse_depth_header`・`prefer_contains`・`parse_propfind_request`・`parse_proppatch_request`・
  `dav_segments_from_uri`・`normalize_dav_path`・`resolve_existing`・`resolve_with_parent`・`resolve_parent`・`dav_status_line`・
  `has_reserved_pi`・`qname_from_node`・`qname_to_xml_name`・`serialize_xml_fragment`。試験だけが外から使うもの:
  `common_file_builder`・`append_propfind_response`・`available_properties_for_inode`・`dead_properties_for_inode`・
  `is_well_formed_fragment`・`apply_proppatch_instruction`・`DEAD_PROP_MAX_VALUE_BYTES`。使い手が同じ片にしかないもの
  (`source_file`・`iso_date`・`live_properties_for_inode`・`append_propstat`・`collect_propfind_entries`・`percent_decode`・
  `body_to_xml_string` ほか) は私的なまま。型は `mod.rs` にあるので、`pub(super)` の関数が型 (`DavError`・`PropfindMode` ほか)
  を受け渡しても見える範囲は同じで、`private_interfaces` にならない。
- **`mod.rs` の引き上げ。** ほかの場所が `webdav::…` で呼ぶ項目は、元の道と可視性のまま名指しで出した:
  `pub use dispatch::handle;` (`api/mod.rs` の道)・`pub(crate) use dispatch::options_response;` (`api/middleware.rs`)。
  `dispatch` のほかの 2 つは `use dispatch::{empty_response, refused};`。残りの 8 片は私的なグロブで引き上げた (どの片にも、
  ほかの片が本番のコードで使う `pub(super)` の項目がある)。`XML_BODY_LIMIT` は `pub(crate)` のまま `mod.rs` に残したので、
  `api/mod.rs` の注釈の `webdav::XML_BODY_LIMIT` もそのまま正しい。
- **道を書き換えた。** 1 段深くなると `super::` が `api::webdav` を指すので、本番の `super::ApiState` (13 か所) と
  `refused` の `super::error::AppError` を `crate::api::…` にした (同じ項目)。`mod.rs` の `use super::util::AuthUid;` は
  `mod.rs` が `api::webdav` のままなので変えていない。試験の `super::super::ApiState` (2 か所) も、試験のモジュールが
  `api::webdav::tests` のままなので変えていない。
- **試験の道は変わらない。** 2 つの試験のモジュールを、名前を変えずに 1 つ 1 ファイルにした (`tests.rs`・`deep_tree_tests.rs`)。
  `mod.rs` の末尾で、どちらも `#[cfg(test)]` を `mod …;` の真上の行に置いた (`source_scan` の `only_for_tests` がこの形で
  試験のファイルを外す)。`deep_tree_tests` の `///` (SE-54) は、元のとおり `#[cfg(test)]` の上に残した。試験の名前は
  `api::webdav::tests::*` と `api::webdav::deep_tree_tests::*` のまま。
- **複数行の生の文字列は字下げを減らしていない。** `tests.rs` の `propfind_parses_include_and_propname` の `r#"…"#`
  (元の 2423〜2431 行) と `a_property_sharing_its_namespace_with_an_attribute_stays_well_formed` の `r#"<?xml …"#`
  (元の 2530〜2533 行) は中身が要求の本文なので、文字列の中の行 (閉じの `"#` の行の空白を含む) は元の字下げのままにした。
  文字列の始まりの行 (`r#"` の前の空白はコード) だけ 4 つ減らした。文字列の中の行は、Rust の字句で確かめた
  (行の頭が文字列の中にある行を数える小さい走査。ほかには無い)。

### 行の並び

各片から頭の `//!` と `use super::*;` を除き、`pub(super) ` を外し、上の道の書き換えを戻したものは、元の行の範囲を順に
つないだものと 1 字も違わない (9 片とも)。範囲は `mod.rs` が 1〜84・106〜109・551〜554・2592〜2594 行、`xml.rs` が 86〜105・
111〜274 行、`request.rs` が 276〜547 行、`dispatch.rs` が 556〜622・1370〜1373 行、`resolve.rs` が 624〜761 行、`propfind.rs` が
763〜840・947〜1253・1626〜1640・1643〜1660 行、`proppatch.rs` が 842〜945・1255〜1285 行、`content.rs` が 1287〜1368・
1607〜1624・1662〜1666 行、`mkcol_delete.rs` が 1375〜1455 行、`copy_move.rs` が 1457〜1606 行、`tests.rs` が 1670〜2589 行、
`deep_tree_tests.rs` が 2596〜2672 行 (どちらも字下げを戻すと同じ)。範囲の間に落ちた行は、空行と、2 つの試験のモジュールの
開きと閉じの行だけ。PROPPATCH の書き込み権の確かめ (PA-9、`handle_proppatch`)・本文を読む前の大きさの上限 (PA-46、
`handle` と `XML_BODY_LIMIT`)・XML の深さの確かめ (SR-19、`parse_body_xml`)・Depth の infinity の断り (`handle_propfind`)・
COPY / MOVE の上書きの退避と戻し (SE-19、`handle_copy_move` が `fsops` の `set_aside`・`restore` を呼ぶ) は、どれも 1 つの関数の
中で元の順のまま。パスの長さ (SE-54) と下限 (SE-59) は `fsops` と木の側で測っていて、このファイルは断りを答えに変えるだけ。

## 名前を名指す番人と道

- `src/api/error.rs` の `api_errors_are_app_errors` (AR-8): WebDAV は自分のプロトコルの答え (状態と文) を返すので外していた
  `rel == "src/api/webdav.rs"` を、`rel.starts_with("src/api/webdav/")` にした。外すのは同じ `api::webdav` のモジュール全部で、
  `src/api/webdav_login.rs` は前と同じく外れない (末尾の `/` で分かれる)。

確かめたもの (触っていない):

- 画面がバックエンドのソースを読む道 (`backendSource(`・`chatSource(`) に `webdav` は無い。e2e にも無い。
- ファイルの文字を最初の `#[cfg(test)]` で切る走査 (`ai_chat_store.rs`・`webdav_login.rs`・`rag_index_worker/child.rs`・
  `core/src/http.rs`・`chat/harness/src/guards.rs`) は `webdav.rs` を読まない (`webdav_login.rs` は別のファイル)。
- `src/common/disk_floor.rs` の書き手の表・`src/lib.rs` の `mutable_statics`・`common::deployment::tests::each_variable_is_read_in_one_file`・
  `core/src/logging.rs` の `eprintln!` の数の表・`chat/harness/src/guards.rs` は、このファイルを名指さない。このファイルに
  `static` も環境変数の読みも `println!`・`eprintln!` も無い。ディレクトリを丸ごと読む番人 (`serve.rs` の
  `ranges_are_answered_by_serve_ranged` ほか) は中身で判じる。
- `docs/*.md` (`docs/AI/` の外) に `webdav.rs` を名指す道は無い。`docs/AI/` の済んだ記録の `webdav.rs` は当時の記録なので
  触っていない。

## 確かめたこと

- `fn|struct|enum|const|static|type|trait|impl|mod` の名前: 元の 106 種は全部残り、増えたのは片の `mod` 9 個だけ (115 種)。
- 行の多重集合 (左右の空白を除き、空行を除いたもの) の差は、`mod` と `use` の行、名前の引き上げ、`pub(super)`、片の頭の `//!`、
  上の道の書き換え、試験のモジュールの開きと閉じの行だけ。
- `cargo clippy --workspace --all-targets -- -D warnings`: 0 件。
- `cargo test -p fs --lib`: 1,643 件が通り、落ちたものは無い (1 件は前からの ignore)。S1〜S7 の記録と同じ数。
  `api::webdav::tests::` の 24 件と `api::webdav::deep_tree_tests::` の 4 件 (元の属性の数と同じ) は名前も分ける前と同じで、全部通る。
  道を直した `api::error::tests::api_errors_are_app_errors` も通る。
