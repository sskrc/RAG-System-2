# 残課題

**この文書には未解決のものだけを置く。** 1 件直したらその節を削除し、要約はコミットメッセージに残す。
部分完了は見出しを `[~]` にして**残作業だけに本文を縮める**。`⏸` は理由付きの保留。
検証環境は `rag-system-dev` (`/mnt/rag`)。

## 番号の規約 (重要)

**番号は絶対に振り直さない。** コード中の約 40 箇所のコメントが `remaining.md <n>` を参照しており
(`grep -rn 'remaining\.md' --include=*.rs --include=*.tsx`)、その多くは**既に解決して本文から消えた
項目**を指している。番号を再利用すると、それらのコメントが別の話を指すようになる。

番号は 2 つの名前空間に分かれている。

| 接頭辞 | 由来 | 例 |
| --- | --- | --- |
| 数字のみ | 個別監査 (VFS / AI・RAG / コード構造 / セキュリティ / フロントエンド) | `4`, `12`, `28` |
| `W-` 付き | 2026-09-12 の全体監査 | `W-1`, `W-3` |

## 索引

| 節 | 項目 |
| --- | --- |
| [VFS / ストレージ](#vfs--ストレージ) | [W-1](#-w-1-fuse-のメタデータ問い合わせ-★) ★ ・ [4](#-4-共有-writer-の待ちを踏まえた書き込みハンドラの整理) ・ [W-4](#w-4-google-drive-バックエンドがブロッキング-http-を-async-ハンドラから叩く) |
| [API / データアクセス](#api--データアクセス) | [W-3](#-w-3-写真系が全件ロード--rust-側-n1--rust-側集計-★) ★ ・ [W-2](#w-2-ディレクトリ一覧がサブディレクトリごとに全部分木を再帰集計する) ・ [W-17](#w-17-get_children-にページングがなくストリーム版と二重実装) |
| [セキュリティ](#セキュリティ) | [12](#-12-内部トークン-ai-ノード用と-backend-ワーカー用でトークンが同じ-★-b-1) ★ ・ [17](#-17-フロントの推移依存に残る既知脆弱性-b-11--8-3) |
| [AI / RAG](#ai--rag) | [W-8](#w-8-ai-チャットのプロンプトが日本語固定でi18n-を無視している) ・ [W-20](#w-20-ai-worker-が画像を-base64-json-で受け渡している) ・ [5](#-5-内容が変わっていない再インデックスで-gpu-段をやり直す) ・ [8](#-8-既定値・しきい値の調整余地-モデル--score_threshold) |
| [バックエンド構造](#バックエンド構造) | [26](#-26-環境変数の直接読み取りが-172-箇所-3-7) ・ [W-19](#w-19-リポジトリ・スクリプトの衛生) ・ [W-21](#w-21-細かいもの) |
| [フロントエンド構造](#フロントエンド構造) | [28](#-28-巨大コンポーネントの残り-3-11) ・ [W-18](#w-18-swr-が-1-ファイルでしか使われていない) ・ [10](#--⏸-10-140-桁超の行が-1439-行-インラインスタイル由来) |
| [フロントエンド設計](#フロントエンド設計) | [33](#--⏸-33-ビューア-89-ファイルのダーク固定-段階移行の途中) ・ [34](#--⏸-34-パレット-dark-の---accent-solid-が白文字で-4191) ・ [35](#--⏸-35-実機で見ていないフロントの修正) |
| [リポジトリ](#リポジトリ) | [11](#--⏸-11-git-が-410mb-のまま-履歴の書き換えが未実施) |

★ = 影響が大きいもの。

## 対象と規模 (2026-09-15 実測)

| | |
| --- | --- |
| `apps/backend-rs` | Rust 141 ファイル / 82,518 行 |
| `apps/frontend-web` | TS/TSX 94,667 行 |
| `apps/ai-worker` | Python 3,720 行 (うちテスト 992 行) |
| `async-setup.sh` | 3,801 行 / 設定 251 項目 |
| テスト | Rust 262 関数 / フロント 24 ファイル (`src/**` 23 + `preview-runtime/**` 1) / CI あり ([ci.yml](../../.github/workflows/ci.yml)) |

---

## VFS / ストレージ

## [~] W-1. FUSE のメタデータ問い合わせ ★

`read()` / `write()` のチャンクごとの `get_inode()` は解消済み (`inline_pattern` を
`OpenedFile` に載せた)。属性 TTL も `FS_ATTR_TTL_SECONDS` で設定できるようにしたが、
**既定は 1 秒のまま**である。残っているのはその先の 2 つ。

- **TTL を既定で上げるには、カーネルキャッシュの能動的な無効化が要る**。
  FUSE はこのメタデータストアの唯一の書き手ではなく、Web API・WebDAV・SMB・ワーカーが
  直接 inode を書き、そのときカーネルのキャッシュは無効化されない。TTL がマウントと
  それらの食い違う最大時間を決めている。
  `fuser` 0.14 には [`Notifier`](../../apps/backend-rs/src/main.rs#L746) があり
  (`inval_inode` / `inval_entry` / `delete`)、`mount2` のかわりに `Session::new` +
  `session.notifier()` で取れる。FsEvent を購読するスレッドから無効化すれば、
  TTL を 30 秒にしても外部書き込みが即座に見えるようになる。
  **ただし `inval_entry` はカーネルが該当 dentry のロックを持っている間に呼ぶとデッドロックする**
  ので、実マウントでの検証とセットでないと入れられない。
- **inode の LRU キャッシュは不在** (`grep -rn 'lru\|moka\|inode_cache'` が 0 件)。
  `getattr` / `lookup` は 1 回ごとに 3 クエリ (`inodes` + 相関サブクエリ 3 本、`acls`、`xattrs`)
  のままである。書き込みが `MetadataStore::save_inode` に集約されているので write-through
  キャッシュは置けるが、`link_child` / `remove_inode` / `rename_entry` / ACL 更新の全経路が
  無効化を漏らさないことが前提。

## [~] 4. 共有 writer の待ちを踏まえた書き込みハンドラの整理

SQLite の書き込み接続を `Database::writer()` の 1 本にしたことで
`SQLITE_BUSY_SNAPSHOT` は消えたが、代わりに**長いトランザクションが他の書き手を
Mutex で待たせる**。`photo_store` のスキャン時 upsert 群や顔クラスタのマージが走っている間、
FUSE のメタデータ書き込み (= マウント全体) がその分待つ。逆も同じ。

待ち時間は `GET /system/stats` の `database.writer_wait` (acquisitions / total / max と
p50・p90・p99) で見える。**残りはその数字を見てから決める部分** — `api/` からストアを同期で
呼ぶ **246 箇所** (うち `spawn_blocking` は 13。2026-09-14 実測) のうち書き込みが重いものを
`spawn_blocking` に寄せる、大きなトランザクションを分割する。2026-09-12 の計測
(create→unlink p99 ≈ 3〜9 ms) では問題になっていないが、**写真の大量スキャンと同時には
測っていない**。

- 検証: 数千枚の写真スキャン中に FUSE の `unlink` p99 と `database.writer_wait` を並べて見る。

## W-4. Google Drive バックエンドがブロッキング HTTP を async ハンドラから叩く

**場所** [storage/google_drive_backend.rs:6](../../apps/backend-rs/src/storage/google_drive_backend.rs#L6)
(`use reqwest::blocking::Client;`) / [:714-723](../../apps/backend-rs/src/storage/google_drive_backend.rs#L714-L723)

`MetadataStore` トレイトは全同期。`GoogleDriveBackend` はそれを実装し、
[main.rs:476-](../../apps/backend-rs/src/main.rs#L476) で `RoutingMetadataStore` の backend list に入る
= **`state.metadata` の一部になる**。

一方 API の 291 個の `async fn` ハンドラはストアを同期呼び出ししている
(`state.metadata.` / `state.photo_store.` の呼び出しは 246 箇所、うち `spawn_blocking` は 13)。
つまり gdrive 配下の inode に対する `lookup` / `readdir` / `get_inode` は、
**tokio のワーカースレッド上で同期の Google Drive API 往復をそのまま待つ**。

タイムアウトは `connect_timeout` 10 秒 / `timeout` **120 秒**。
`tokio::runtime::Runtime::new()` ([main.rs:642](../../apps/backend-rs/src/main.rs#L642)) は
ワーカー数 = CPU コア数なので、4 コア機なら **Drive が詰まった 4 リクエストでランタイム全停止**する。

- 方向: `reqwest` の `blocking` feature を落とし、gdrive クライアントを async にして
  バックエンド境界を `async_trait` にする。移行が重いなら、少なくとも gdrive に触れうる
  ハンドラを `spawn_blocking` に包み、`timeout` を 120 秒から現実的な値に下げる。
- 参考: `blocking` feature を必要としているのはこの 1 ファイルだけ (2 箇所)。

---

## API / データアクセス

## [~] W-3. 写真系が「全件ロード + Rust 側 N+1 + Rust 側集計」 ★

`list_assets_for_index_catalog` は **LIMIT なし**で `photo_asset_view` を全件 SELECT し、
呼び出し側が 1 行ごとに `asset_visible()` を回して `get_inode()` (= 3 クエリ) を引く。
本体側の 5 経路 (summary / cameras / directories / places / index-settings) は
`append_asset_visibility_filter` (= `check_visible` の SQL 版) と `GROUP BY` に寄せて解消済み。

**残り**: 共有 (public share) 側の 3 箇所 —
[shares.rs:2348](../../apps/backend-rs/src/api/shares.rs#L2348) (人物サマリ) /
[:2532](../../apps/backend-rs/src/api/shares.rs#L2532) (共有の枚数) /
[:2558](../../apps/backend-rs/src/api/shares.rs#L2558) (共有のカメラ一覧)。
`photo_asset_visible_for_share` が `SharePhotoScope::contains` を含み、
ディレクトリ共有ならパス前置、アルバム共有ならアセット ID 集合という**別の絞り込み**が要る。
前者は SQL 述語にできるが後者は `album_id` 経由になるので、`SharePhotoScope` を
SQL 条件に落とす小さな変換を先に用意してから。

- 注意: `idx_media_metadata_camera` はカメラ集計に使えない (EXPLAIN QUERY PLAN で確認)。
  グループ対象がビューの列で、`photo_assets` から `media_metadata` へ LEFT JOIN した先に
  あるため、SQLite はアセットを走査して temp B-tree に落とす。`media_metadata` 側から
  駆動すれば索引は効くが、カタログの正は `photo_assets` なので対象行が変わる。

## W-2. ディレクトリ一覧が、サブディレクトリごとに全部分木を再帰集計する

**場所** [api/files.rs:82-91](../../apps/backend-rs/src/api/files.rs#L82-L91) →
[stores/metadata_store_sqlite.rs:1142](../../apps/backend-rs/src/stores/metadata_store_sqlite.rs#L1142)

`inode_for_response()` は返す inode がディレクトリなら毎回こうする。

```rust
if inode.kind == FileKind::Directory && storage_mode == Object {
    inode.size = state.metadata.get_recursive_size(inode.id).unwrap_or(0);
}
```

`get_recursive_size` は `WITH RECURSIVE under_dir(...)` で **部分木の全 inode を舐めて SUM** する。

`get_children` は子を bulk ロードしているので子取得自体は 1+2 クエリで済んでいるのに、
そのあと **サブディレクトリの数だけ部分木全走査**が走る。`/` に 20 個のトップディレクトリがあり
それぞれ 10 万ファイルなら、**一覧表示 1 回で 200 万行スキャン**。キャッシュも無効化もない。

同じ計算を `metadata_response` (単体 GET) も通る。

- 方向: ディレクトリの再帰サイズは (a) 一覧では返さず遅延取得の別 API にする、
  (b) `inode_sizes` のような集計テーブルを `dir_entries` の更新と同じトランザクションで維持する、
  (c) 最低でも ino ごとの TTL 付きキャッシュを置く、のいずれか。
  `inode_visibility` / `inode_paths` で既にマテリアライズ方式を採っているので、(b) が既存設計と整合する。

## W-17. `get_children` にページングがなく、ストリーム版と二重実装

**場所** [api/files.rs:1063](../../apps/backend-rs/src/api/files.rs#L1063) と
[:1092](../../apps/backend-rs/src/api/files.rs#L1092)

- `get_children` と `get_children_stream` が、可視性フィルタと `inode_for_response` を含めて
  **ほぼ同一のロジックを 2 回書いている**。片方だけ直すと挙動が割れる。
- どちらにも **LIMIT / offset がない**。10 万エントリのディレクトリは全件が 1 レスポンスになる。
  フロントは仮想スクロール (`windowing.test.ts`) を持っているのでクライアントは耐えるが、
  サーバーは全件分の JSON をシリアライズし、W-2 の再帰集計も全ディレクトリ分走る。

- 方向: 共通部分を 1 つのイテレータに括り、SSE 版はそれを流すだけにする。ページング (cursor) を足す。

---

## セキュリティ

`audit-2026-09-06.md` / `audit-2026-09-07.md` → `audit-remaining-2026-09-10.md` の系譜。
項目番号の括弧内は元レポートの番号 (`B-n` = 09-07 の新規発見、それ以外 = 09-06)。

## [~] 12. 内部トークン: AI ノード用と backend ワーカー用でトークンが同じ ★ (B-1)

重要度: 中。公開経路からの悪用は塞いである (Caddy が `X-Internal-Token` / `X-User-ID` /
`X-User-Is-Admin` を剥がし、[`util::internal_caller_check`](../../apps/backend-rs/src/api/util.rs#L294)
がプロキシ経由と公開ピアを 403 で拒否する)。残っているのは AI ノード侵害時の被害範囲。

**残り**: 同じ `FS_INTERNAL_API_TOKEN` が AI ゲートウェイ・分離 AI ノード・各ワーカーに配られており、
内部トークンを持つ呼び出し元は `X-User-ID` を自由に指定できる (指定しなければ `0` = 事実上の
スーパーユーザー)。プライベート網の中からは今も有効なので、**AI ノード 1 台の侵害 =
全ユーザーのファイルへの管理者アクセス**である。

- 方向: AI ノード向けトークン (`FS_AI_INTERNAL_API_TOKEN` など。未定義) を分け、
  そちらでは `X-User-ID` の指定を許さず uid 0 にも落とさない。
- 前提として要る変更: ai-worker は現在 `X-User-ID` を一切送らず、暗黙の uid 0 で
  [`GET /config`](../../apps/backend-rs/src/api/config.rs#L170) (admin 必須) を読んでいる
  ([`ai_worker_common.backend_headers`](../../apps/ai-worker/ai_worker_common.py#L175) に
  `user_id` を渡す呼び出し元は 0 箇所)。
  AI トークン用に「設定読み取りだけ許す」経路が要る。
  `rag_index_worker` は明示的に `X-User-ID: 0` を送っている
  ([backend.rs:76](../../apps/backend-rs/src/workers/rag_index_worker/backend.rs#L76))。

## [~] 17. フロントの推移依存に残る既知脆弱性 (B-11 / 8-3)

重要度: 低。Rust 側は `cargo audit` を導入して修正版のある脆弱性を 0 件にしてあり、
CI のジョブは失敗扱い (新規混入を止める)。

**残り**: `pnpm audit --prod` が critical 1 / high 50 / moderate 42 / low 7 (2026-09-13 実測)。
実行時依存の直接更新 (axios / js-yaml / mermaid) は済んでいて、残りは
monaco-editor → dompurify、webtorrent → ws / engine.io といった**推移依存**なので、
親パッケージが上がるまで下がらない。

- 方向: 親パッケージの更新を待つか、`pnpm.overrides` で個別に上書きして動作確認する。
  後者はビューア (Monaco / WebTorrent) の実機確認とセットでないと判断できない。
  CI の pnpm audit ジョブは当面 `continue-on-error: true` のまま
  ([ci.yml:120-123](../../.github/workflows/ci.yml#L120-L123))。

---

## AI / RAG

## W-8. AI チャットのプロンプトが日本語固定で、i18n を無視している

**場所** [ai_chat/prompt.rs:226-249](../../apps/backend-rs/src/ai_chat/prompt.rs#L226-L249) /
[:381](../../apps/backend-rs/src/ai_chat/prompt.rs#L381) /
[:150-158](../../apps/backend-rs/src/ai_chat/prompt.rs#L150-L158)、
フロント側 [AIChat.tsx:667-710](../../apps/frontend-web/src/components/AIChat/AIChat.tsx#L667-L710) /
[:1034-1038](../../apps/frontend-web/src/components/AIChat/AIChat.tsx#L1034-L1038)

```rust
"あなたは社内向けのRAG/メディア操作アシスタントです。... 返答は自然な日本語で簡潔に。"
```

アプリには ja/en の完全な i18n (両ロケール **1,878 キー**で差分 0。2026-09-14 実測) と
`FS_DEFAULT_LANGUAGE` 設定 ([common/config.rs:314](../../apps/backend-rs/src/common/config.rs#L314))、
ユーザー単位の言語切り替えがあるのに、**AI チャットだけがそれを一切参照していない**
(`apps/backend-rs/src/ai_chat/` で `language` を読むのは SearXNG のツール引数だけ)。
英語 UI のユーザーが英語で質問しても日本語で返ってくる。

フロント側も承認フローの再開プロンプト (`buildOperationResumeRequestText` /
`buildOperationFollowUpText`) と添付ファイルの前置きを日本語リテラルで組み立てているので、
バックエンドを直しても片方が残る。

- 方向: 言語をリクエストコンテキスト (セッション or `Accept-Language`) から渡し、
  プロンプトの言語指示部分だけ差し替える。フロントの `buildOperationResumeRequestText` 等も
  `t()` 経由にする。
- 併せて: 真に未翻訳のリテラルは 9 ファイル 30 行。
  実害があるのは [PublishSection.tsx:244](../../apps/frontend-web/src/components/FileExplorer/Sidebar/PublishSection.tsx#L244) /
  [:324](../../apps/frontend-web/src/components/FileExplorer/Sidebar/PublishSection.tsx#L324) の `'公開'` ボタンと、
  [FileDetailsSidebar.tsx:780](../../apps/frontend-web/src/components/FileExplorer/FileDetailsSidebar.tsx#L780) の
  `window.alert('削除に失敗しました: ...')`。
  なお `t('key', '日本語デフォルト')` 形式の 181 箇所は**全キーが translation.json に存在する**ので無害
  (`translationKeys.test.ts` が守っている)。

## W-20. ai-worker が画像を base64 JSON で受け渡している

**場所** [ai-worker/main.py:37](../../apps/ai-worker/main.py#L37) (`image_b64: str`) /
[:250](../../apps/ai-worker/main.py#L250) / [:290](../../apps/ai-worker/main.py#L290)

OCR も顔解析も `{"image_b64": "..."}` の JSON で画像を受ける。2026-09-13 にバッチ入力
(`images: [...]`) が入ったが、要素ごとに base64 なのは変わっていないので、
1 リクエストあたりの往復サイズはむしろ増えた。

- base64 で **33% のサイズ増**
- FastAPI/pydantic が JSON 全体をパースするのでピークメモリは (元サイズ × 約 2.33)
- デコード結果をまた一時ファイルに書いてから渡している
  ([`_decode_image_payload`](../../apps/ai-worker/main.py#L114) → `NamedTemporaryFile`)

12MP の写真 1 枚 ≈ 5MB なら 1 リクエストで 17MB 前後を JSON として往復する。
写真インデックスはバッチで回るので、ここは素直に効く。

なお `asyncio.to_thread` + `_INFERENCE_LOCK` で推論をイベントループから外している点は
正しく書けており、ai-worker 自体の構造は他より素直。

- 方向: `multipart/form-data` か raw `application/octet-stream` に変更し、
  `UploadFile` としてストリームでファイルに落とす (base64 デコードと中間 `bytes` が両方消える)。

## [~] 5. 内容が変わっていない再インデックスで GPU 段をやり直す

リネーム・移動は `rag_repath` になり、whisper とフレームキャプションは走らなくなった。

**残り (方向 b)**: 内容が変わっていない再インデックス全般 (イベント取りこぼしの再処理など) では、
[`persist_media_transcription`](../../apps/backend-rs/src/workers/rag_index_worker/units.rs#L847) が
保存した文字起こしを読み戻さず whisper をやり直す。フレームキャプションも同じ。

- 前提として要る変更: 現状 `media_metadata_event_worker` は `FileModified` を
  `MediaWorkItem::Upsert` に落とすだけで `media_transcriptions` 行を消さない
  ([media_metadata_event_worker.rs:54](../../apps/backend-rs/src/workers/media_metadata_event_worker.rs#L54)。
  消すのは削除・inode 消失・非メディア化の 3 経路だけ)。
  blob と inode は 1:1 で**内容を上書きしても uuid は変わらない**ため、無条件に読み戻すと
  古い文字起こしを再利用してしまう。先に「内容が変わったら文字起こしを無効化する」経路が要る。
- 方向: 上を入れたうえで、再インデックス時に
  [`get_transcription_by_uuid`](../../apps/backend-rs/src/stores/media_metadata.rs#L252) と
  既存フレームキャプション payload を読み戻し、GPU 段を飛ばす。

## [~] 8. 既定値・しきい値の調整余地 (モデル / score_threshold)

**残り (実機材と実データでの判断が要る)**:

- ビジョン既定 `llava:7b` は日本語キャプションの品質が低い。定義は 4 箇所に複製されている —
  [`ai_chat/mod.rs:44`](../../apps/backend-rs/src/ai_chat/mod.rs#L44)、
  [`rag_index_worker/config.rs:19`](../../apps/backend-rs/src/workers/rag_index_worker/config.rs#L19)、
  [`common/app_config.rs:88`](../../apps/backend-rs/src/common/app_config.rs#L88)、
  [`bootstrap/setup.rs:377`](../../apps/backend-rs/src/bootstrap/setup.rs#L377)。
  [`select_caption_model`](../../apps/backend-rs/src/workers/rag_index_worker/ollama.rs#L221) は
  差し替え対応済みなので `qwen2.5-vl:7b` 等へ既定を寄せる価値があるが、既定を変えると
  全環境で新しいモデルの pull が要るのでユーザー判断。
- Qdrant に `score_threshold` が無く常に `limit` 件返る (`grep -rn score_threshold` が 0 件)。
  加点 ([`"filename" => 0.18` など](../../apps/backend-rs/src/ai_chat/rag_search.rs#L1103)) は
  手調整の定数で dense_score 0〜1 の中では大きい。閾値と軽量 cross-encoder リランカの検討余地。
  実データで効果を測らないと閾値は決められない。

---

## バックエンド構造

## [~] 26. 環境変数の直接読み取りが 172 箇所 (3-7)

`settings_table` と実装のずれは [`scripts/check-settings-registry.sh`](../../scripts/check-settings-registry.sh)
が CI で検査するようになった。**残っているのは Rust 側の読み方**だけ。

`QDRANT_URL` / `FS_INTERNAL_API_TOKEN` などを複数箇所で個別に `std::env::var`
(**172 箇所**、2026-09-14 実測)。`OnceLock` でキャッシュしている例
([`api/util.rs:184`](../../apps/backend-rs/src/api/util.rs#L184) `physical_storage_acl_bypass_enabled`)
と毎回 `environ` を線形探索している例
([`ai_chat/trace.rs:200`](../../apps/backend-rs/src/ai_chat/trace.rs#L200) `trace_enabled()` は
チャットのイベントごとに呼ばれる) が混在している。

- 残作業: 起動時に 1 回パースして `ApiState` に載せ、ハンドラ/ワーカーからは
  そこを見る。`std::env::var` が残ってよいのは起動前 (`main` / `*_from_env`) だけにする。

## W-19. リポジトリ・スクリプトの衛生

| 残り | 内容 |
| --- | --- |
| `apps/backend-rs/branding.__root_backup/` | root 所有 (755) のファビコン一式のバックアップ。中身は git 追跡下の `apps/backend-rs/branding/` と同じ 9 ファイルなので捨ててよいが、**ディレクトリ自体が root 所有のため削除に `sudo` が要る**: `sudo rm -rf apps/backend-rs/branding.__root_backup` |

**再発の原因** (未修正、判断が要る): 環境変数が無いとき、システム設定 DB は
[main.rs:162-166](../../apps/backend-rs/src/main.rs#L162-L166) で `current_dir().join("system_config.db")`
に落ち、ブランディング資産は [config_store.rs:38-42](../../apps/backend-rs/src/stores/config_store.rs#L38-L42)
でその隣の `branding/` に作られる。つまり `FS_SYSTEM_CONFIG_DB` / `RAG_DATA_DIR` を指定せずに
`cargo run` すると、また作業ツリーに生成物ができる。

- 方向: この CWD フォールバックをデータディレクトリ配下に寄せる。ただし**既存の dev 環境の
  設定 DB の置き場が変わる**ので、移行をどうするか決めてから。

## W-21. 細かいもの

数値はすべて 2026-09-14 実測。

- **`clippy --all-targets` が 152 警告**。内訳上位は `too_many_arguments` 39 /
  `taken reference of right operand` 12 / `the borrowed expression implements the required traits` 11 /
  `casting to the same type` 8 / `collapsible_if` 6 / `field assignment outside of initializer` 6。
  CI では潰すまで non-fatal。
- **`unwrap()` 709 / `expect()` 92**。`lock().unwrap()` は 0 なので、ロック取得起因の
  パニックは無い。残りは大半が `Mutex` 以外。
- **RAG インデックスワーカーが 2 秒間隔で HTTP ポーリング** —
  [rag_index_worker/mod.rs:694](../../apps/backend-rs/src/workers/rag_index_worker/mod.rs#L694) の
  `IDLE_POLL_SECONDS = 2` (`tasks/claim` を叩く)。
  アイドル時でも 1 日あたり約 43,200 リクエスト。キューは SQLite なので、
  long-poll (サーバー側で数十秒待つ) にすれば同じ応答性でリクエスト数を 2 桁減らせる。
- **`sortedFiles` が 2 回ソートしている** —
  [FileExplorer.tsx:1832](../../apps/frontend-web/src/components/FileExplorer/FileExplorer.tsx#L1832) で
  ソートしたあと [:1853](../../apps/frontend-web/src/components/FileExplorer/FileExplorer.tsx#L1853) で
  もう一度ソート。JS の sort が安定なので結果は正しいが、意図 (「ディレクトリ優先 → 指定キー」) が
  読み取りづらく、比較コストも 2 倍。さらに比較関数の中で `new Date(aVal).getTime()` を
  毎回生成しており、`mtime` ソートは O(n log n) 個の `Date` を確保する。
  → 比較キーを事前計算して 1 回のソートにする。
- **`vite.config.ts:166` の `define: { 'process.env': {} }`** — 全ソースの `process.env` を
  空オブジェクトに置換する。`process.env.NODE_ENV` を見るライブラリが production 判定を失うため、
  開発版のコードがバンドルに入る可能性がある。`process.env.NODE_ENV` は個別に定義した方が安全。

---

## フロントエンド構造

## [~] 28. 巨大コンポーネントの残り (3-11)

3,000 行超は 0。現状で大きいのは次の 5 つ。`AIChat.tsx` は状態ではなく JSX とロジックが長い型。

| ファイル | 行数 | useState | useRef |
| --- | --- | --- | --- |
| [`AIChat.tsx`](../../apps/frontend-web/src/components/AIChat/AIChat.tsx) | 2,875 | 12 | 19 |
| [`FileExplorer.tsx`](../../apps/frontend-web/src/components/FileExplorer/FileExplorer.tsx) | 2,753 | 37 | 38 |
| [`PeopleWorkspace.tsx`](../../apps/frontend-web/src/components/Photos/PeopleWorkspace.tsx) | 2,591 | 25 | 3 |
| [`FullPreviewOverlay.tsx`](../../apps/frontend-web/src/components/FileExplorer/FullPreviewOverlay.tsx) | 2,037 | 20 | 24 |
| [`PhotoExplorer.tsx`](../../apps/frontend-web/src/components/Photos/PhotoExplorer.tsx) | 1,949 | 34 | 13 |

(2026-09-14 実測。`useState` / `useRef` は `grep -oE '\buseState[<(]'` で数えた実呼び出し数。)

### `PhotoExplorer.tsx` に残るクラスタ (2026-09-13 に 44 useState / 14 useRef を全件分類)

ギャラリー拡大 (`utils/useGalleryZoom.ts`) と絞り込み (`PhotoFilterBar.tsx`) は切り出し済み。
残りを結合の少ない順に並べたもの:

| クラスタ | 状態 | 規模 | 他クラスタへの依存 |
| --- | --- | --- | --- |
| 重複削除 | `duplicateDeleteGroup` / `duplicateKeepIds` / `duplicateDeleting` | 約 55 行 | `deleteDuplicateSelection` 1 関数の中だけで similar / assets / people / error に触る。小さいが素直 |
| ライトボックス | `detail` / `previewAsset` / `previewItems` / `regeneratingPreviewIds` (+ 履歴 ref 3) | 約 370 行 | popstate 復元 effect が people / nav と深く絡む |
| 人物・顔 | `people` / `clusters` / `personAssets` / `activePersonId` / `activeClusterId` / `personNameDraft` / `personNameSaving` / `personMerge*` ほか (13) | 約 500 行 | nav / selection / lightbox / assets |
| 資産読み込み + ページング | `assets` / `assetTotalCount` / `loading` / `loadingMoreAssets` / `hasMoreAssets` (+ ref 5) | 約 140 行 | 絞り込みのペイロード生成と一体で、分けると往復が増える |
| SSE (`handlePhotoEvents`) | ref 2 | 約 175 行 | assets / people / lightbox / similar / filters / nav の**全部**。依存配列 15。切らない |
| 選択 | `photoSelectionMode` / `selectedPhotoIds` | — | ジェスチャ層は `usePhotoMultiSelect.ts` へ出してあり、残るのは store だけ |
| `error` | 1 本 | — | 書き込み 19 箇所の共通シンク。単独では切れない |

- 次の 1 手: 素直に切れるのは**重複削除** (状態 3 / 約 55 行) だけで、利得も 55 行と小さい。
  **人物・顔** (13 状態 / 約 500 行) は nav・ライトボックス・資産読み込みと相互に呼び合うので、
  「人物詳細を別ビューにする」再設計を伴わないと、切っても親子の往復が増えるだけになる。
  1,949 行 / 34 useState は「クラスタ分割で減らせる分はほぼ出し切った」水準と見ている
  (残る 34 の内訳: 人物・顔 12 / 資産とページング 5 / ライトボックス 4 / 重複削除 3 / 選択 3 /
  絞り込みの親側 3 / タブとナビ 2 / `similarGroups` と `error` 2)。
- `FileExplorer.tsx` 側は塊を出し切ったので、次に切るなら
  プレビュー / アップロード / URL 履歴のいずれかを改めて分析してから。

## W-18. `swr` が 1 ファイルでしか使われていない

**場所** [FileDetailsSidebar.tsx:14](../../apps/frontend-web/src/components/FileExplorer/FileDetailsSidebar.tsx#L14)

`swr` が依存に入っている ([package.json:89](../../apps/frontend-web/package.json#L89)) が、
`import useSWR` はこの 1 箇所だけ。
残り **360 箇所**の `useEffect` は手書きの fetch + `useState` で、
重複排除・再検証・キャッシュの方針がコンポーネントごとにばらばら。

`lib/api/client.ts` のリトライ/エラー正規化層は良くできているので、
「どう呼ぶか」は揃っているが「いつ呼ぶ・結果をどう共有するか」が揃っていない。

- 方向: `swr` に寄せて共有キャッシュを効かせるか、使っていないなら依存を落として
  手書き方式に統一する。どちらでもよいが、**1 ファイルだけ別方式**という現状が一番よくない。

## [-] ⏸ 10. 140 桁超の行が 1,439 行 (インラインスタイル由来)

> ⏸ 2026-09-13: 本文どおり「長さそのものを目的に着手しない」。33 のビューア段階移行と同時に処理する。

`Dashboard.tsx` 103 行 / `VensimPreview.tsx` 91 行 / `UnifiedConfigForm.tsx` 89 行ほか
(2026-09-14 実測。`awk 'length>140'` を `src/**/*.ts(x)` に当てた総数 1,439、
うち `style={{` を含む行が 966 = **67%**)。
つまりこれは独立した問題ではなく `style={{}}` **3,596 箇所**の見え方。

**先に決着がついていること (蒸し返さない)**:

- **インラインスタイルの全面 CSS 化はやらないと決めてある** (2026-09-10 の第 2 巡、下の
  [フロントエンド設計](#フロントエンド設計) 節の「決着済みの判断」/ [[component-class-vocabulary]])。
  `padding` の上書き約 50 箇所は 3 段階が drift したのではなく最初から場当たりで、
  段階を決めて当てるとボタン約 50 個を目視でしか検証できない。
  ビューア 28 個のアイコンボタンはダーク固定の段階移行と同時にやるべき。
  2026-09-12 の監査が同じ提案を再掲したが、判断は理由ごと有効と再確認した
- **共有クラス語彙の趣旨 (形 = コンポーネントの同一性) に当てはまる塊だけ**を処理する方針
- `flex: 1` のような **1 プロパティの繰り返しはクラス化しない**。
  ユーティリティクラス層の新設になり、現行の設計判断と別物になる
- **Prettier / `max-len` の導入も採らない**。どちらも未導入で (確認済み)、今から入れると
  フロント全体が再フォーマットされ `git blame` が潰れる

- 方向: 残りはビューアのダーク固定を解除する段階移行 (33) と同時に片付ける。
  長さそのものを目的に着手しない。

---

## フロントエンド設計

**未実装のもの**と、**意図的に見送った判断とその理由** (再監査で蒸し返さないため)。

**到達点 (2026-09-14 実測)**: `pnpm lint` **0 error / 257 warning** (全て `no-explicit-any`、
baseline 55 ファイル内) ・ `pnpm test` **24 ファイル** (2026-09-13 時点で 375 ケース全パス。
vitest はコンテナ内でしか回せないので今回はファイル数のみ再測) ・ 外部 CDN 実行時依存 0
(`src/` に `cdn.*` / `unpkg` / `esm.sh` の参照 0 件。EmulatorJS だけは 2026-09-13 まで実行時に
`cdn.emulatorjs.org` を読んでいた。`public/emulator.html` を vendoring 済みの
`public/emulatorjs/` に向け、ライブラリ自身が持つ CDN 経路 2 つも `fetch` /
`XMLHttpRequest.open` の差し替えで同ファイルから遮断した) ・
`/api/` リテラル / `axios` 直 import / 生 `fetch` 0 (ESLint で禁止) ・
未定義トークン参照 / 未定義 `className` / 潰れたホバー 0 (テストで固定) ・
`style={{` **3,596** 対 `className=` **737** ・ 3,000 行超のコンポーネントは 0 (上の 28)。

**退行を止めている機構 (消さないこと)** — 新しい指摘を入れるときは、まずこの表のどれかで
機械的に捕まえられないかを見る (全ファイル 2026-09-14 に存在を確認):

| 機構 | 守っている不変条件 |
|---|---|
| `theme/__tests__/tokens.test.ts` | 全 `var(--x)` に書き手がいる / 両テーマが同じ集合を宣言 / 宣言した色は必ず参照される / 二重宣言なし / `--z-*` に同値なし・宣言順が昇順 |
| `theme/__tests__/contrast.test.ts` | 文字と背景のトークン組み合わせのコントラスト (両テーマ、半透明は下地に合成して計算) |
| `theme/__tests__/styleConventions.test.ts` | インラインがクラスの `:hover` を潰していない / `className` に定義がある / パーサ健全性 (JSX を TS のパーサで読む。正規表現版は「該当 0 件」と偽報告した) |
| `locales/__tests__/translationKeys.test.ts` | 静的キーの en/ja 存在と両 catalog の一致 (現在 1,878 キー、差分 0) |
| `Viewers/__tests__/registry.test.ts` | 拡張子索引が旧来の線形走査と全既知拡張子で一致 (宣言漏れの検出) |
| `config/__tests__/externalServices.test.ts` | `FS_EXTERNAL_SERVICES` の正規化: `services` 無し (旧設定 / バックエンド既定) は全 on、明示 `false` だけ off、master off が常に勝つ。外部送信の宛先はこの 1 モジュールに集約 (設定画面の「外部送信が発生する機能」と `MediaInfoSheet` の OSM 埋め込みも同じスイッチ) |
| `Viewers/__tests__/iframeSandbox.test.ts` | 全 `<iframe>` に `sandbox` があるか、直前行に `no-sandbox:` の理由がある / 理由付き 5 ファイルを明示列挙 (PDF 3: Chrome は sandbox 属性のある frame で内蔵ビューアを起動しない — Chrome 139 で実測 / Collabora / scratch-gui) / 両方付きは不許可 |
| `utils/__tests__/fileExtensions.test.ts` | 拡張子表の重複・大文字混じり・ビューア間の競合一覧 (インラインスナップショット) |
| `preview-runtime/__tests__/reactEntry.test.ts` | 自己ホスト React エントリの re-export 列挙漏れ |
| `eslint.config.js` | `/api/` リテラル禁止 / `axios` 直 import 禁止 / 生 `fetch` 禁止 (`src/lib/api/**` のみ除外) / `react-hooks` 3 ルールと Unused eslint-disable は `error` / `react-refresh/only-export-components` は `error` (context は `<Name>Context.ts` + `<Name>Provider.tsx` に分ける) / `no-explicit-any` は `eslint.any-baseline.json` (55 ファイル) の**外**で `error` — 締めるときは baseline から消す、足すのは禁止 |

**決着済みの判断 (蒸し返さない)**:

- **`style={{}}` 3,596 箇所の全面 CSS 化と寸法トークン (`--radius-*` / `--font-size-*`) は採らない**。
  「インラインでは表現できない」機能的な理由がある部分 (ホバー・フォーカス・モーダル外枠) は
  片付いており、残りはレイアウト値で、CSS へ移す利得が小さいわりに全画面の再検証が要る。
  **トークンだけ先に足すのも採らない** — `--space-*` は 6 個宣言して 7 回しか使われず
  (全部ユーティリティクラス内、`--space-xl` / `--space-2xl` は 0 回。2026-09-14 実測)
  使われないトークンが増えるだけ。
  `NestedModalShell` 化で減ったのは 55 箇所、`.viewer-status` 集約で 9 箇所と「自然に減る分」は小さい。
  共有クラス語彙の趣旨 (形 = コンポーネントの同一性) に当てはまる塊だけを処理する (上の 10)。
- **`ui-primary-action` / `ui-secondary-action` の `padding` 上書き約 50 箇所の一括吸収は採らない**。
  値は 23〜25 種に散っていて 3 段階が drift したのではなく最初から場当たり。sm/md/lg を当てるのは
  約 50 個のボタンを目視でしか検証できない変更。背景が状態を表す呼び出し側には
  `.ui-secondary-action` の `--action-bg` の継ぎ目がある ([[component-class-vocabulary]])。
- **`index.css` の自作ユーティリティ 23 クラス (計 95 回使用) の存廃は上の判断に従う**。
  先に消すと移行先が無いままインラインが増える。使用 0 の 6 クラスは削除済み。
- **z-index の局所値 (0〜130、`ExplorerToolbar` のドロップダウン 1000、`Sidebar` ユーザーメニュー
  1100、ドラッグゴースト 1200、モバイル詳細シート 2000) はトークン化しない**。同じ stacking
  context 内の前後関係でグローバルな層ではない。`#root` が `position: fixed` なのでアプリ全体が
  1 つの stacking context で、`document.body` へのポータル (ビューア / モーダル / `FileContextMenu`)
  は番号に関係なく常に上。ドロワー帯は `--z-floating-toolbar` 800 / `--z-drawer-backdrop` 900 /
  `--z-drawer` 950 (`--z-viewer` 1000 の下)。`.animate-fade` に `forwards` を戻さないこと —
  `to` の `translateY(0)` が残ると containing block になり fixed 子が箱に閉じ込められる
  ([[z-index-bands-and-containing-blocks]])。ESLint で数値 `zIndex` を一律禁止すると正当な用法まで巻き込む。
- **固定色のまま残すもの** (ユーザーコンテンツの上に乗るため、テーマに追従させてはいけない):
  `Dashboard/StorageTreemap.tsx` (彩度の高い矩形の上のラベル) / `Sidebar/SidebarPreview.tsx`
  (メディアサムネの上の再生アイコン) / `Photos/PhotoMap.tsx`・`MapAreaPicker.tsx` (地図タイルを
  filter で暗くした自己完結スキン) / `FileExplorer/utils/ocrRegions.ts` (スキャン画像の上の OCR
  領域配色) / `.file-grid-media-badge` / `.file-list-swipe-delete`。`--text-on-accent` と `--*-solid`
  は**両テーマで白文字が乗る前提**の値 (既存ユーザー = ダーク固定で使ってきた全員の見た目を
  変えずに light を足すため)。
- **実ブラウザでホバーを測るときは `CSS.forcePseudoState` を使わない** — `getComputedStyle` に
  反映されず、死んでいるホバーも生きているように見える。`Input.dispatchMouseEvent` で実際に
  ポインタを動かす。プローブは 1 つずつ表示 (`.modal-backdrop` がマウスを奪う)、隠す →
  `scrollIntoView` → 測るの順、実行ごとにランダムポート + 使い捨てプロファイル、テーマ切替後は
  500ms 待つ ([[video-player-gestures-and-cdp-harness]])。
- **フロントのコード分割は適切** — `React.lazy` / `lazy()` の呼び出しは **146 箇所**
  (2026-09-14 実測)。最大の `capstone.min` 5.1MB も遅延ロードされている。

## [-] ⏸ 33. ビューア 89 ファイルのダーク固定 (段階移行の途中)

> ⏸ 2026-09-13: ビューアごとの目視 (CDP) 確認を伴う段階移行で、1 ビューアずつ別タスクとして進める。

ビューア内の色リテラル約 1,450 箇所 (hex 928 + `rgb(a)` 519。2026-09-14 実測) はもともと全部ダーク前提。
`data-theme` は `:root` 限定にせず**任意の深さでマッチ**するので、
[`FullPreviewOverlay.tsx:1511`](../../apps/frontend-web/src/components/FileExplorer/FullPreviewOverlay.tsx#L1511)
と [`:1711`](../../apps/frontend-web/src/components/FileExplorer/FullPreviewOverlay.tsx#L1711) の
コンテナに `data-theme="dark"` を付けるだけで部分木のトークンがダーク側に再解決され、light でも
破綻しない。写真 / 動画 / 3D / コードのキャンバスがダークなのは Google Photos や VS Code と同じ慣習。

- 手順: ビューアを 1 つトークン化 → そのビューアが `data-theme="dark"` の外に出せるか確認、を繰り返す。
  全ビューアが移行し終わった時点で `FullPreviewOverlay` の 2 箇所の属性を外す。
- **移行と同時にやる残件** (今切り離すともう一度触ることになる):
  - 正方形アイコンボタン残 18〜28 箇所 (数え方で変わる。寸法 18〜56px・角丸 4/6/8/50%/999px)。
    テーマ移行済みのクローム部分だけ `.ui-icon-button--framed` / `--round` に寄せてある
  - レンジスライダーの `outline: 'none'` — [`MMDPreview.tsx:550`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/MMDPreview.tsx#L550) /
    [`VerticalResetSlider.tsx:46`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Audio/VerticalResetSlider.tsx#L46) /
    [`MidiDAWPlayer.tsx:1855`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Audio/MidiDAWPlayer.tsx#L1855)
    (`::-webkit-slider-thumb` まで書く必要がある)
  - ダーク固定由来の `#1e1e2e` 直書きが 31 箇所残り (着手前 55)
  - ホバー反応が無い `<button>` (全 412 個のうち大半がダーク固定ビューア内)
  - 上の 10 の 140 桁超の行 (長い行の 67% が `style={{`)

## [-] ⏸ 34. パレット: dark の `--accent-solid` が白文字で 4.19:1

> ⏸ 2026-09-13: 本文どおり「単独では動かさない」。パレット全体の見直し時に扱う。

dark の `--accent-solid` (#6366f1) は `--on-solid` の白文字で **4.19:1** (4.5 未満)。色を変えると
既存ユーザーのボタンの見た目が変わるため、**下げずに実測値を閾値として `contrast.test.ts` に
記録**してある (該当ペアの `min: 4`)。

- 方向: パレット全体の見直しとして扱う。単独では動かさない。

## [-] ⏸ 35. 実機で見ていないフロントの修正

> ⏸ 2026-09-13: 本番は authentik SSO の後ろでヘッドレスからログインできず、この環境からは実施不能。
> 実インスタンスで確認できる人の作業。

型・lint・テスト・`pnpm build` (LXD コンテナ内)・headless Chrome での部分検証までは通っているが、
実インスタンスで描画を見ていない。本番は authentik SSO の後ろにあり、ヘッドレスからログイン
できないため、コンポーネント単体を esbuild で iife バンドルして CDP で見る方式を採っている。

- [ ] 共有リンクでの 13 ビューアの実機動作 (psd / xcf / xbm / xpm / netpbm / dds / tga / torrent /
      url / x3d / sqlite / mmd / font)。特に **mmd は共有時にサブディレクトリのテクスチャを解決
      できない** (share の children 一覧は inode を返さず、ディレクトリに uuid も無いため再帰不可)。
      **共有フォルダ直下のテクスチャのみ解決する縮退動作**にしてある
- [ ] 共有リンクでの `.ipynb` (`useFileUrls()` 経由に修正済み)
- [ ] light テーマの実描画: サイドバー / ダッシュボード / 写真ビュー / AIChat。モーダル・ボタン・
      ステータス配色・外観セクション・トークン一覧は CDP で両テーマ確認済み
- [ ] z-index 修正 (commit `eb8d514`) のモバイル幅での確認: 写真ビューで選択ツールバーを出した
      状態でドロワーを開き、ツールバーがスクリムの下に沈むこと / エクスプローラのモバイル詳細
      シートが画面全体を覆うこと / ドラッグゴーストが指の位置に出ること。合成ページでの
      `document.elementFromPoint` 確認までは済み、実インスタンスは未確認
- [ ] react-hooks 修正 (commit `06de005`、37 ファイル) のブラウザでの実行時確認。
      lint / tsc / vitest と 2 視点の反証レビューまでで、実際に開いて動かしてはいない。
      特に `PrivateAppShell` の photos タブ無効時の URL 修復 (戻るボタンで `/photos` に来る経路)

---

## リポジトリ

## [-] ⏸ 11. `.git` が 410MB のまま (履歴の書き換えが未実施)

> ⏸ 2026-09-13: 破壊的操作で全 clone の再取得が要るため**ユーザーの実行判断待ち**。手順は
> [`scripts/git-history-prune.sh`](../../scripts/git-history-prune.sh) に固めた (`analyze` は読み取り専用、`execute <dir>` は
> 新規 clone 上で `git filter-repo` を走らせ push はしない)。`analyze` の実測: emulatorjs 294.6MB / ruffle 27.7MB /
> viwer/dist 8.8MB / EXIF.gif 22.1MB、履歴の blob 合計 519MB のうち 353MB が落ちる。

emulatorjs (295MB / 227 ファイル) と ruffle (28MB / 5 ファイル) を
[`scripts/web-assets-dist.sh`](../../scripts/web-assets-dist.sh) の GitHub Releases 配布へ移し、
`viwer/dist/` の生成 HTML 9.2MB と `EXIF.gif` 17MB も処理した結果、
**追跡サイズは 441.5MB → 94.6MB** になった (2026-09-14 実測: `git ls-tree -r -l HEAD`)。
ただし `.git` 自体は **410MB**で、これらは履歴に残っている。新規クローンは今もその全量を引く。

- 影響: 実害はクローン時間とディスクのみ。動作には影響しない
- 方向: `git filter-repo` で `apps/frontend-web/public/emulatorjs/`、
  `apps/frontend-web/public/libs/ruffle/`、`viwer/dist/`、`docs/assets/EXIF.gif` の
  旧 blob を落とす。**全 clone の再取得が必要**になる破壊的操作なので、
  他マシン (192.168.5.4 の Pascal 機など) での作業が無いタイミングを選ぶこと
- 前提: 配布物の往復は検証済み (実ディレクトリを退避 → `ensure` で再取得 →
  `diff -rq` が `.dist-release` マーカー以外完全一致)。リリースタグは `web-assets-20260912`

---

## 実機確認が残っている修正

09-06 で修正したが動作を実機で見ていないもの。コードの問題ではなく**確認作業**。

- [ ] **5-8** WOPI ハンドラの共有 (`share_`) 経路 — パスワード付き共有を Collabora で開く / 長時間編集の保存
- [ ] **7-1** X3D プレビューの iframe sandbox 化 — 外部テクスチャ付き X3D で表示確認
- [ ] **8-4** systemd ハードニング — 次回 `async-setup.sh` 実行後にサービス起動を確認
- [ ] **5-5** セッション Cookie の期限・世代 — デプロイ直後の全員再ログインを確認
- [ ] **ミラー同期** — 2 プール 1 グループの構成で FUSE 越しに `cp` し、両プールに同じ実体が
      できること / 片方を消しても読めること。ユニットテスト (`rebuild_worker`) は実ファイルで
      同期関数を確認済みだが、実マウントでのイベント発火は見ていない
- 運用メモ: 新しい秘密 `FS_SHARE_COOKIE_SECRET` は次回セットアップで自動生成される。
  それまでは共有 / 公開ページのパスワード Cookie がバックエンド再起動で失効する (WARN ログで通知)。

---

## 仕様として確定した制限 (問題としては扱わない)

- `RENAME_EXCHANGE` / `RENAME_WHITEOUT` は `EINVAL`。
- `setlk(F_OFD_SETLKW)` はヘルパースレッドで待つ。待機中に呼び出し側が死んでも、ロックが
  空くまでスレッドは残る (取得後すぐ解放される)。
- FUSE 監査キュー (65536 件) が溢れた分はドロップして計数・警告する。
- FUSE 書き込み中のサイズは 1 秒間隔でしか inode 行に反映されない (getattr / lookup /
  flush / fsync / release では強制反映)。Web の一覧表示だけ最大 1 秒遅れる。
- ディレクトリ移動・同名移動では RAG を再インデックスしない (`rag_repath` で名前とパスだけ直す)。

### VFS の回帰確認 (dev、修正前は 100% 失敗 / 22 回目で EIO だったもの)

```bash
cd /mnt/rag && rm -rf _t && mkdir _t && cd _t && git init -q repo \
  && (cd repo && touch a && git add . && git -c user.email=t@t -c user.name=t commit -qm i) \
  && git clone -q /mnt/rag/_t/repo c1 && echo "clone OK"
python3 - <<'PY'
import os, time
lat = []; eio = 0
for i in range(300):
    p = f"f{i}"; open(p, "wb").write(b"x")
    t = time.perf_counter()
    try: os.unlink(p)
    except OSError: eio += 1; continue
    lat.append((time.perf_counter() - t) * 1000)
lat.sort(); print(f"eio={eio} p99={lat[int(len(lat)*0.99)-1]:.2f}ms")
PY
cd / && rm -rf /mnt/rag/_t
```

---

## 問題ではないと判断したもの

読んで確認したうえで、指摘しないもの。

- **i18n の `t('key', '日本語')` 形式 181 箇所** — 全キーが `translation.json` に存在し、
  `translationKeys.test.ts` が守っている。インラインのデフォルトは到達しない。
- **ai-worker のブロッキング処理** — `asyncio.to_thread` で正しくオフロードされている。
- **`stores/db.rs` の writer 設計** — `BEGIN IMMEDIATE` 統一と `WRITER_BUSY_TIMEOUT` (500ms) の
  根拠がコメントで明示されていて、判断が追える。
- **スキーマ設計そのもの** — `dir_entries` 単一正・`inode_paths` / `inode_visibility` の
  マテリアライズは筋がよい。
- **`public/emulatorjs` 296MB など** — git 管理外で GitHub Releases 配布
  (`scripts/web-assets-dist.sh`)。意図どおり。

---

## 着手順の提案

1. **[W-3 の残り] 共有経路 3 箇所** — `SharePhotoScope` (ディレクトリ前置 / アルバム ID 集合) を
   SQL 条件に落とす変換を作れば、残りは済んだ 5 経路と同じ形になる。
2. **[W-2] 再帰サイズの扱いを決める** — 設計判断が要るので、方針 (遅延 API / 集計テーブル) を先に決める。
   W-12 の対応でディスク使用量 API は深さ上限 + single-flight になったが、
   **キャッシュが切れたときの全走査そのものは残っている**ので、集計テーブルを選ぶならここも一緒に直る。
3. **[4] writer 待ちの実測** — W-6 が片付いて `database.writer_wait` から読み取り由来の
   取得が消えたので、写真の大量スキャンと FUSE 書き込みを重ねた計測ができる状態になった。
4. **[W-1 の残り] inode の LRU キャッシュか、カーネルキャッシュの能動的無効化** —
   前者は全書き込み経路の無効化漏れ、後者は `inval_entry` のデッドロックが論点で、
   どちらも実マウントでの検証が前提。
5. **[W-17] `get_children` の二重実装とページング** — 可視性フィルタと `inode_for_response` を
   含むロジックが通常版とストリーム版で二重に書かれており、片方だけ直すと挙動が割れる。
6. **[W-4] gdrive の async 化** — 影響範囲が広い。gdrive バックエンドを実運用する予定の有無で優先度が変わる。

CI は既にあるので ([ci.yml](../../.github/workflows/ci.yml))、上の作業はそのまま
`cargo test` / `pnpm test` / registry 検査に載る。
