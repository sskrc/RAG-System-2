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
| [セキュリティ](#セキュリティ) | [17](#-17-フロントの推移依存に残る既知脆弱性-b-11--8-3) |
| [AI / RAG](#ai--rag) | [8](#-8-既定値・しきい値の調整余地-モデル--score_threshold) |
| [バックエンド構造](#バックエンド構造) | [W-19](#-w-19-branding__root_backup-の処分-判断が要る) ・ [W-21](#-w-21-細かいもの) ・ [W-22](#w-22-rag-ワーカーの毎周の-claim) ・ [W-24](#w-24-fsevent-fan-out-の-dispatcher-化) ・ [W-27](#w-27-暗号化された-zip-は一覧ごと失敗する) |
| [フロントエンド構造](#フロントエンド構造) | [28](#-28-巨大コンポーネントの残り-3-11) ・ [10](#--⏸-10-140-桁超の行が-1345-行-インラインスタイル由来) ・ [37](#37-dev-の-tmp-に-vite-の-ssr-キャッシュが残る) |
| [フロントエンド設計](#フロントエンド設計) | [33](#--⏸-33-ビューアの長い行-140-桁超-474-行) ・ [W-26](#w-26-入れ子のスクロール領域は従来型スクロールバーのまま) ・ [35](#-35-実機で見ていないフロントの修正) |

★ = 影響が大きいもの。

## 対象と規模 (2026-09-15 実測)

| | |
| --- | --- |
| `apps/backend-rs` | Rust 143 ファイル / 84,285 行 |
| `apps/frontend-web` | TS/TSX 94,805 行 |
| `apps/ai-worker` | Python 4,043 行 (うちテスト 1,166 行) |
| `async-setup.sh` | 3,801 行 / 設定 251 項目 |
| テスト | Rust 287 関数 / フロント 30 ファイル / CI あり ([ci.yml](../../../../.github/workflows/ci.yml)) |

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
  `fuser` 0.14 には [`Notifier`](../../../../apps/backend-rs/src/main.rs#L746) があり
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
- **2026-09-29 (監査の PA-132)**: 認証ありの構成では、ACL で `*` に Read の無い inode を
  TTL 0 で返すようになった (カーネルのキャッシュは全ユーザー共有で、他人の名前を当てると
  存在・大きさ・時刻が見えたため)。dev の実測で、非公開のファイル 500 件の lstat は
  約 26 ms → 約 120 ms (1 回目)、約 2 ms → 約 115 ms (続けてもう 1 回) になる。
  上の LRU キャッシュが入れば、この問い合わせの分も安くなる。無認証の構成と
  `FS_ATTR_CACHE_PRIVATE=true` では今までどおり TTL の間キャッシュする。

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
- **監査の段 10 の前の基準 (2026-09-29、共有 dev)**: 下の「VFS の回帰確認」の unlink ループ (300 回) を 3 回。
  共有 dev では写真の全再索引を回せない (共有の DB に大量に書く) ので、重い書き手が無いときの数字。
  unlink は p50 0.83〜0.88 ms・p99 5.99〜6.67 ms・最大 10.5 ms、EIO 0。
  `writer_wait` は 3 回の間に取得 23,914 回・待ちの合計 2,633 ms (1 回平均 0.11 ms)・最大 7 ms・p99 2 ms 以下。
  作って書いて消す 1 組で writer を 26 回ほど取っている。
- **段 10 の後 (2026-09-30、同じ条件)**: unlink は p50 0.81〜0.85 ms・p99 6.02〜7.20 ms・最大 9.1 ms、EIO 0。
  `writer_wait` は 3 回の間に取得 23,845 回・合計 2,614 ms (1 回平均 0.11 ms)・p99 2 ms 以下・最大 32 ms (1 回だけ)。
  基準と変わらない。段 10 で reader / spawn_blocking に移した読み取り (queue_status・メディアの検索など) は、
  重い書き手の無いこの条件では数字に出ない。残る問いは写真の全再索引を重ねたときで、使い捨ての dev が要る。

## W-4. Google Drive バックエンドがブロッキング HTTP を async ハンドラから叩く

**場所** [storage/google_drive_backend.rs:6](../../../../apps/backend-rs/src/storage/google_drive_backend.rs#L6)
(`use reqwest::blocking::Client;`) / [:714-723](../../../../apps/backend-rs/src/storage/google_drive_backend.rs#L714-L723)

`MetadataStore` トレイトは全同期。`GoogleDriveBackend` はそれを実装し、
[main.rs:476-](../../../../apps/backend-rs/src/main.rs#L476) で `RoutingMetadataStore` の backend list に入る
= **`state.metadata` の一部になる**。

一方 API の 291 個の `async fn` ハンドラはストアを同期呼び出ししている
(`state.metadata.` / `state.photo_store.` の呼び出しは 246 箇所、うち `spawn_blocking` は 13)。
つまり gdrive 配下の inode に対する `lookup` / `readdir` / `get_inode` は、
**tokio のワーカースレッド上で同期の Google Drive API 往復をそのまま待つ**。

タイムアウトは `connect_timeout` 10 秒 / `timeout` **120 秒**。
`tokio::runtime::Runtime::new()` ([main.rs:642](../../../../apps/backend-rs/src/main.rs#L642)) は
ワーカー数 = CPU コア数なので、4 コア機なら **Drive が詰まった 4 リクエストでランタイム全停止**する。

- 方向: `reqwest` の `blocking` feature を落とし、gdrive クライアントを async にして
  バックエンド境界を `async_trait` にする。移行が重いなら、少なくとも gdrive に触れうる
  ハンドラを `spawn_blocking` に包み、`timeout` を 120 秒から現実的な値に下げる。
- 参考: `blocking` feature を必要としているのはこの 1 ファイルだけ (2 箇所)。

---

## セキュリティ

`audit-2026-09-06.md` / `audit-2026-09-07.md` → `audit-remaining-2026-09-10.md` の系譜。
項目番号の括弧内は元レポートの番号 (`B-n` = 09-07 の新規発見、それ以外 = 09-06)。

## [~] 17. フロントの推移依存に残る既知脆弱性 (B-11 / 8-3)

重要度: 低。Rust 側は `cargo audit` を導入して修正版のある脆弱性を 0 件にしてあり、
CI のジョブは失敗扱い (新規混入を止める)。

2026-09-29: Monaco は `@monaco-editor/loader` の既定で `cdn.jsdelivr.net` から読まれていた (エディタを開くたびに十数本の要求。
開いたファイルの種類が第三者に届き、インターネットの無い環境では開けず、y-monaco が import するこのビルドの Monaco と 2 つ動いていた)。
`lib/monacoLoader.ts` で `loader.config({ monaco })` とワーカーを Vite の `?worker` にして、このビルドから読むようにした。
これで monaco-editor の版はこのリポジトリが決めるので、下の dompurify は monaco-editor を上げれば追える。

**残り**: `pnpm audit --prod` が critical 1 / high 50 / moderate 42 / low 7 (2026-09-13 実測)。
実行時依存の直接更新 (axios / js-yaml / mermaid) は済んでいて、残りは
monaco-editor → dompurify、webtorrent → ws / engine.io といった**推移依存**なので、
親パッケージが上がるまで下がらない。

- 方向: 親パッケージの更新を待つか、`pnpm.overrides` で個別に上書きして動作確認する。
  後者はビューア (Monaco / WebTorrent) の実機確認とセットでないと判断できない。
  CI の pnpm audit ジョブは当面 `continue-on-error: true` のまま
  ([ci.yml:120-123](../../../../.github/workflows/ci.yml#L120-L123))。

---

## AI / RAG

## [~] 8. 既定値・しきい値の調整余地 (モデル / score_threshold)

**残り (実機材と実データでの判断が要る)**:

- ✅ (2026-09-21) ビジョン既定は `llava:7b` をやめ、チャット既定と同じ `gemma4:e4b` 1 行にした
  (日本語も画像も 1 モデルで足りる。`vision-model-fallback-2026-09-21.md`)。
  残るのは既定値の文字列が
  [`common/app_config.rs`](../../../../apps/backend-rs/src/common/app_config.rs)、
  [`bootstrap/setup.rs`](../../../../apps/backend-rs/src/bootstrap/setup.rs)、
  [`frontend-web/src/types/config.ts`](../../../../apps/frontend-web/src/types/config.ts)、
  `async-setup.sh` の 4 箇所に複製されていること。1 箇所にまとめる手は入れていない。
- Qdrant に `score_threshold` が無く常に `limit` 件返る (`grep -rn score_threshold` が 0 件)。
  加点 ([`"filename" => 0.18` など](../../../../apps/backend-rs/src/ai_chat/rag_search.rs#L1103)) は
  手調整の定数で dense_score 0〜1 の中では大きい。閾値と軽量 cross-encoder リランカの検討余地。
  実データで効果を測らないと閾値は決められない。

---

## バックエンド構造

## [~] W-19. `branding.__root_backup/` の処分 (判断が要る)

CWD フォールバックの方は解消済み ([`config_store::system_config_db_path`](../../../../apps/backend-rs/src/stores/config_store.rs))。
`FS_SYSTEM_CONFIG_DB` も `RAG_DATA_DIR` も無いときは `$XDG_DATA_HOME/rag-system/system/`
(無ければ `~/.local/share/...`) に置く。既に CWD に `system_config.db` がある dev 環境は
そのまま使い続ける (WARN を出す) ので、設定を失う移行にはならない。
回帰テストは `stores::config_store::tests` の 2 本。

**残り**: `apps/backend-rs/branding.__root_backup/` (root 所有 755)。

**当初の記述は誤りだった** — 中身は git 追跡下の `apps/backend-rs/branding/` と同じではない。
ファイル名は同じ 9 個だが**中身は別物で、2026-07-25 時点の古いロゴ**である
(追跡下の方は 07-30 のコミット `5262e5f` "make logo"。例: `icon-512x512.png` が 59,102 バイト
対 156,639 バイト)。つまり単なる重複コピーではなく**世代の違う成果物**なので、
捨ててよいかはユーザー判断。

- 捨ててよいなら: `sudo rm -rf apps/backend-rs/branding.__root_backup`
- 残すなら: 作業ツリー外へ退避する (`sudo mv` で構わない)。ディレクトリ自体が root 所有なので
  どちらにせよ `sudo` が要る

## [~] W-21. 細かいもの

clippy の警告は 2026-09-29 に 0 件にし、CI の clippy (`--all-targets -D warnings`) を失敗扱いにした。
わざと切っている lint (`too_many_arguments`・`result_large_err`) は Cargo.toml の `[lints.clippy]` に理由付きで書いてある。

**残り**: **`unwrap()` 785 / `expect()` 97** (2026-09-15 実測)。`lock().unwrap()` は 0 なので、
ロック取得起因のパニックは無い。残りは大半が `Mutex` 以外。数だけを減らす作業はせず、
監査の PA-28 (VirtualFS の unwrap を洗う) で、要求の経路にあるものから直す。

## W-22. RAG ワーカーの毎周の claim

2026-09-19 の効率化 ([prs](../../prs/efficiency-fixes-2026-09-19.md) 段 4) でアイドル時の writer トランザクションは 351/分 → 96/分 になった。
その後、アイドル時は delete / repath / index の 3 キューを **1 回の長ポーリング (20 秒)** で待つようになった
([rag_index_worker/mod.rs](../../../../apps/backend-rs/src/workers/rag_index_worker/mod.rs) の末尾。W-21 の頃の修正)。
残っているのは、1 周ごとに delete / repath / index を 1 回ずつと、モデルの 3 キュー (ollama / yomitoku / whisper) を
`dispatch_stages` が 1 回ずつ claim すること。96/分 は長ポーリングの前の数字なので、今の値は測り直していない (2026-09-29)。
モデルの 3 キューも長ポーリングに入れるなら、ステージ主導バッチ (1 モデルずつ) の意味論を崩さない設計が要る。

## W-24. FsEvent fan-out の dispatcher 化

`FileCreated` 1 件に対し 7 本以上の受け手がそれぞれ `get_inode` (W-1 の 3 クエリ) を呼び、`get_full_path` 2 回・audit INSERT 2 回が
実作業の前に起きる (効率監査 B-3)。受信ループのブロッキングと Lagged は 2026-09-19 に解消済み (mpsc 退避)。
残りは「inode を 1 回解決して `Arc<Inode>` 付きのイベントを配る dispatcher」への再設計で、全ワーカーの購読を書き換えるため見送った。

## W-27. 暗号化された ZIP は一覧ごと失敗する

2026-09-29 の W-23 (zip の `aes-crypto` を外す) の確認で見つけた。

ZIP の一覧 ([api/files.rs](../../../../apps/backend-rs/src/api/files.rs) の `archive/list`) と
ROM の判定 (`detect_rom_from_zip_path`) は、エントリごとに `archive.by_index(i)?` を呼ぶ。
`by_index` は暗号化されたエントリで `Password required to decrypt file` を返すので、
**1 つでも暗号化されたエントリがあると、名前と大きさの一覧も含めて全体がエラーになる**。
AES でも ZipCrypto でも同じ (7z と zip -P で作った ZIP で確かめた。`aes-crypto` の有無でも変わらない)。
名前・大きさ・日時は中央ディレクトリにあるので、`by_index_raw` なら復号せずに読める。

- 方向: 一覧と ROM の判定は `by_index_raw` にし、暗号化されたエントリは印を付けて返す (中身は開けないと出す)。
  取り出し (`archive/extract`) は今のまま断るが、「パスワードが要る」と分かる文言にする。

---


## フロントエンド構造

## [~] 28. 巨大コンポーネントの残り (3-11)

**3,000 行超が 1 つ戻った**: `AIChat.tsx` が 2,875 行 (2026-09-14) → 3,923 行 (2026-09-29)。
複数の会話・承認待ちの DB 化・再アタッチ・ストリーミングの作業で、状態も 12 → 21 に増えた。
監査の段 14 の「ターンコントローラ」(1 ターン分の状態を 1 つにまとめる) を切り出すのと同じ作業で分ける
(research-open-backlog-2026-09-29.md の段 D)。

| ファイル | 行数 | useState | useRef |
| --- | --- | --- | --- |
| [`AIChat.tsx`](../../../../apps/frontend-web/src/components/AIChat/AIChat.tsx) | 3,923 | 21 | 25 |
| [`FileExplorer.tsx`](../../../../apps/frontend-web/src/components/FileExplorer/FileExplorer.tsx) | 2,807 | 38 | 39 |
| [`PeopleWorkspace.tsx`](../../../../apps/frontend-web/src/components/Photos/PeopleWorkspace.tsx) | 2,560 | 25 | 3 |
| [`FullPreviewOverlay.tsx`](../../../../apps/frontend-web/src/components/FileExplorer/FullPreviewOverlay.tsx) | 2,062 | 20 | 24 |
| [`PhotoExplorer.tsx`](../../../../apps/frontend-web/src/components/Photos/PhotoExplorer.tsx) | 1,988 | 33 | 13 |

(2026-09-29 実測。`useState` / `useRef` は `grep -oE '\buseState[<(]'` で数えた実呼び出し数。
下の `PhotoExplorer.tsx` のクラスタ分けは 2026-09-13〜15 の数え方のまま。)

### `PhotoExplorer.tsx` に残るクラスタ (2026-09-13 に 44 useState / 14 useRef を全件分類)

ギャラリー拡大 (`utils/useGalleryZoom.ts`) と絞り込み (`PhotoFilterBar.tsx`) は切り出し済み。
残りを結合の少ない順に並べたもの:

| クラスタ | 状態 | 規模 | 他クラスタへの依存 |
| --- | --- | --- | --- |
| ライトボックス | `detail` / `previewAsset` / `previewItems` / `regeneratingPreviewIds` (+ 履歴 ref 3) | 約 370 行 | popstate 復元 effect が people / nav と深く絡む |
| 人物・顔 | `people` / `clusters` / `personAssets` / `activePersonId` / `activeClusterId` / `personNameDraft` / `personNameSaving` / `personMerge*` ほか (13) | 約 500 行 | nav / selection / lightbox / assets |
| 資産読み込み + ページング | `assets` / `assetTotalCount` / `loading` / `loadingMoreAssets` / `hasMoreAssets` (+ ref 5) | 約 140 行 | 絞り込みのペイロード生成と一体で、分けると往復が増える |
| SSE (`handlePhotoEvents`) | ref 2 | 約 175 行 | assets / people / lightbox / similar / filters / nav の**全部**。依存配列 15。切らない |
| 選択 | `photoSelectionMode` / `selectedPhotoIds` | — | ジェスチャ層は `usePhotoMultiSelect.ts` へ出してあり、残るのは store だけ |
| `error` | 1 本 | — | 書き込み 19 箇所の共通シンク。単独では切れない |

- **重複削除は切り出し済み** (2026-09-15、`utils/useDuplicateDelete.ts`)。1,949 行 / 34 useState →
  1,910 行 / 31。削除対象の決定と類似グループの刈り込みは純関数
  (`duplicateDeletionTargets` / `pruneDeletedFromGroups`) にしてテスト 7 件を付けてある。
- 次の 1 手は無い、というのが現状の判断。**人物・顔** (12 状態 / 約 500 行) は
  nav・ライトボックス・資産読み込みと相互に呼び合うので、「人物詳細を別ビューにする」
  再設計を伴わないと、切っても親子の往復が増えるだけになる。
  1,910 行 / 31 useState は「クラスタ分割で減らせる分は出し切った」水準と見ている
  (残る 31 の内訳: 人物・顔 12 / 資産とページング 5 / ライトボックス 4 / 選択 3 /
  絞り込みの親側 3 / タブとナビ 2 / `similarGroups` と `error` 2)。
- `FileExplorer.tsx` 側は塊を出し切ったので、次に切るなら
  プレビュー / アップロード / URL 履歴のいずれかを改めて分析してから。

## 37. dev の /tmp に vite の ssr キャッシュが残る

rag-system-dev の `/tmp` (tmpfs = RAM) に、`/tmp/<21 文字の乱数>/ssr/<sha1>` の形のディレクトリが 143 個、計 280MB 残っている
(2026-09-25 11:45 〜 2026-09-29 14:46 に root が作ったもの)。名前の形から vite / vitest のサーバー側の変換キャッシュと見ているが、
どのコマンドが作ったかはまだ確かめていない。同じ `/tmp` に溜まっていたテストの一時 DB (11GB) は PA-318 で直した。

- 検証: フロントのテスト (`pnpm test`) を 1 回回す前後で `/tmp/*/ssr` の数を比べ、増えるならそのランナーの一時ディレクトリの設定を見る。

## [-] ⏸ 10. 140 桁超の行が 1,345 行 (インラインスタイル由来)

> ⏸ 2026-09-13: 本文どおり「長さそのものを目的に着手しない」。33 の行長と同時に処理する。

`Dashboard.tsx` 103 行 / `VensimPreview.tsx` 91 行 / `UnifiedConfigForm.tsx` 89 行ほか
(2026-09-16 実測。`awk 'length>140'` を `src/**/*.ts(x)` に当てた総数 1,716)。
**2026-09-16 に 1,368 から増えた**のは寸法トークン化の代償で、
`'14px'` (6 文字) が `'var(--text-3)'` (15 文字) になったため
([frontend-style-plan-2026-09-15.md](../../plan/done/frontend-style-plan-2026-09-15.md) 段 6)。
つまりこれは独立した問題ではなく `style={{}}` **3,132 箇所**の見え方
(2026-09-19 実測。段 3 で画面幅の三項が消えて 1,390 → 1,345)。

**先に決着がついていること (蒸し返さない)**:

- **インラインスタイルの全面 CSS 化はやらないと決めてある** (2026-09-10 の第 2 巡、下の
  [フロントエンド設計](#フロントエンド設計) 節の「決着済みの判断」/ [[component-class-vocabulary]])。
  **2026-09-19 に範囲を 1 つ外した**: 画面幅で値が変わる宣言と `@media` の相手は CSS に置く
  (同節参照)。それ以外の静的インラインは移さない。
  `padding` の上書き約 50 箇所は 3 段階が drift したのではなく最初から場当たりで、
  段階を決めて当てるとボタン約 50 個を目視でしか検証できない。
  ビューア 28 個のアイコンボタンはダーク固定の段階移行と同時にやるべき。
  2026-09-12 の監査が同じ提案を再掲したが、判断は理由ごと有効と再確認した
- **共有クラス語彙の趣旨 (形 = コンポーネントの同一性) に当てはまる塊だけ**を処理する方針
- `flex: 1` のような **1 プロパティの繰り返しはクラス化しない**。
  ユーティリティクラス層の新設になり、現行の設計判断と別物になる
- **Prettier / `max-len` の導入も採らない**。どちらも未導入で (確認済み)、今から入れると
  フロント全体が再フォーマットされ `git blame` が潰れる

- 方向: ダーク固定の解除 (33) は 2026-09-16 に完了。残りはそこで触った範囲を追って片付ける。
  長さそのものを目的に着手しない。
- 決着済みの判断の内側で何ができるかは
  [frontend-style-plan-2026-09-15.md](../../plan/done/frontend-style-plan-2026-09-15.md) に段分けしてある。

---

## フロントエンド設計

**未実装のもの**と、**意図的に見送った判断とその理由** (再監査で蒸し返さないため)。

**到達点 (2026-09-19 実測)**: `pnpm lint` **0 error / 258 warning** (全て `no-explicit-any`、
baseline 55 ファイル内) ・ `pnpm test` **34 ファイル / 456 ケース全パス** (コンテナ内で実測) ・ 外部 CDN 実行時依存 0
(`src/` に `cdn.*` / `unpkg` / `esm.sh` の参照 0 件。EmulatorJS だけは 2026-09-13 まで実行時に
`cdn.emulatorjs.org` を読んでいた。`public/emulator.html` を vendoring 済みの
`public/emulatorjs/` に向け、ライブラリ自身が持つ CDN 経路 2 つも `fetch` /
`XMLHttpRequest.open` の差し替えで同ファイルから遮断した) ・
`/api/` リテラル / `axios` 直 import / 生 `fetch` 0 (ESLint で禁止) ・
未定義トークン参照 / 未定義 `className` / 潰れたホバー 0 (テストで固定) ・
`style={{` **3,132** 対 `className=` **1,626** ・ 3,000 行超のコンポーネントは 0 (上の 28。2026-09-29 に `AIChat.tsx` が 3,923 行で戻った) ・
寸法はトークン 2 層 (段 + 役割) で、生の px は 0 (`dimensionScale.test.ts` が固定) ・
**画面幅で変わる塗りは class + `@media` の 1 機構** (`isMobile ? A : B` の `style` は 0、
`useIsMobile` の購読 8 は全部挙動) ・ `index.css` の `!important` は **0** (`important.test.ts` が固定) ・
**レイアウトが変わる条件は幅 2 (COMPACT 768 / WIDE 1024) + 高さ 1 (SHORT 480)**。
高さは「クロムを詰める」だけに使い、必ず `(max-width: 768px), (max-height: 480px)` の
1 条件として書く (2026-09-23 に追加。それまで幅 2 本だけで、横持ちの電話 844×390 には
どの幅規則も届かず、クロムが画面の 44〜51% を占めていた)。

**退行を止めている機構 (消さないこと)** — 新しい指摘を入れるときは、まずこの表のどれかで
機械的に捕まえられないかを見る (全ファイル 2026-09-14 に存在を確認):

| 機構 | 守っている不変条件 |
|---|---|
| `theme/__tests__/tokens.test.ts` | 全 `var(--x)` に書き手がいる / 両テーマが同じ集合を宣言 / 宣言した色は必ず参照される / **`:root` の非色トークン (役割・viewport・`--z-*`) も必ず参照される** (段は除外) / 二重宣言なし / `--z-*` に同値なし・宣言順が昇順 |
| `theme/__tests__/important.test.ts` | アプリの 3 スタイルシート (`index` / `viewers` / `widgets`) の `!important` は直前行に `/* important: 理由 */` が要る (今 0 件)。`markdown.css` は他人の Bootstrap クラスの打ち消し 64 個で、上限付きで除外 |
| `theme/__tests__/contrast.test.ts` | 文字と背景のトークン組み合わせのコントラスト (両テーマ、半透明は下地に合成して計算) |
| `theme/__tests__/styleConventions.test.ts` | インラインがクラスの `:hover` を潰していない / `className` に定義がある / **使い手のいない CSS ルールが無い** (逆向き) / **`@media` の宣言をインラインが潰していない** / **休息値が、それを絞り込む `@media` より後ろに無い** / **クラスが既に言っている値をインラインに書いていない** / **登録したクラス (`GUARDED_CLASSES` 10) の宣言を値ごとインラインで書き直していない** (opt-in。名前が部品・中身がユーティリティのクラスは判定不能なので登録制。宣言 3 つ未満は登録できない) / パーサ健全性 (JSX を TS のパーサで読む。正規表現版は「該当 0 件」と偽報告した。`style` 総数と `className` 併記数も下限で記録) |
| `theme/__tests__/dimensionScale.test.ts` | `font-size` / `border-radius` / `line-height` / `font-weight` / `gap` / `padding` / `margin` が**生の px ではなくトークン**で書かれている (`.tsx` と `.css` の両方、三項の分岐の中も) / index.css の宣言が階調 (字 10 12 14 16 20 24 32 / 角丸 0 4 8 12 16 24 / 余白 0 2 4 6 8 12 16 20 24 32 40 48 64 / 太さ 400 500 600 700 / 行間 1 1.2 1.5 1.7) とちょうど一致する / 役割トークン 8 つが両ブレークポイントで**段を指している** (生の値を指していない) / 段は 2px 以上離れている。例外は直前行に `off-scale: 理由` (今 4 箇所) |
| `theme/__tests__/breakpoints.test.ts` | レイアウトが変わる幅は 2 つ (`COMPACT` 768 / `WIDE` 1024) だけ、**高さは 1 つ (`SHORT` 480) だけで、必ず `COMPACT_CHROME` = `(max-width: 768px), (max-height: 480px)` の形で書かれている** (高さ単独の `@media` はクロム以外を巻き込むので不許可)。`@media` は custom property を読めないので数字は `breakpoints.ts` と index.css の 2 箇所に存在する — その一致を固定する / 役割トークンが COMPACT で切り替わる / アプリが所有しないフレーム (epub 本文など) は `off-scale: 理由` |
| `theme/__tests__/hoverFeedback.test.ts` | ホバーのフォールバックが在る / 触覚画面では効かない (`@media (hover: hover)`) / **既にホバーを持つクラスの除外リストがスタイルシートから再生成した集合と一致する** (漏れると二重掛け、余ると無反応) / 除外が `:where()` (詳細度 0) で書かれていて既存ルールを outrank しない / disabled は対象外 |
| `theme/__tests__/motionAndElevation.test.ts` | `transition` の秒数と曲線がトークン (`--duration-fast/base/slow` / `--ease-standard`)。`animation` の秒数と `linear` は対象外 (速さと等速は意思) / 中立色・単層・外向きの `box-shadow` が `--shadow-ambient/sm/md/lg`。色付きグロー・リング・inset・方向つきは対象外 / 影トークンが両テーマに宣言されている (手書きの影は `rgba(0,0,0,…)` でライトテーマに追従しない) |
| `theme/__tests__/focusVisible.test.ts` | `index.css` に要素セレクタの `:focus-visible` ルールが在る (消しても他に何も落ちないので) / インライン `outline: 'none'` は直前行に `// no-outline: 理由` が要る (理由付き 10 ファイルを明示列挙) |
| `locales/__tests__/translationKeys.test.ts` | 静的キーの en/ja 存在と両 catalog の一致 (現在 1,878 キー、差分 0) |
| `Viewers/__tests__/registry.test.ts` | 拡張子索引が旧来の線形走査と全既知拡張子で一致 (宣言漏れの検出) |
| `config/__tests__/externalServices.test.ts` | `FS_EXTERNAL_SERVICES` の正規化: `services` 無し (旧設定 / バックエンド既定) は全 on、明示 `false` だけ off、master off が常に勝つ。外部送信の宛先はこの 1 モジュールに集約 (設定画面の「外部送信が発生する機能」と `MediaInfoSheet` の OSM 埋め込みも同じスイッチ) |
| `Viewers/__tests__/iframeSandbox.test.ts` | 全 `<iframe>` に `sandbox` があるか、直前行に `no-sandbox:` の理由がある / 理由付き 5 ファイルを明示列挙 (PDF 3: Chrome は sandbox 属性のある frame で内蔵ビューアを起動しない — Chrome 139 で実測 / Collabora / scratch-gui) / 両方付きは不許可 |
| `utils/__tests__/fileExtensions.test.ts` | 拡張子表の重複・大文字混じり・ビューア間の競合一覧 (インラインスナップショット) |
| `preview-runtime/__tests__/reactEntry.test.ts` | 自己ホスト React エントリの re-export 列挙漏れ |
| `eslint.config.js` | `/api/` リテラル禁止 / `axios` 直 import 禁止 / 生 `fetch` 禁止 (`src/lib/api/**` のみ除外) / `react-hooks` 3 ルールと Unused eslint-disable は `error` / `react-refresh/only-export-components` は `error` (context は `<Name>Context.ts` + `<Name>Provider.tsx` に分ける) / `no-explicit-any` は `eslint.any-baseline.json` (55 ファイル) の**外**で `error` — 締めるときは baseline から消す、足すのは禁止 |

**決着済みの判断 (蒸し返さない)**:

- **`style={{}}` 3,540 箇所の全面 CSS 化と寸法トークン (`--radius-*` / `--font-size-*`) は採らない**。
  「インラインでは表現できない」機能的な理由がある部分 (ホバー・フォーカス・モーダル外枠) は
  片付いており、残りはレイアウト値で、CSS へ移す利得が小さいわりに全画面の再検証が要る。
  **トークンだけ先に足すのも採らない** — `--space-*` は 6 個宣言して 7 回しか使われず
  (全部ユーティリティクラス内、`--space-xl` / `--space-2xl` は 0 回。2026-09-14 実測)
  使われないトークンが増えるだけ。
  **2026-09-16 追記 — この判断はユーザーの指示で外した**。寸法の階調を入れ (段 5)、
  その階調をトークンにした (段 6)。2 層構造で、`--space-1..12` / `--text-1..7` /
  `--radius-0..5` が **段**、`--pad-section` / `--text-title` など 8 つが **役割**。
  役割だけが `@media (max-width: 768px)` で別の段を指す。
  当時の懸念 (使われないトークンが増える) は外れた — 参照は 5,700 箇所を超える。
  代わりに**行が長くなる**という別の代償が出た (上の 10)。
  ([frontend-style-plan-2026-09-15.md](../../plan/done/frontend-style-plan-2026-09-15.md) 段 5・6)。
  `NestedModalShell` 化で減ったのは 55 箇所、`.viewer-status` 集約で 9 箇所と「自然に減る分」は小さい。
  共有クラス語彙の趣旨 (形 = コンポーネントの同一性) に当てはまる塊だけを処理する (上の 10)。
  **2026-09-19 追記 — 範囲を 1 つ外した (ユーザーの指示: 変更の大きさを理由にした判断は外してよい)**。
  **画面幅で値が変わる宣言と、`@media` が上書きしようとしている宣言は CSS に置く**。
  応答は class + `@media (max-width: 768px)` (FileExplorer 系は 1024) の **1 機構**で、
  `isMobile ? A : B` を `style` に書かない (200 → 0)。`useIsMobile` は「何を描くか」を変える挙動だけ (購読 12 → 8)。
  `index.css` の `!important` 53 は全部インラインに勝つためのものだったので、休息値をクラスに置いて 0 にした。
  役割トークン 8 個は semantic alias として残すが、新しい応答をトークンで足さない。
  **2026-09-23 追記 — 「幅 2 本だけ」を 1 本ゆるめた (ユーザーの指示)**。
  高さ `SHORT: 480` を足した。理由は大きさではなく**届かないから**: 横持ちの電話は
  幅 844px なので COMPACT にも WIDE にも入らず、縦 390px の窓にデスクトップ相当の
  クロムが入る。幅の規則をいくら詰めても 1px も動かない。高さは
  `(max-width: 768px), (max-height: 480px)` の 1 条件としてだけ書き、
  「狭いから 1 列に畳む」類の規則には**使わない** (短い画面はたいてい横に広い)。
  JS 側は `useIsCompact()` が同じ条件を購読する
  ([mobile-density-2026-09-23.md](../../plan/done/mobile-density-2026-09-23.md))。
  それ以外の静的インライン (2,690) は**引き続き移さない** —— 理由は大きさではなく、異なり署名 1,501 に
  名前を付けると CSS の方が管理しにくくなり、トークン経由の静的インラインは「一箇所で変えられる」を既に満たすため
  ([style-responsive-single-mechanism-2026-09-19.md](../../plan/done/style-responsive-single-mechanism-2026-09-19.md))。
- **`ui-primary-action` / `ui-secondary-action` の `padding` 上書き約 50 箇所の一括吸収は採らない**。
  値は 23〜25 種に散っていて 3 段階が drift したのではなく最初から場当たり。sm/md/lg を当てるのは
  約 50 個のボタンを目視でしか検証できない変更。背景が状態を表す呼び出し側には
  `.ui-secondary-action` の `--action-bg` の継ぎ目がある ([[component-class-vocabulary]])。
- **`index.css` の自作ユーティリティ 17 クラスの存廃は上の判断に従う**。
  先に消すと移行先が無いままインラインが増える。使用 0 の 6 クラスは削除済み。
  **名前が段と食い違う 6 つ** (`.gap-2` = `--space-4` など Tailwind の段の名前) は 2026-09-19 に削除し、
  読み込み中の代替表示 10 箇所は `.ui-loading-note` に、残りはインラインにした。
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

## [-] ⏸ 33. ビューアの長い行 (140 桁超 474 行)

> ⏸ 2026-09-16: ダーク固定の解除は完了 (下記)。残っているのは行の長さだけで、
> 上の 10 と同じ「長さそのものを目的に着手しない」判断が効くので保留する。

`style={{ ... }}` が 1 行に詰まっていることが原因で、474 行が 140 桁を超える。
共有クラス語彙への移行でインラインの宣言は大幅に減ったが、残った行は長い。

**2026-09-16 に「ビューア 89 ファイルのダーク固定」は完了した。**
`data-theme="dark"` はアプリ内に 1 箇所も無く、ビューアもプレビューのクロームも
ユーザーのテーマに従う。色の分類 (クローム / on-media / コンテンツ) と
共有語彙は `apps/frontend-web/src/viewers.css` の冒頭に書いてある。
`src/theme/__tests__/viewerColors.test.ts` が、描画データのファイル以外に
生の色リテラルが入らないこと・2 つの文脈を混ぜていないことを機械検査する。

同時にやる残件として挙げていたもののうち:
- `#1e1e2e` 直書き 31 箇所 → **0**
- レンジスライダーの `outline: 'none'` 3 箇所 → thumb にリングを付けて**解消**
- 正方形アイコンボタン → ビューア 11 ファイルが `.ui-icon-button` 系を使用。
  `:disabled` と `.is-active` もクラス側に入った

## W-26. 入れ子のスクロール領域は従来型スクロールバーのまま

2026-09-23 に `OverlayScrollbar` を入れたのは**タブの主スクロール領域 6 つだけ**
(ファイル一覧 / 写真のギャラリーとビュー / チャットのスレッド / 操作ログ / 設定 / ダッシュボード)。
`.ui-oscroll` は opt-in なので、それ以外 —— モーダルの本文、ビューアのスクロール枠、
`textarea` —— は `::-webkit-scrollbar { width: 6px }` の**従来型**で、
`offsetWidth - clientWidth` が 6px 残る
([prs/mobile-chrome-consistency-2026-09-23.md](../../prs/mobile-chrome-consistency-2026-09-23.md))。

狭い画面で効くのは主スクロール領域なので急ぎではない。広げるなら
「`overflow: auto` を書いたら `.ui-oscroll` も書く」を機械検査にしないと、
新しいスクロール領域が黙って 6px を取り戻す。

## [~] 35. 実機で見ていないフロントの修正

> 2026-09-17: dev を `FS_AUTH_ENABLED = false` で起動すれば **headless Chrome から実画面に入れる**
> ことが分かり、この項目の前提が変わった。light テーマの実描画とモバイル幅は撮って確認済み
> ([prs/light-theme-refinement-2026-09-17.md](../../prs/light-theme-refinement-2026-09-17.md))。
> 残っているのは、テストデータが要るもの (共有リンク・13 ビューア) だけ。

型・lint・テスト・`pnpm build` (LXD コンテナ内)・headless Chrome での部分検証までは通っているが、
実インスタンスで描画を見ていない。**本番**は authentik SSO の後ろにあり、ヘッドレスからログイン
できないため、コンポーネント単体を esbuild で iife バンドルして CDP で見る方式も併用している。

- [ ] 共有リンクでの 11 ビューアの実機動作 (psd / xcf / xbm / xpm / netpbm / dds / tga / torrent /
      url / sqlite / font)。**mmd / x3d と 3D ビューア全般の外部参照は、一覧 API ではなく
      相対パス解決に置き換えて共有リンクでも確認済み**
      ([prs/viewer-relative-asset-resolution-2026-09-21.md](../../prs/viewer-relative-asset-resolution-2026-09-21.md))
- [ ] 共有リンクでの `.ipynb` (`useFileUrls()` 経由に修正済み)
- [x] light テーマの実描画: サイドバー / ダッシュボード / 写真ビュー / AIChat / ログ / 設定を
      1600×1000 と 420×860 の両方で撮影し、実 DOM のコントラストと実ポインタのホバーを測った
      (2026-09-17)
- [ ] z-index 修正 (commit `eb8d514`) のモバイル幅での確認: 写真ビューで選択ツールバーを出した
      状態でドロワーを開き、ツールバーがスクリムの下に沈むこと / エクスプローラのモバイル詳細
      シートが画面全体を覆うこと / ドラッグゴーストが指の位置に出ること。合成ページでの
      `document.elementFromPoint` 確認までは済み。**無認証 dev で撮れるようになったので実施可能**
- [ ] react-hooks 修正 (commit `06de005`、37 ファイル) のブラウザでの実行時確認。
      lint / tsc / vitest と 2 視点の反証レビューまでで、実際に開いて動かしてはいない。
      特に `PrivateAppShell` の photos タブ無効時の URL 修復 (戻るボタンで `/photos` に来る経路)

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
  flush / fsync / release では強制反映、書いた後に止まったハンドルは見回りが 0.5 秒ごとに書く)。
  Web の一覧表示だけ最大 1.5 秒ほど遅れる (PA-129)。
- ディレクトリ移動・同名移動では RAG を再インデックスしない (`rag_repath` で名前とパスだけ直す)。
- 文字起こしと動画フレームキャプションは blob 単位で RDB に持ち、保存時の (size, mtime) を
  指紋として付ける。再インデックスでは指紋が現在の inode と一致するときだけ再利用し、
  一致しなければ GPU 段をやり直す。size も mtime も変えない上書きは検出できない
  (rsync と同じ割り切り。FUSE 経由の書き込みは必ず mtime を更新する)。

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

1. **[4] writer 待ちの実測** — 読み取りハンドラが writer を取る問題が片付いて
   `database.writer_wait` から読み取り由来の取得が消えたので、写真の大量スキャンと
   FUSE 書き込みを重ねた計測ができる状態になった。
2. **[W-1 の残り] inode の LRU キャッシュか、カーネルキャッシュの能動的無効化** —
   前者は全書き込み経路の無効化漏れ、後者は `inval_entry` のデッドロックが論点で、
   どちらも実マウントでの検証が前提。
3. **[W-4] gdrive の async 化** — 影響範囲が広い。gdrive バックエンドを実運用する予定の有無で優先度が変わる。

CI は既にあるので ([ci.yml](../../../../.github/workflows/ci.yml))、上の作業はそのまま
`cargo test` / `pnpm test` / registry 検査に載る。
