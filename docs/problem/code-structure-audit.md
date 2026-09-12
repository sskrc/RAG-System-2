# コード構造の監査 — 過長ファイル / 可読性 / ディレクトリ構成

`docs/problem/frontend.md` がフロントのスタイルと依存を扱ったのに対し、こちらは
**リポジトリ全体を機械的に測って「長さ・可読性・配置」だけを見た**結果。
1 件直すごとに ✅ を付ける（先書きしない）。

## 状況: 全 23 項目 対応済み (2026-09-12)

指摘はすべて実測で裏が取れた。ただし**そのまま実行しなかったものが 5 件**あり、
各項目に理由を書いてある (要約):

| 項目 | 指摘と違えた点 |
|---|---|
| A-1 | `Vec<IndexUnit>` に揃えるだけでは足りず `stage` も要る。逆に `media_metadata` は末尾から読まれておらず外に出す必要がなかった |
| A-2 | 「分岐ごとに `return false` が散っている」は実測と違い、持つのは text / document だけ |
| C-1 | 「ハンドラを引数で渡す」形は委譲先のシグネチャが不揃いで不可。解決部分だけ共有した。対象は 7 でなく 11 ハンドラ |
| E-1 | 対象は 7 でなく 6 ファイル。`MediaInfoSheet` は `modal-sheet` という別 shape |
| E-5 | 「残りは全部クラスへ」は 09-10 に理由付きで否決済み。当てはまる塊だけ処理した |

主要な実測値の変化:

| | 前 | 後 |
|---|---|---|
| 最大の Rust ファイル | `rag_index_worker.rs` 6,475 行 | `api/shares.rs` 3,905 行 |
| 最長の関数 | `process_ingestion` 979 行 | 167 行 |
| 最大の `.tsx` | `FullPreviewOverlay.tsx` 3,463 行 | `FileExplorer.tsx` 3,017 行 |
| `shares.rs` のテスト | 0 行 | 5 テスト (変異テストで有効性確認済み) |
| git 追跡サイズ | 約 420MB | 約 99MB |
| `cargo check` 警告 | 0 | 0 |
| バックエンドのテスト | 211 | 216 |
| フロントのテスト | 368 | 368 |

## 前提: 何が既に健全か

先に測って潰れていることを確認した項目。**ここは指摘なし**。

| 指標 | 実測 (2026-09-10) |
|---|---|
| `cargo check` の警告 | **0** |
| TODO / FIXME / HACK / XXX | 全コード中 **1 件**（`JapaneseLyrics.ts:209`） |
| `#[allow(dead_code)]` | **1 件**（`rag_index_worker.rs:730`） |
| コメントアウトされたコード塊（連続 6 行以上） | **2 箇所**（`UtaformatixModal.tsx:210` / `pe_icon.rs:407`） |
| 未使用 export（フロント） | 928 中 **13** |

Rust 76,972 行 / TS・TSX 92,255 行の規模でこの数字なので、
**「無駄なコード」という切り口では是正対象がない**。以下はすべて
「動いているが読み継ぐのが高くつく」形の指摘。

## 長いが妥当 — 触らない判断をした

短くする提案が出がちだが、**測った上で現状維持が正しい**と判断したもの。
再監査で蒸し返さないために理由ごと残す。

| 対象 | 実測 | 触らない理由 |
|---|---|---|
| `api/files.rs` | 3,046 行 | **実コード 453 行 / テスト 2,593 行**。比率としてむしろ模範 |
| `stores/task_queue_store.rs` | 1,082 行 | 同上（実コード **59 行**） |
| `vfs/fuse.rs` `setattr` 17 引数 / `setlk` 12 引数 | — | FUSE トレイトのシグネチャそのもの。業界標準どおり |
| `storage/*_backend.rs` の `import_file` 10 引数 × 5 実装 | — | `storage/backend.rs` の trait 定義が源。実装側だけ変えられない |
| `index.css` | 3,619 行 / 456 セレクタ | 区画コメントが「なぜこの指定か」まで書かれている。CSS の単一ファイル集約は妥当 |
| `async-setup.sh` | 4,334 行 / 138 関数 | 単一エントリポイント設計 + `settings_table` 集約という意図が一貫。分割すると壊れやすくなる |
| `api/mod.rs` `start_api_server` | 628 行 / **136 ルート** | axum のルータ組み立てとして慣用。ただし引数 16 個は D-1 で別途扱う |
| `Viewers/Specialized/` | 48 ファイル 16,026 行 | 形式ごとに 1 ファイルで正しく割れている。ディレクトリの粒度は E-4 で別途 |

---

## 🔴 A. `process_ingestion` — 980 行の単一関数 → 167 行に分解済み

`apps/backend-rs/src/workers/rag_index_worker.rs:4892`。本監査の最優先。

- 関数長 **980 行**、最大インデント **9 段**（32 桁以上インデントの行はファイル内に集中）
- ファイル自体が実コード **6,323 行**でリポジトリ最大（テストは 91 行のみ）
- 中身は modality の 4 分岐で、各分岐が 150〜280 行の独立した処理:

  | 分岐 | 相対行 | 内容 |
  |---|---|---|
  | `is_image` | 140-231 | stage=fetch → analyze、caption / OCR |
  | `is_text` | 231-304 | stage=chunk |
  | `is_document` | 304-368 | stage=document |
  | else (media) | 368-650 | stage=transcribe、DL・whisper・動画フレーム |

  そのあと 650-980 が **4 分岐に共通の末尾**（embed → 次元検査 → point 化 →
  `resolve_virtual_metadata` → Qdrant delete/upsert → summary）。

- [x] ✅ A-1. 修正済み。4 分岐を
      `build_image_modality` (109 行) / `build_text_modality` (86) /
      `build_document_modality` (78) / `build_media_modality` (301) に切り出した。

      引数は 10 個あり `file_uuid` / `filename` / `path` / `ext` が全部 `&str` で
      取り違えてもコンパイルが通るので、`IngestionContext` 構造体にまとめた。
      戻り値は `Option<ModalityOutcome>` で、**`None` は「その分岐が既に
      ERROR を `log_index_event` 済み」の意味**に固定した (A-2 の懸念への答え)。

      **`Vec<IndexUnit>` に揃えるだけでは足りなかった**: 分岐は `units` のほかに
      `stage` も外へ渡す必要がある (末尾の全ログ行が `stage` を出す)。
      一方 `media_metadata` は調べたところ**末尾から一切読まれておらず**、
      分岐内だけで閉じていたので `ModalityOutcome` には入れず各分岐のローカルにした。
- [x] ✅ A-2. 修正済み。末尾 329 行を `finalize_units(ctx, qdrant, units, stage)` に独立させた。

      **エラー経路の確認結果** (機械的に全 `return` を走査):

      | 関数 | 行 | 失敗 return | 直前に `log_index_event` |
      |---|---|---|---|
      | `process_ingestion` | 167 | 3 | 2 + ディスパッチの 1 |
      | `build_image_modality` | 109 | 0 | — |
      | `build_text_modality` | 86 | 2 | 2 |
      | `build_document_modality` | 78 | 2 | 2 |
      | `build_media_modality` | 301 | 0 | — |
      | `finalize_units` | 345 | 4 | 4 |

      ログを伴わない失敗 return はディスパッチの
      `let Some(..) = outcome else { return false; }` 1 箇所だけで、これは
      「分岐側が既にログ済み」という `ModalityResult` の不変条件そのもの。
      なお**「分岐ごとに `return false` が散っている」という見立ては実測と違い**、
      `return false` を持つのは text と document だけ (各 2)。
      image と media は失敗を `None` 値のローカルに畳んで処理を続ける作りだった。

      **`process_ingestion` は 979 行 → 167 行**。

      検証: 元の 979 行と新しい 6 関数を正規化して文つき合わせしたところ、
      元から消えた文は `let units = if is_image {` と `stage = "chunk";` /
      `stage = "document";` の 3 つだけ (いずれもディスパッチと関数シグネチャに
      置き換わったもの)。増えた 109 文はすべて関数シグネチャ・
      コンテキスト分解・`Some(ModalityOutcome { .. })` の足場で、
      **ロジック文の増減はゼロ**。
- [x] ✅ A-3. 再測定のうえ**分割する**と判断し、実施した。

      A-1 / A-2 のあとで測ると 6,628 行 / 138 項目。関数単位では確かに
      分離済みだったが、関心ごとに固まっている量が
      units 1,078 / whisper 1,024 / ollama 777 / ingestion 658 / backend 543 と
      はっきりしていて、B で割った `photos.rs` (5,364) や
      `photo_store.rs` (5,401) より大きい。同じ基準を当てないほうが不整合なので割った。

      | | 行 | |
      |---|---|---|
      | `ingestion.rs` | 1,136 | modality ディスパッチと共通末尾 (A-1 / A-2 の成果物) |
      | `whisper.rs` | 1,001 | whisper ランタイム・サーバーセッション・transcript 解析 |
      | `mod.rs` | 963 | `run()` のタスクループ・`coordinate_or_finalize`・バッチ配線・テスト |
      | `units.rs` | 923 | チャンク分割・テキストデコード・各 modality の unit ビルダ |
      | `ollama.rs` | 694 | モデル管理と画像キャプション |
      | `documents.rs` | 517 | PDF / Office / XML / RTF のテキスト抽出 |
      | `backend.rs` | 500 | バックエンド HTTP クライアントと index イベントログ |
      | `video.rs` | 287 | 動画フレーム抽出とフレームキャプション |
      | `config.rs` | 259 | env パース・ランタイムハンドル・リモートフラグ |
      | `qdrant.rs` | 253 | Qdrant クライアントと埋め込みランタイム |
      | `ocr.rs` | 170 | Yomitoku OCR |

      **コスト**: 1 ファイル時代は全部が同一モジュールで見えていたので、
      構造体フィールド 115 個 / 固有メソッド 38 個 / トップレベル項目 32 個を
      `pub(super)` へ広げる必要があった (= `rag_index_worker` の外へは出ない)。
      B-2 の `photo_store` が `writer()` を private のままにできたのと違い、
      こちらは構造体と `impl` が別モジュールに分かれるため避けられない。
      **これが「関数単位では分離済みだからファイル分割の価値は低い」という
      当初の見立てが正しかった部分**で、可読性の改善は A-1 / A-2 が大半を占める。

      検証: 分割前後で名前 **227 個が完全一致**。警告 0 / 216 tests 通過。

---

## 🔴 B. `api/photos.rs` — 5,101 行・47 ハンドラ → 9 モジュールに分割済み

`apps/backend-rs/src/api/photos.rs`。他の `api/*.rs` は素直に分かれているので**ここだけ異質**。
構造体 51 個、`pub async fn` 47 個。ドメインは既にきれいに区切れている:

| 区画 | 行範囲 | ハンドラ |
|---|---|---|
| assets / preview | 485-980 | `list_assets` `get_asset` `preview_asset` `high_quality_asset` ほか |
| search | 980-1267 | `search_assets` `semantic_search_assets` |
| people / person_group | 1267-1522, 1963-2097 | `list_people` `create_person_group` `merge_person` ほか |
| directories / summary / camera / place | 1522-1846 | `list_camera_options` `list_place_options` ほか |
| index settings / events | 1846-1963 | `get_index_settings` `stream_photo_events` |
| face / cluster | 2097-2372 | `list_face_clusters` `move_face` `split_faces` ほか |
| similarity | 2372-2443 | `list_similarity_groups` `patch_similarity_group` |
| albums | 2443-2740 | `list_albums` `create_album` `add_album_items` ほか |

- [x] ✅ B-1. 修正済み。`api/photos/` に 9 モジュール + `mod.rs`。
      `mod.rs` には DTO 50 個と `ensure_enabled` / `asset_response` /
      `similarity_group_response` だけが残り、あとは再エクスポート。
      ルータ (`api/mod.rs`) は**無変更**。

      | | 行 | |
      |---|---|---|
      | `preview.rs` | 1,436 | プレビュー / 高画質 / 顔サムネ生成とキャッシュ |
      | `assets.rs` | 823 | 一覧・詳細・検索・インデックス投入 |
      | `places.rs` | 648 | カメラ / 場所ファセットと Nominatim 逆ジオコーディング |
      | `people.rs` | 394 | 人物と人物グループ |
      | `albums.rs` | 368 | アルバム CRUD |
      | `faces.rs` | 351 | 顔クラスタと類似グループ |
      | `events.rs` | 263 | SSE ストリームと `PhotoEvent` の emit / match |
      | `settings.rs` | 204 | 写真インデックスのディレクトリ / 拡張子ルール |
      | `visibility.rs` | 135 | uid ごとの可視性ゲート |

      **監査の区画表は 2,740 行までしか見ていなかった**。実際には後半 2,300 行が
      プレビュー生成・逆ジオコーディング・イベント照合のヘルパー群で、
      提案の 5 分割ではそこが宙に浮く。実測に合わせて 9 分割にした。

      検証: 分割前後で `fn` / `struct` / `const` / `static` 名 **234 個が完全一致**。
- [x] ✅ B-2. 修正済み。**同じ切り口が使えた**ので一緒に動かした。
      `stores/photo_store/` に 8 モジュール + `mod.rs`。
      `impl PhotoStore` の 66 メソッドを境界ごとに分けて各モジュールへ置き、
      `mod.rs` には DTO 17 個 + `writer` / `reader` / `new` だけを残した
      (`mod.rs` 1,363 行のうち 988 行はテストなので、実コードは約 375 行)。

      | | 行 | |
      |---|---|---|
      | `people.rs` | 1,026 | 人物・人物グループ (多親グラフ含む) |
      | `faces.rs` | 774 | 顔行とクラスタ、手動補正 |
      | `assets.rs` | 752 | upsert / 参照 / 巨大な絞り込みクエリ |
      | `similarity.rs` | 702 | 埋め込みコサイン・知覚ハッシュ・pending 群の保守 |
      | `albums.rs` | 361 | アルバムと順序付きメンバーシップ |
      | `settings.rs` | 311 | ユーザーごとのインデックス規則 |
      | `places.rs` | 99 | 逆ジオコーディングのメタデータ |
      | `sql.rs` | 96 | 共通の SQL / 文字列ヘルパー |

      **`writer()` / `reader()` の可視性は広げずに済んだ**。Rust の私的項目は
      「定義モジュールとその子孫」から見えるので、`mod.rs` に private のまま置けば
      子モジュールの `impl PhotoStore` から `self.writer()` を呼べる
      ([[vfs-fsevent-sqlite-writer]] の「書き込みは `Database::writer()` 1 本」という
      不変条件を緩めていない)。子モジュール間で共有するフリー関数だけ
      `pub(super)` にした (= `photo_store` の外へは出ない)。

      検証: 分割前後で名前 **184 個が完全一致**。

---

## 🟠 C. `api/shares.rs` — 3,677 行で **テスト 0 行** → 5 テスト追加済み

`apps/backend-rs/src/api/shares.rs`。公開共有リンクは**未認証で到達できる最も広い攻撃面**
なのに、このファイルだけテストが 1 行もない。しかも同型のコピーが並んでいる。

`get_public_share_thumbnail`（3374）/ `get_public_share_rich_metadata`（3400）ほか
**7 箇所**が完全に同じ骨格:

```
load_public_share(&state, &token, Some(&headers))?
  → resolve_public_share_inode(&state, root_inode, share.created_by, uuid, path)?
  → inode.file_uuid.ok_or(BAD_REQUEST)?
  → make_fake_user_headers(&headers, share.created_by)
  → crate::api::files::<内部ハンドラ> へ委譲
```

- [x] ✅ C-1. 修正済み。ただし**畳み方は「ハンドラを渡す」形にしなかった**。
      委譲先はシグネチャがばらばら (`get_file_thumbnail` だけ引数順が違う、
      `get_table_data` は `Path((uuid, table))`、AI 系は `&uuid` を直接取る) で、
      1 つの `handler` 引数に押し込むとボックス化した future が必要になり読みにくい。
      代わりに**解決部分だけ**を `resolve_public_share_target()` に一本化し、
      `PublicShareTarget { uuid, owner_headers }` を返す形にした。
      `owner_headers` を戻り値の中に持たせたのが要点で、
      `make_fake_user_headers` の呼び忘れという事故の形自体が無くなる。

      指摘は 7 箇所だったが、実際に同じ骨格だったのは **11 ハンドラ**:
      `thumbnail` / `rich_metadata` / `ocr_metadata` / `metadata` /
      `detect_rom_type` (`path` キー)、`archive_extract` / `archive_contents` /
      `sqlite_tables` / `sqlite_table_content` (`subpath` キー)、
      `ai_summary` / `ai_transcript` (fake headers 不要)。
      `path` と `subpath` の使い分けは `SharePathKey` で型にして残した。
- [x] ✅ C-2. 修正済み。`public_share_access_tests` を新設 (テスト 0 行 → 5 テスト)。
      `ApiState` を実際に組む `test_state()` ヘルパーを置いたので、以後 api 層の
      テストはここから生やせる。指摘の 3 つを含む:

      1. **期限切れ** — 過去/未来/`None` の 3 通り
      2. **パスワード不一致** — cookie 無し / 偽造値 / **他の共有トークン用に
         署名された値**の 3 通りが 401 になること
      3. **共有ルート外への脱出** — `../outside.txt` ほか 5 通りの `path` と、
         **共有外ファイルの `uuid` を直接指定する経路**の両方

      3 の後者が本質的に危険な方 (`path` 側は `..` を弾く手前で
      そもそも lookup が失敗する多重防御になっている)。

      **テストが空回りしていないことを変異テストで確認済み**:
      `..` の拒否と uuid の部分木チェックを外すと 3 テストが落ちる。
- [x] ✅ C-3. 突き合わせ済み。重複していたのは `docs/audit-2026-09-07.md` ではなく
      **`docs/problem/audit-remaining-2026-09-10.md` の項目 9-2**
      (元文書は 09-10 版に統合済み)。内訳と処理:

      - `get_public_share_*` のコピペ → **C-1 で解消** (9-2 側にも反映済み)
      - `is_share_valid` / `ensure_page_authorized` / `verify_public_page` の
        `expires_at` 判定 3 重化 → **`api::util::is_expired()` に集約して解消**。
        未認証アクセスを止める判定なので、書き写し漏れの失敗方向が fail-open になる
      - 公開写真エンドポイント 25 個 → **9-2 の見立てと実測が違った**。
        既に `ensure_photo_share_context` という共有ヘルパー (19 箇所) があり、
        前置きは 1 行。残る重複は `make_fake_user_headers` + 委譲の 3 箇所だけで、
        C-1 が対象にした 5 段 × 11 箇所とは深刻度が違う。**9-2 に残す**
      - `VisibleInode` extractor 化 (9-2 の本筋) は未着手 → **9-2 に残す**

---

## 🟠 D. 引数リストと再エクスポート

- [x] ✅ D-1. 修正済み。`ServerDeps` 構造体 1 つにまとめた。
      **「呼び出し側で `ApiState` を組む」案は採らなかった**: `ApiState` は 24 フィールドで、
      うち 8 つ (cookie key / internal token / WOPI 秘密 / HTTP クライアント /
      collab マネージャ / photo-similarity チャネル / startup benchmarks) は
      `start_api_server` の中で env を読んだり worker を spawn したりして作っている。
      呼び出し側に寄せると main.rs にその一式が漏れるだけで複雑さは減らない。
      `ServerDeps` なら「プロセス初期化 ↔ API 本体」の境界がそのまま型になる。
      なお `db_type` と `mount_point` はどちらも `String` で、位置引数のままでは
      取り違えてもコンパイルが通ってしまう状態だった (名前付きフィールド化で解消)。
      clippy の `too_many_arguments` から `start_api_server` が外れたことを確認済み。
- [x] ✅ D-2. 修正済み。正規パスに全面的に寄せ、`lib.rs` の `pub use` を**全廃**した
      (`lib.rs` は `pub mod` 10 行だけになった)。指摘は妥当で、実測すると
      表の 5 件より広く **29 エイリアス中 15 件が実際に使われて**いた:

      | 型 | フラット別名 | 正規パス |
      |---|---|---|
      | `inode` | `crate::inode::` **22** | `crate::common::inode::` **135** |
      | `def` | `crate::def::` **30** | `crate::vfs::def::` **0** |
      | `photo_store` | `crate::photo_store::` **20** | `crate::stores::photo_store::` **0** |
      | `backend` | `crate::backend::` **11** | `crate::storage::backend::` **0** |
      | `metadata` | `crate::metadata::` **0** | `crate::common::metadata::` **93** |

      ディレクトリ移動時の互換シムと思われるが、**どちらか一方に寄せないと
      grep で置き場所を追えない**。

      **実施内容**: `crate::<flat>::` / `fs::<flat>::` を計 **172 箇所**書き換え
      (`def` 31 / `inode` 22 / `photo_store` 20 / `backend` 12 / `task_queue` 10 ほか)。
      `main.rs` が `fs::<flat>::` の最大の利用者だった。
      置換時は長いエイリアスから順に当て、`metadata` が `metadata_store_sqlite` を
      食わないようにし、`std::fs as std_fs` 由来の `std_fs::create_dir_all` を
      巻き込まないよう前方境界を見た。残存 0 件を確認済み。

      **`bin/` の但し書きは不要だった**: 3 つのバイナリは既に
      `fs::workers::whisper_service` / `fs::common::backend_runtime` /
      `fs::common::native_binaries` と正規パスを使っており、フラット別名に
      依存していたのは `main.rs` の `use fs::VirtualFS;` 1 行だけ
      (`fs::vfs::VirtualFS` に変更)。

---

## 🟠 E. フロントエンド

### E-1. モーダルシェルの 60 行コピー × 7 ファイル

`ShareModal.tsx:30-90` と `PublishModal.tsx:30-90` は**アイコンとタイトル以外が完全一致**。
同じ骨格（visualViewport 固定 div → `modal-backdrop--nested` → `modal-content--nested`
→ アイコンバッジ付きヘッダ → `ui-icon-button` の閉じる → スクロール body）を
`EnableSmbModal` / `RenameModal` / `MoveToModal` / `MediaInfoSheet` / `AiIndexModal`
も持っている。`components/common/` には `ErrorBoundary` と
`ExternalServiceUnavailable` しかなく、**共有シェルが存在しない**のが原因。

- [x] ✅ E-1. 修正済み。`components/common/NestedModalShell.tsx` (204 行) を新設し、
      portal → visualViewport 固定ラッパ → `modal-backdrop--nested` →
      `modal-content--nested` → アイコンバッジ付きヘッダ → body を一本化した。
      CSS は 1 行も動かしていない。

      **対象は 7 ファイルではなく 6 ファイル**だった。`MediaInfoSheet.tsx` だけは
      `modal-sheet--nested` (`index.css:1525`) を使っており、これは
      「ヘッダ / body / フッタが自前で padding を持つスクロールコンテナ」という
      `modal-content` とは**意図的に別の shape**。同じ骨格ではないので対象外とした。

      | ファイル | 変化 |
      |---|---|
      | `ShareModal.tsx` | 118 → 41 (-77) |
      | `PublishModal.tsx` | 118 → 41 (-77) |
      | `RenameModal.tsx` | 242 → 185 (-57) |
      | `EnableSmbModal.tsx` | 180 → 123 (-57) |
      | `MoveToModal.tsx` | 216 → 165 (-51) |
      | `AiIndexModal.tsx` | 558 → 507 (-51) |

      計 **-370 行**、シェル +204 行で正味 -166 行。副次的に
      `MoveToModal` が `inset: 0` から visualViewport 計測に揃い、モバイルの
      キーボード回避が他ダイアログと同じ挙動になった。全ダイアログに
      `role="dialog"` / `aria-modal` も付いた。
- [x] ✅ E-2. 修正済み。空属性行はシェル化で消滅。ヘッダの閉じるボタンは
      シェル側で `aria-label={t('common.close')}` を持つようにした
      (残骸は `aria-label` を消した跡と思われる)。リポジトリ全体を再走査して
      同型の空属性行が **0 件**であることを確認済み。

### E-2. 巨大コンポーネント — ベースラインから減っていない

`docs/problem/frontend.md` が 3,000 行超 4 件を挙げた時点から、
分割は行われていない（`Viewers` への切り出しで多少減っただけ）。

| ファイル | 現在 | 単一関数長 | useState | useEffect | useRef | useCallback |
|---|---|---|---|---|---|---|
| `FullPreviewOverlay.tsx` | 3,464 | 1,890 | 34 | 32 | 41 | 55 |
| `FileExplorer.tsx` | 3,086 | 2,715 | **51** | 24 | **43** | 33 |
| `AIChat.tsx` | 2,875 | 2,806 | 13 | 12 | 20 | 10 |
| `PhotoExplorer.tsx` | 2,552 | 2,417 | 46 | 13 | 17 | 24 |

- [x] ✅ E-3. 一部修正。**選択状態は既に切り出し済みだった**のが実測結果:
      `utils/useTouchMultiSelect.ts` (471 行) にジェスチャ処理が入っており、
      `FileExplorer.tsx` に残るのは state (3 useState + 10 ref) だけ。
      ここを更に動かす利益は薄い。

      代わりに**実際に重複ロジックを抱えていた** AI インデックスモーダルを
      `utils/useAiIndexModal.ts` へ切り出した。5 つの useState がセットで動く上、
      **同じ 5 行のリセットがファイル内に 6 箇所コピーされていた**
      (`onClose` / 選択変更 effect / `clearSidebarDetails` / サイドバー切替 2 箇所 /
      AI 無効時)。1 つでも書き漏れると閉じ残る形だったのをフック内の
      `closeModal()` 1 本にした。`FileExplorer.tsx` 3,087 → 3,017 行、
      **useState 51 → 46**。

      **単純な開閉フラグ (acl / utaformatix / conversion / imageUpscale / share /
      midiOptions / mobileInfo) はまとめなかった**。ロジックを共有しておらず、
      フックに寄せても `modals.share.open` と呼び出しが長くなるだけで
      useState の数が減る以外の利益がない。数合わせの分割はしない。

      **残り**: サイドバー詳細クラスタ (`aiIndexReport` / `summaryStatus` /
      `richMetadata` ほか + `fetchAiSummary` / `fetchRichMetadata` /
      `clearSidebarDetails` + SSE effect、約 200 行) は一体で切り出せるが、
      SSE が `selectedFiles` と絡むので別途。監査の「全部を一度に割ろうとしない」に従う。
- [x] ✅ E-4. 修正済み。ただし**フック化ではなくコンポーネント分離**にした。

      調べると `FullPreviewOverlay.tsx` は **2 つのトップレベルコンポーネント**を
      同居させたファイルだった: `ZoomablePreviewImage` (1,371 行) と
      `FullPreviewOverlay` (1,890 行)。プリロード / ソース差し替えの effect 群
      (`photo-rotation-architecture` の ref 管理の罠がある箇所) は**全部前者の中**。
      同じファイルに残したままフックへ括り出すより、コンポーネントごと
      `ZoomablePreviewImage.tsx` に出す方が素直で、罠のあるコードが
      「このファイルが持つ関心」として閉じる。

      `FullPreviewOverlay.tsx` **3,463 → 2,071 行**、新
      `ZoomablePreviewImage.tsx` 1,464 行。
      `noUnusedLocals` が効いているので、分離後に両側で不要になった import は
      tsc の指摘どおりに除去済み。
- [x] ✅ E-5. 一部修正。**「残りは全部クラスへ寄せる」は採らない** — これは
      2026-09-10 の第 2 巡で既に「やらないと決めたこと」として結論が出ている
      (`docs/problem/frontend.md` / [[component-class-vocabulary]])。
      理由もそのとき記録されている: `padding` の上書き 50 箇所は 3 段階が
      drift したのではなく最初から場当たりで、段階を決めて当てると
      ボタン約 50 個を**目視でしか検証できない**。ビューア 28 個のアイコンボタンは
      ダーク固定の段階移行と同時にやるべき。本監査でこれを蒸し返す根拠はない。

      代わりに**実測して、共有クラス語彙の趣旨 (= コンポーネントの同一性) に
      本当に当てはまる塊だけ**を処理した。静的なインラインスタイルを数えると
      4 プロパティ以上で 4 回以上重複するものは限られ、その最大が
      **ビューアのステータスパネル**だった:

      - 34 箇所・**11 通りの綴り**で「全面中央寄せの読み込み / エラー / 空表示」を
        書いている。うち上位 4 綴りで 26 箇所
      - 重複そのものより**地の色**が問題で、ビューアはまだダーク固定のため
        `#1e1e2e` が直書きで **55 箇所**あった

      `.viewer-status` (+ `--stacked` / `--padded` / `--overlay`) を
      `index.css` に定義し、**28 箇所**を置換。`#1e1e2e` の直書きは 55 → 28 に減り、
      [[theme-switching-architecture]] の段階移行が見直す箇所が
      28 個から 1 個になった。インライン総数 3,613 → 3,585。

      1 プロパティだけの繰り返し (`flex: 1` 34 回、`minWidth: 0` 34 回、
      `position: relative` 14 回…) は**クラス化しない**。これをやると
      ユーティリティクラス層を新設することになり、
      「共有クラス語彙は形＝コンポーネントの同一性を持つ」という
      現行の設計判断と別物になる。
- [x] ✅ E-6. **確認した結果、E-5 の副産物では解消しない**。

      仮説 (「ほぼ E-5 のインラインスタイル由来」) 自体は**正しかった**:
      140 桁超の行に `style={{` を含む割合は
      `Dashboard.tsx` 103 行中 87 (84%)、`UnifiedConfigForm.tsx` 89 行中 63 (70%)、
      `VensimPreview.tsx` 91 行中 55 (60%)。

      ただし E-5 の全面移行を採らないと決めた以上、副産物としては解消しない。
      今回の `.viewer-status` 化で触ったファイルでは 125 行 → 97 行に減ったが、
      リポジトリ全体ではまだ **1,337 行**ある。

      **独立した安価な解決策も無い**: このリポジトリには Prettier も
      `max-len` も入っておらず (確認済み)、今から入れるとフロント全体が
      再フォーマットされて `git blame` が潰れる。長さそのものを目的に
      それをやる価値はない。E-5 の移行をやると決めたときに一緒に片付く話。

---

## 🟡 F. リポジトリ衛生

- [x] ✅ F-1. 修正済み。`viwer/` → `viewer/` に改名 (typo 解消) し、`viewer/dist/` の
      生成 HTML 2 本 (計 9.2MB) を untrack + `.gitignore` 化した。手書きの原本である
      `viewer/viewer_template.html` (153KB) は `ic/kicadSexpr.ts:3` のコメントが
      参照元として指しているので追跡を維持。参照 2 箇所 (`kicadSexpr.ts`,
      `public/libs/scratch/README.md`) の綴りも更新済み。
- [x] ✅ F-2. 修正済み。1920x1080 / 243 フレーム (実質 60fps) の 20,034,197 B を
      960x540 / 12fps・128 色に再エンコードして **3,090,870 B (1/6.5)** に圧縮。
      再生時間は 4.05 秒 → 4.08 秒で変わらず、EXIF シートと地図の可読性も確認済み。
      他の `docs/assets/*.png` (最大 3.0MB) と同程度に収まったので配布方式には回さない。
- [x] ✅ F-3. 修正済み。**寄せられる**と判断して実行した。実測では emulatorjs が
      227 ファイル **295MB**、ruffle が 5 ファイル **28MB** で、合わせて追跡分の
      74% を占めていた。どちらも `first commit` / 一括追加のまま手を入れていない
      純粋なベンダリング物なので、`web-assets-dist.sh` の `TARGETS` に 2 行足して
      scratch-gui と同じ GitHub Releases 配布に移行し、`.gitignore` + untrack した。
      リリース `web-assets-20260912` に 3 アーカイブをアップロード済み。
      **検証**: 実ディレクトリを退避 → `ensure` で再取得 → `diff -rq` で
      `.dist-release` マーカー以外は完全一致することを確認済み。
      なお既存の `.git` (399MB) 自体は履歴書き換えをしないと縮まない (別作業)。
- [x] ✅ F-4. 修正済み。`.DS_Store` と `rag-dev.env.bak` を削除した。後者は
      TOML 移行 (2026-08-04) 前の旧 `.env` 形式で **149 キー**を平文で保持したまま
      放置されていたもので、現行の `rag-dev.toml` + `rag-dev.secrets.env` に
      完全に置き換わっている。`rag-dev.secrets.env` の配置は
      `async-setup.sh:807` の `${CONFIG_FILE%.toml}.secrets.env` 規約どおりで
      **正しい**ため変更不要 (確認のみ)。

---

## 🟡 G. ディレクトリ構成

分類自体は適切。`apps/{backend-rs,ai-worker,frontend-web}` と backend 内の
`api/ ai_chat/ common/ stores/ storage/ vfs/ workers/ bootstrap/ media/` は
責務で正しく割れている。**非対称な点だけ**が指摘対象。

- [x] ✅ G-1. 修正済み。`apps/mobile-app/` へ移した。外に置く実務理由は無く、
      `async-setup.sh:1191` の LXD 同期 tar から除外しているだけで、これは
      `--exclude='apps/mobile-app'` に書き換えれば同じこと (「dev マシンでビルドし、
      LXD の中では絶対にビルドしない」という除外理由自体は変わらないので
      コメントに残した)。他の参照は `mobile-app/README.md` の `cd` 1 行だけ。
- [x] ✅ G-2. 明文化した → `Viewers/Specialized/README.md`。

      基準は「**そのビューアが自分専用の非コンポーネントモジュール
      (パーサ / 描画 / シミュレータ) を持つときだけ同名ディレクトリを切る**」。
      ビューア本体の `.tsx` は直下に置いたままで、掘るのは補助モジュールだけ。

      **実測すると現状は既にこの基準どおりだった**。ローカル import を持つ
      `.tsx` は `EcadPreview` / `EdaSchematicPreview` / `IcLayoutPreview` /
      `XschemPreview` (→ `ic/`) と `VensimPreview` (→ `vensim/`) の 5 つだけで、
      残り 48 ファイルは単体で完結している。つまり「EDA 系だけ特別扱い」ではなく
      「補助モジュールを持つのがたまたま EDA 系だけ」だった。
      分類の変更は不要で、足りなかったのは基準が書かれていないことだけ。
      再分類しない理由 (`Registry.tsx` が拡張子で引くのでディレクトリは
      実行時に無意味) も README に残した。
- [x] ✅ G-3. 検討のうえ **`media/` だけ解消**した。

      - **`media/`** → `media/metadata_extractor.rs` を `common/metadata_extractor.rs`
        へ移し、`media/` を削除した。`common/` には既に `media_types.rs` /
        `media_values.rs` / `thumbnail.rs` / `exif_orientation.rs` と
        メディア寄りのユーティリティが揃っており、この 163 行も
        ffprobe / exiftool を叩くだけの葉ユーティリティ。
        利用側が stores / api / workers の **7 モジュール 8 箇所**にまたがるので、
        `stores/media_metadata.rs` の隣 (= 特定の層の持ち物) にするより
        `common/` が正しい。
      - **`bootstrap/`** → 変更なし。2 ファイルだが 795 行あり、
        `setup.rs` と `google_oauth.rs` はどちらも初回セットアップの関心で
        まとまっている。ファイル数の薄さは問題ではない。
      - **`benchmarks/`** → 変更なし。`ai_chat/startup_benchmarks.rs` が
        `sample_path("benchmarks/OCR.jpg")` のように**実行時に相対パスで読む
        実データ**で、10 箇所から参照されている。動かすとパス解決が壊れる。

---

## 参考: 他の未対応項目との関係

本監査は**構造だけ**を見ている。以下は別 doc の担当なので、ここでは扱わない。

| doc | 未対応 |
|---|---|
| `docs/problem/vfs-remaining-2026-09-12.md` | 4 件（fsevent / sqlite 系の 43 件は 2026-09-12 に実装済み。元の 3 文書は削除） |
| `docs/audit-2026-09-07.md` | 11 件（うち重要度「高」1 件） |
| `docs/db-design-review-2026-09-07.md` | 7 件 |
| `docs/problem/frontend.md` | 11 件（完了分は統合時に削除済み） |

C-3 のみ `audit-2026-09-07.md` と突き合わせが必要。
