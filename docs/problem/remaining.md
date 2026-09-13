# 残課題 (2026-09-12、09-13 更新)

これまでの個別監査 (VFS / AI・RAG / コード構造 / セキュリティ / フロントエンド) のうち、
**コードと突き合わせて実際に未対応と確認できたものだけ**を 1 本にまとめたもの。
元の監査文書はすべて削除済み。

運用: **1 件直すごとに**該当見出しの `[ ]` を `[x] ✅` にする (先に付けない)。
検証環境は `rag-system-dev` (`/mnt/rag`、DB は 2026-09-12 に新スキーマで再作成済み)。

| 節 | 項目 | 由来 |
| --- | --- | --- |
| [VFS](#vfs) | 1〜4 | `vfs-fsevent-audit.md` ほか (削除済み) |
| [AI / RAG](#ai--rag) | 5〜8 | `AI.md` (削除済み) |
| [コード構造](#コード構造) | 9〜11 | `code-structure-audit.md` (削除済み) |
| [セキュリティ](#セキュリティ) | 12〜22 | `audit-remaining-2026-09-10.md` (削除済み) |
| [バックエンド構造](#バックエンド構造) | 23〜26 | 同上 |
| [フロントエンド構造](#フロントエンド構造) | 27〜28 | 同上 |
| [リポジトリ衛生](#リポジトリ衛生) | 29〜32 | 同上 + 全体監査 |
| [フロントエンド設計](#フロントエンド設計) | 33〜35 | `frontend.md` (2026-09-13 に統合・削除) |

★ = 影響が大きいもの。別枠で [whole-repo-audit-2026-09-12.md](whole-repo-audit-2026-09-12.md)
(2026-09-12 の全体監査で新規に見つかった 21 項目) がある。
`frontend.md` (フロントの設計判断と未着手項目) は 2026-09-13 に未実装分を下の
「フロントエンド設計」節へ移して削除した。

---

## VFS

`vfs-fsevent-audit.md` / `vfs-fsevent-coverage.md` / `vfs-sqlite-busy.md` の指摘は
2026-09-12 に実装・検証済み（commit `dc7433c`, `b87e638`）のため元文書は削除した。
ここには**実装後も残っている問題だけ**を書く。

---

## [ ] 1. ミラーリング: FUSE / SMB 経由の書き込みが 1 プールにしか行かない ★

[`object_storage_backend.rs:289-302`](../../apps/backend-rs/src/storage/object_storage_backend.rs#L289-L302) の
`open()` は、書き込みオープンでは `get_existing_paths(uuid)[0]`、新規ファイルでは
`allocate_write_paths(uuid).first()` と **1 パスしか開かない**。
一方 `truncate`（[:518-533](../../apps/backend-rs/src/storage/object_storage_backend.rs#L518-L533)）、
`import_file`（[:440-452](../../apps/backend-rs/src/storage/object_storage_backend.rs#L440-L452)）、
`replace_file_contents` は**全ミラーに書く**。経路によってミラー状態が食い違う。

ミラーを埋めるはずの [`rebuild_worker.rs`](../../apps/backend-rs/src/workers/rebuild_worker.rs) は
`main.rs` から起動されていない（呼び出し元なし。blob 走査は `list_blob_ids` に直してあるので
配線すれば動く）。

- 影響: ミラーグループを組んでいても、FUSE / SMB で作ったファイルは 1 プールにしか無く、
  そのプールを失うと消える。読み取り（`get_read_path`）は最初に見つかった実体を返すので、
  片側だけ更新された後はプール順序次第で古い内容を返しうる。
- 方向: (a) `open()` が返す `BackendFile` を全ミラーへファンアウトする実装にする
  （FUSE 単一スレッドで書き込みコストが N 倍）か、(b) 書き込みは 1 パスのまま
  `release` の `FileModified` を契機に他ミラーへ非同期コピーする（rebuild_worker を
  イベント駆動で配線）。現行の FsEvent 駆動設計に合うのは (b)。
- 検証: 2 プール 1 グループの構成で `cp` → 両プールに実体があるか、片方を消して読めるか。

## [ ] 2. RAG の `path` payload が古くなるケース（`rag_repath` 未実装）

[`rag_event_worker.rs`](../../apps/backend-rs/src/workers/rag_event_worker.rs) の doc comment の
とおり、`Renamed` は**名前が変わったときだけ**再インデックスする。次のケースでは Qdrant の
`path` が古いまま残る:

- ディレクトリの改名・移動（配下全ファイル）
- 同名での別ディレクトリへの移動
- ハードリンクの一方の名前を削除（`FileDeleted { file_uuid: None }`。ベクタは残すが
  path は消えた名前のまま）

写真側は `PhotoEvent::AssetsMoved` で `virtual_path` を書き換え済み。RAG だけが未対応。

- 方向: Qdrant の `set_payload` で uuid 配下の `path` だけ書き換える軽量タスク `rag_repath`
  を `rag_index_worker` に追加し、`Renamed`（同名移動を含む）と上記 `FileDeleted` で積む。
  GPU 不要なので既存の「再インデックスは GPU パイプライン全体をやり直す」制約に触れない。

## [ ] 3. イベント取りこぼし後の再同期手段がない（RAG）

[`main.rs:584`](../../apps/backend-rs/src/main.rs#L584) の broadcast 容量は 1024。
各 worker は `Lagged` を警告して**続行する**ようになった（2026-09-12）が、落ちたイベントの
対象ファイルは次に変更されるまで未処理のまま。写真は `photo_index` のスキャンで拾えるが、
RAG には inode と Qdrant の状態を突き合わせる全量照合が無く、再走査 API も無い
（`/internal/photos/assets/:id/reindex` は写真のみ）。

- 方向: 起動時 + 定期の照合ジョブ（`inodes` の mtime / blob_id と RAG 側の indexed_at を比較して
  差分だけ `rag_index` を積む）か、購読側ごとの耐久キュー化（FsEvent を受けた時点で
  `task_queue` に直接 enqueue し、broadcast を通知専用にする）。

## [ ] 4. 共有 writer と async ハンドラの同期呼び出し

SQLite の書き込み接続を `Database::writer()` の 1 本にしたことで `SQLITE_BUSY_SNAPSHOT` は
消えたが、代わりに **長いトランザクションが他の書き手を Mutex で待たせる**。
`photo_store` のスキャン時 upsert 群や顔クラスタのマージが走っている間、FUSE のメタデータ
書き込み（= マウント全体）がその分待つ。逆も同じ。

`api/` からストアを同期で呼ぶ箇所は 82、`spawn_blocking` は 13。待ち時間が伸びると tokio
ワーカーを占有する。2026-09-12 の計測（create→unlink p99 ≈ 3〜9 ms、書き込み負荷下でも同程度）
では問題になっていないが、写真の大量スキャンと同時に測っていない。

- 方向: 書き込みが重いハンドラを `spawn_blocking` に寄せる、大きなトランザクションを分割する、
  `Database::writer()` の取得待ち時間を計測して p99 をログ / メトリクスに出す。
- 検証: 数千枚の写真スキャン中に FUSE の `unlink` p99 を測る。

---

## 仕様として確定した制限（問題としては扱わない）

- `RENAME_EXCHANGE` / `RENAME_WHITEOUT` は `EINVAL`。
- `setlk(F_OFD_SETLKW)` はヘルパースレッドで待つ。待機中に呼び出し側が死んでも、ロックが
  空くまでスレッドは残る（取得後すぐ解放される）。
- FUSE 監査キュー（65536 件）が溢れた分はドロップして計数・警告する。
- FUSE 書き込み中のサイズは 1 秒間隔でしか inode 行に反映されない（getattr / lookup /
  flush / fsync / release では強制反映）。Web の一覧表示だけ最大 1 秒遅れる。
- ディレクトリ移動・同名移動で RAG を再インデックスしない（上記 2 の前提）。

## 回帰確認（dev、修正前は 100% 失敗 / 22 回目で EIO だったもの）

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

## AI / RAG

`AI.md`(AI/RAG パイプライン監査、2026-09-07)の 9 項目は 2026-09-12 にコードと突き合わせて
全件妥当と判定し、1・4・3・5・2・6・9b を修正・検証済み(commit `566189e`〜`153e19a`:
tool メッセージの本文 7 重複、チャンク重複の退化、同期 SQLite ループ、日本語 lexical、
boolean 候補増幅、variant 埋め込み重複、埋め込みサーバー失敗時の CLI フォールバック)のため
元文書は削除した。ここには**未着手のものだけ**を書く。

## [ ] 5. リネームで GPU パイプラインが丸ごと再実行される ★

[`unit_embedding_text`](../../apps/backend-rs/src/workers/rag_index_worker/qdrant.rs#L27) が
`filename: ...` を全ユニットの埋め込み文に焼き込んでいるため、
[`rag_event_worker.rs:53`](../../apps/backend-rs/src/workers/rag_event_worker.rs#L53) は名前が
変わると `rag_index` を積み直す。再インデックスは
[`persist_media_transcription`](../../apps/backend-rs/src/workers/rag_index_worker/units.rs#L853) で
`files/{uuid}/metadata/transcription` に保存した文字起こしを**読み戻さない**(worker の
`get_json` 呼び出しは tasks / metadata/uuid / metadata/media / config のみ)。フレームキャプションも同様。

- 影響: 2 時間の動画をリネームすると whisper とフレームキャプションが全部やり直しになる。
- 方向: (a) filename を別ユニット(または payload のみ)にして、名前変更は Qdrant の
  `set_payload` で済ませる — VFS 2 の `rag_repath` と同じ経路に乗せられる。
  (b) 再インデックス時に保存済み文字起こし(
  [`get_transcription_by_uuid`](../../apps/backend-rs/src/stores/media_metadata.rs#L261) /
  [`GET files/{uuid}/metadata/transcription`](../../apps/backend-rs/src/api/media_meta.rs#L366))と
  既存フレームキャプション payload を読み戻し、blob が同じなら GPU 段を飛ばす。
  (a) だけで リネームは解決し、(b) は内容不変の再インデックス全般に効く。
- 検証: 動画をリネームして `rag_index` のログに transcription / caption ステージが出ないこと。

## [ ] 6. CLIP / 顔検出に推論バッチがない

[`analyze_image`](../../apps/backend-rs/src/workers/photo_index_worker.rs#L104) は 1 枚ずつ
base64 で HTTP を叩き、[`main.py:262`](../../apps/ai-worker/main.py#L262) も
`_INFERENCE_LOCK` で 1 件ずつ推論する。

- 影響: CLIP は batch 16〜32 で GPU 効率が桁で変わるので、数万枚のインデックスで大きな差になる。
- 方向: `/api/ai/photo/analyze` に `images[]` のバッチ入力を追加し、worker 側は 8〜16 枚単位で
  送る。チャット優先の譲渡(`pause_photo_for_chat_priority`)はバッチ境界で行えば粒度は実用的。
  バッチ内で失敗した要素だけ個別に再送する。
- 検証: 1,000 枚のインデックス所要時間を前後で比較。

## [ ] 7. ACL が Qdrant の後段フィルタ(権限の狭いユーザーで再現率が落ちる)

[`qdrant_query_points`](../../apps/backend-rs/src/ai_chat/rag_search.rs#L862) のクエリ本文に
フィルタは無く、[`resolve_current_projection`](../../apps/backend-rs/src/ai_chat/rag_search.rs#L1154)
で不可視のヒットを捨てる。2026-09-12 にメモ化と `spawn_blocking` 化はしたが、後段フィルタのまま。

- 影響: 上位候補が全部落ちると `top_k` 件に届かず再現率が下がる(安全側なので漏洩はしない)。
- 方向: payload に `owner_uid` / ACL principal を持たせ、Qdrant の `filter` で事前に絞る。
  ACL 変更時に `set_payload` で更新するタスクが要る(5 と同じ payload 更新経路)。
- 検証: 一般ユーザーで検索し、stats の `candidate_count` と `source_count` の差を見る。

## [ ] 8. 既定値・しきい値の調整余地(モデル / score_threshold / NUM_CTX)

- ビジョン既定 `llava:7b`([`ai_chat/mod.rs:44`](../../apps/backend-rs/src/ai_chat/mod.rs#L44)、
  [`rag_index_worker/config.rs:19`](../../apps/backend-rs/src/workers/rag_index_worker/config.rs#L19)、
  `app_config.rs`、`bootstrap/setup.rs`)は日本語キャプションの品質が低い。
  [`select_caption_model`](../../apps/backend-rs/src/workers/rag_index_worker/ollama.rs#L221) は差し替え対応
  済みなので `qwen2.5-vl:7b` 等へ既定を寄せる価値がある。
- Qdrant に `score_threshold` が無く常に `limit` 件返る。加点(
  [`+0.18` 等](../../apps/backend-rs/src/ai_chat/rag_search.rs#L1082))は手調整の定数で dense_score
  0〜1 の中では大きい。閾値と軽量 cross-encoder リランカの検討余地。
- [`AI_OLLAMA_NUM_CTX=auto`](../../apps/backend-rs/src/ai_chat/config.rs#L74) は常に最大値
  32,768 を要求する。名前どおり `/api/show` のコンテキスト長から決めるか、名前を変える。
- いずれも運用機材(Pascal 機は Vulkan 必須)と実データでの判断が必要。

---

## コード構造

`code-structure-audit.md`(過長ファイル / 可読性 / ディレクトリ構成、2026-09-10)の 23 項目は
2026-09-12 にコードと突き合わせて全件妥当と判定し、全件対応済み(commit `1c665f0`〜`5843ffb`)
のため元文書は削除した。主な成果は `process_ingestion` 979 行 → 167 行、
最大 Rust ファイル 6,475 → 3,905 行、`shares.rs` のテスト 0 → 5 件、git 追跡サイズ
**441.5MB → 94.3MB**(`git ls-tree -r -l` 実測)。ここには**実装後も残っているものだけ**を書く。

## [ ] 9. `FileExplorer.tsx` のサイドバー詳細クラスタが未分離

[`FileExplorer.tsx`](../../apps/frontend-web/src/components/FileExplorer/FileExplorer.tsx) は
3,017 行 / useState 46 本。監査 E-3 で AI インデックスモーダルを
[`utils/useAiIndexModal.ts`](../../apps/frontend-web/src/components/FileExplorer/utils/useAiIndexModal.ts)
へ切り出した(同じ 5 行のリセットが 6 箇所にコピーされていたもの)が、次の塊が残っている:

- 状態: `aiIndexReport` / `summaryLoading` / `summaryStatus` / `aiServiceAvailable` /
  `aiSummaryFetchStopped` / `richMetadata` / `metadataLoading`
- 関数: `fetchAiSummary` / `fetchRichMetadata` / `clearSidebarDetails` +
  サイドバー切替 effect + AI Summary の SSE effect(計およそ 200 行)

一体で `useSidebarFileDetails` に切り出せる形ではあるが、SSE が `selectedFiles` と
絡むので機械的には動かせない。**選択状態(タッチ長押しの複数選択)は対象外** —
[`utils/useTouchMultiSelect.ts`](../../apps/frontend-web/src/components/FileExplorer/utils/useTouchMultiSelect.ts)
(471 行)に切り出し済みで、`FileExplorer.tsx` に残るのは state だけ。

- 方向: まず `clearSidebarDetails` の呼び出し元を数えてから切る。監査の
  「全部を一度に割ろうとしない」に従い、1 クラスタずつ。

## [-] ⏸ 10. 140 桁超の行が 1,337 行(インラインスタイル由来)

> ⏸ 2026-09-13: 本文どおり「長さそのものを目的に着手しない」。33 のビューア段階移行と同時に処理する。

`Dashboard.tsx` 103 行 / `VensimPreview.tsx` 91 行 / `UnifiedConfigForm.tsx` 89 行ほか。
監査 E-6 で原因を確認済みで、長い行に `style={{` を含む割合は **60〜84%**。
つまりこれは独立した問題ではなく `style={{}}` 3,585 箇所の見え方。

**先に決着がついていること(蒸し返さない)**:

- **インラインスタイルの全面 CSS 化はやらないと決めてある**(2026-09-10 の第 2 巡、下の
  [フロントエンド設計](#フロントエンド設計) 節の「決着済みの判断」/ [[component-class-vocabulary]])。`padding` の上書き 50 箇所は 3 段階が drift したのではなく
  最初から場当たりで、段階を決めて当てるとボタン約 50 個を目視でしか検証できない。
  ビューア 28 個のアイコンボタンはダーク固定の段階移行と同時にやるべき。
  2026-09-12 の監査(E-5)が同じ提案を再掲したが、判断は理由ごと有効と再確認した
- 代わりに**共有クラス語彙の趣旨(形 = コンポーネントの同一性)に当てはまる塊だけ**を
  処理した。ビューアの全面ステータスパネルを `.viewer-status`
  (+ `--stacked` / `--padded` / `--overlay`)に集約し 28 箇所を置換。
  ダーク固定由来の `#1e1e2e` 直書きが 55 → 28 に減っている
- `flex: 1`(34 回)のような **1 プロパティの繰り返しはクラス化しない**。
  ユーティリティクラス層の新設になり、現行の設計判断と別物になる
- **Prettier / `max-len` の導入も採らない**。どちらも未導入で(確認済み)、今から入れると
  フロント全体が再フォーマットされ `git blame` が潰れる

- 方向: 残りはビューアのダーク固定を解除する段階移行と同時に片付ける。
  長さそのものを目的に着手しない。

## [-] ⏸ 11. `.git` が 404MB のまま(履歴の書き換えが未実施)

> ⏸ 2026-09-13: 破壊的操作で全 clone の再取得が要るため**ユーザーの実行判断待ち**。手順は
> [`scripts/git-history-prune.sh`](../../scripts/git-history-prune.sh) に固めた (`analyze` は読み取り専用、`execute <dir>` は
> 新規 clone 上で `git filter-repo` を走らせ push はしない)。`analyze` の実測: emulatorjs 294.6MB / ruffle 27.7MB /
> viwer/dist 8.8MB / EXIF.gif 22.1MB、履歴の blob 合計 519MB のうち 353MB が落ちる。

監査 F-3 で emulatorjs(295MB / 227 ファイル)と ruffle(28MB / 5 ファイル)を
[`scripts/web-assets-dist.sh`](../../scripts/web-assets-dist.sh) の GitHub Releases 配布へ移し、
`viwer/dist/` の生成 HTML 9.2MB と `EXIF.gif` 17MB も処理した結果、
**追跡サイズは 441.5MB → 94.3MB** になった。ただし `.git` 自体は **404MB**で、
これらは履歴に残っている。新規クローンは今もその全量を引く。

- 影響: 実害はクローン時間とディスクのみ。動作には影響しない
- 方向: `git filter-repo` で `apps/frontend-web/public/emulatorjs/`、
  `apps/frontend-web/public/libs/ruffle/`、`viwer/dist/`、`docs/assets/EXIF.gif` の
  旧 blob を落とす。**全 clone の再取得が必要**になる破壊的操作なので、
  他マシン(192.168.5.4 の Pascal 機など)での作業が無いタイミングを選ぶこと
- 前提: 配布物の往復は検証済み(実ディレクトリを退避 → `ensure` で再取得 →
  `diff -rq` が `.dist-release` マーカー以外完全一致)。リリースタグは
  `web-assets-20260912`


---

## セキュリティ

`audit-2026-09-06.md` / `audit-2026-09-07.md` の未完了項目を集めた
`audit-remaining-2026-09-10.md` は、2026-09-12 にコードと突き合わせて
**実際に未対応のものだけ**をここへ統合し、元文書は削除した。
削除の内訳は末尾の 本節末尾の「統合時に落とした項目」 を参照。
項目番号の括弧内は元レポートの番号 (`B-n` = 09-07 の新規発見、それ以外 = 09-06)。

## [~] 12. 内部トークンが「公開経路から任意 uid になりすませる万能鍵」★ (B-1)

> 🔧 2026-09-13 (方向 2 実装済み): `auth_middleware` の内部トークン分岐は `util::internal_caller_check` を通り、`X-Forwarded-*` / `Forwarded` を持つ(= Caddy 経由の)要求と、ループバック / プライベート帯 / CGNAT(Tailscale) 以外のピア(`ConnectInfo`、`into_make_service_with_connect_info` で有効化)からのトークン提示は **403 で拒否**する(降格ではない)。`ensure_internal_request` もヘッダ側の検査を再適用。逃げ道 `FS_INTERNAL_TOKEN_ALLOW_PROXIED=true`(プロキシ検査のみ解除)。方向 1(Caddy の `header_up -X-Internal-Token`)と 3(トークン分離)は下の追記を参照。

重要度: **高 / 最優先**。

[`api/mod.rs:1129-1141`](../../apps/backend-rs/src/api/mod.rs#L1129-L1141) の `auth_middleware` は
最初に `internal_token_matches` を見て、一致すれば **クライアントが送った `X-User-ID` をそのまま採用**
(妥当な数値ならそのまま、無ければ `0`) し、以降の認証を全てスキップする。
`uid = 0` は `Inode::is_visible` が無条件 true を返し `is_admin_uid` も true を返すため事実上のスーパーユーザー。

一方 Caddy は公開サイトで `X-Internal-Token` を剥がしていない
(`async-setup.sh` の `header_up` は `X-Forwarded-*` と Collabora 向けの `-Cookie` のみ。
2026-09-12 再確認、`header_up -X-Internal-Token` は無い)。
`/api/fs/*` は `/api/v1/internal/*` に書き換えてバックエンドへ通すため、次がインターネット側から通る:

```
curl -H 'X-Internal-Token: <token>' -H 'X-User-ID: 0' https://<app>/api/fs/files
```

同じトークンは AI ゲートウェイ (`http://:${AI_GATEWAY_PORT}` = 全インターフェース)、分離 AI ノード、
各ワーカー、`ai_client_builder` の既定ヘッダにまで配られている。
つまり **AI ノード 1 台の侵害 = 全ユーザーのファイルへの管理者アクセス**。

- 方向:
  1. Caddy の公開サイト側 (`/api/fs*`, `/api/v1/public*`, `/api/wopi*`, `/dav*`, `/pages*`) に
     `header_up -X-Internal-Token` / `-X-User-ID` / `-X-User-Is-Admin` を追加。
  2. `auth_middleware` の内部トークン分岐を送信元アドレス (ループバック / プライベート帯) でガードする
     (`ConnectInfo<SocketAddr>` は axum で取得できる)。
  3. 中期: AI ノード向けと backend ワーカー向けでトークンを分け、AI 側トークンでは
     `X-User-ID` の指定を許さない (uid 0 に落とさない)。

## [ ] 13. 可視性判定が 3 実装に分岐 → `VisibleInode` extractor へ寄せる (B-5 / 1-7)

重要度: 中 (現状は fail-closed)。

[`api/util.rs`](../../apps/backend-rs/src/api/util.rs) `check_visible`、
[`common/inode.rs`](../../apps/backend-rs/src/common/inode.rs) `Inode::is_visible`、
[`vfs/def.rs`](../../apps/backend-rs/src/vfs/def.rs) `Vfs::is_visible` の 3 つが微妙に異なる。

| | admin 集合 | uid==0 特例 | ゴースト走査 | 物理ストレージ bypass |
| --- | --- | --- | --- | --- |
| `check_visible` | `is_admin_uid` (静的+OIDC+NSS) | なし | あり | env で opt-in |
| `Inode::is_visible` | 渡された集合のみ | **あり** | なし | なし |
| `Vfs::is_visible` | 静的集合 + NSS | あり (内部で `Inode::is_visible`) | あり | なし |

API 層で `Inode::is_visible` を直接使っているのは
[`api/media_meta.rs`](../../apps/backend-rs/src/api/media_meta.rs) の 254 / 357 / 378 の 3 ハンドラのみ
(rich metadata・OCR・文字起こし。2026-09-12 再確認、変わっていない)。
`state.admin_uids` を渡しているため **OIDC 由来の管理者と NSS グループ管理者が 404 になる**、
かつディレクトリのゴースト走査が効かない。
安全側に倒れるので漏洩はないが、「どちらを呼ぶか」がハンドラ作者任せである以上、
逆向き (fail-open) の事故がいつ起きてもおかしくない。

- 方向: `:uuid` / `:ino` を取るルートで必ず可視性チェックを通す `FromRequestParts` 実装
  (`VisibleInode`) を用意し、該当ルートを extractor 経由に統一。少なくとも API 層からの
  `Inode::is_visible` 直接利用を禁止し `check_visible` に寄せる。
- **併せて解消できる (9-1)**: `extract_uid` の既定値 1000。
  [`api/util.rs:26`](../../apps/backend-rs/src/api/util.rs#L26) ほか **10 箇所**に
  `unwrap_or(1000)` がある (09-10 時点の見立ては 3 箇所。`shares.rs` 4 / `tasks.rs` 3 /
  `mod.rs` 2 / `util.rs` 1)。ヘッダ欠落時に「最初の一般ユーザー」として振る舞う fail-open な既定値。
  extractor 化の際に `Option<u32>` を返して欠落は 401 にする。
- 併せて: 無認証の共有経路が `make_fake_user_headers` で作成者 uid を詐称して内部ハンドラを呼ぶ
  構造 (12 箇所) も同じ問題系。
  [whole-repo-audit-2026-09-12.md #15](whole-repo-audit-2026-09-12.md) 参照。

## [x] ✅ 14. 管理者権限の剥奪が最長 7 日反映されない (B-2)

> ✅ 2026-09-13: 方向 (a) の変形として、**admin フラグ付きセッションだけ** `FS_ADMIN_SESSION_MAX_AGE_SECONDS`(既定 3600 秒、通常セッション期限を上限にクランプ)で失効させる。失効 → 401 → OIDC 再ログインでロールが再評価される(IdP セッションが生きていればリダイレクトは無言)。一般ユーザーは従来どおり 7 日。`api/mod.rs` の呼び出し側コメントも実態(Cookie の主張を集合へ写すだけ・IdP には聞かない)に直し、全セッション即時失効は `FS_SESSION_GENERATION` 更新 + 再起動と明記。設定名の `settings_table` 登録は 12 の Caddy 修正と同じコミットで行う。

重要度: 中。

admin 判定の権威は**セッション Cookie に焼かれた `admin` フラグ**。
[`api/mod.rs:1205`](../../apps/backend-rs/src/api/mod.rs#L1205) は毎リクエスト
`state.set_oidc_admin_uid(session.uid, session.oidc_admin)` を呼ぶが、これは Cookie の主張を
プロセス内集合へ反映しているだけで IdP へ問い合わせてはいない。
IdP 側で管理者ロールを外しても**既存セッションは Cookie 期限 (既定 7 日) まで管理者のまま**。

`set_oidc_admin_uid` 側の doc comment は 2026-09-12 時点で実態に合う記述に直っているが、
呼び出し側 [`api/mod.rs:1203-1204`](../../apps/backend-rs/src/api/mod.rs#L1203-L1204) の
「revoked admin is downgraded rather than retaining stale privileges」は依然として実態と逆
(降格されるのは再ログイン後のみ)。

- 方向: 呼び出し側コメントを直したうえで、(a) 既定セッション期間を短くする、
  (b) admin 判定だけは Cookie を信用せず `admin_groups::resolver()` / NSS 側を毎回引く、
  (c) 剥奪時の運用手順として `FS_SESSION_GENERATION` の更新を明記する、のいずれか。

## [x] ✅ 15. `X-Forwarded-For` の先頭を信用しており試行回数上限を回避できる (B-3)

> ✅ 2026-09-13: `client_ip` を XFF の**末尾**要素(Caddy が追記した実 IP)採用に変更し、先頭偽装のテストを追加。Caddy 側の `trusted_proxies` は 12 の Caddy 修正と同時に入れる。

重要度: 中。

[`api/util.rs:157-175`](../../apps/backend-rs/src/api/util.rs#L157-L175) の `client_ip` は
`x-forwarded-for` の **先頭**要素を採用する (`.split(',').next()`)。
Caddy は既定で受信済み XFF に実クライアント IP を**追記**する (`trusted_proxies` 未設定) ため、
攻撃者が `X-Forwarded-For: <ランダム>` を付けると先頭は攻撃者の任意値になる。
結果、共有リンク / 公開ページのパスワード試行に対する「クライアントあたり 10 回 / 5 分」の上限が
リクエストごとに実質無効化される。

- 影響の限界: リンクあたり 200 回 / 5 分の上限は残るが、4 桁 PIN 相当は現実的な時間で破れる。
- 方向: Caddy に `trusted_proxies` を設定して XFF を正規化するか、`client_ip` を
  XFF の**末尾**(直近プロキシが追記した実 IP) 採用に変更する。

## [x] ✅ 16. パスワード付き共有のメタデータがパスワード検証前に漏れる (B-4)

> ✅ 2026-09-13: `public_share_info_for_request` を新設し、パスワード付きで Cookie 未検証のときは `name` / `size` / `mtime` / `file_uuid` / `preview_url` / `mime_type` / `allow_*` を伏せて `has_password` / `expires_at` / `is_dir` / `is_photo_album` だけ返す(`/info` と OGP を埋める `serve_public_share_page` の両方)。応答に `password_verified` を追加し、`SharedView` は検証成功後に info を再取得する(Cookie 保持者の再訪では入力も省ける)。単体テスト追加。

重要度: 中。

[`api/shares.rs:1281`](../../apps/backend-rs/src/api/shares.rs#L1281) `get_public_share_info` と
[`:1290`](../../apps/backend-rs/src/api/shares.rs#L1290) `serve_public_share_page` は
どちらも `load_public_share(&state, &token, None)` と headers を `None` で呼ぶため
`ensure_share_cookie` を通らない。返る `PublicShareInfo` には
**ファイル名 / サイズ / mtime / `file_uuid` / MIME / プレビュー URL** が含まれる。
`serve_public_share_page` はさらにそれを OGP の `og:title` / `og:description` / `og:image` として
HTML に埋めるので、リンクを SNS に貼っただけでクローラに拾われる。

- 方向: パスワード付きの場合は `name` (または伏せ字) と `has_password` / `expires_at` のみ返し、
  `file_uuid` / `preview_url` / `size` / `mtime` はパスワード検証後に別途取得させる。
  `file_uuid` は他の内部 API のキーでもあるため露出は不要。

## [~] 17. 依存の脆弱性 (フロント既知脆弱性 + Rust 側は監査未実施) (B-11 / 8-3)

> ✅ 2026-09-13 (frontend 分): `axios ^1.18.0` / `js-yaml ^4.3.1` / `mermaid ^11.16.1` に範囲を上げて `pnpm install` → 1.20.0 / 4.3.2 / 11.17.2 (mermaid は 11 系のまま、12.0.0 は見送り)。`pnpm audit --prod`: critical 1 / high 57 / moderate 59 / low 7 → **critical 1 / high 50 / moderate 42 / low 7** (残りは monaco-editor → dompurify、webtorrent 系など推移依存)。`pnpm test` 23 files / 368 pass、`tsc` clean、`pnpm build` 成功。Rust 側 (`cargo audit`) は未実施 — メインセッションが完了させる。

重要度: 低〜中。09-10 時点の `pnpm audit --prod` は critical 1 / high 57 / moderate 59 / low 7。
大半は build チェーンの推移依存だが、**バンドルに乗る実行時依存**で更新が要るのは以下
(バージョンは 2026-09-12 の実測。**どれも上がっていない**)。

| パッケージ | 導入版 | 要求版 | 備考 |
| --- | --- | --- | --- |
| `axios` | 1.13.6 → **1.20.0** (09-13) | >= 1.18.0 | プロトタイプ汚染ガジェット系 high が複数。フロント全体で使用 |
| `js-yaml` | 4.1.1 → **4.3.2** (09-13) | >= 4.3.1 | 二次関数的 CPU 消費 |
| `mermaid` | 11.15.0 → **11.17.2** (09-13) | >= 11.16.1 | プロトタイプ汚染 (`securityLevel: 'strict'` なので影響は限定的) |
| `lodash-es` / `dompurify` / `engine.io` / `ws` | 推移依存 | - | monaco-editor / webtorrent 経由 |

`cargo audit` は**未インストールで一度も走っていない** (2026-09-12 再確認)。
目視で気になるもの: `sevenz-rust 0.6` (メンテ終了、`sevenz-rust2` へ移行推奨)、`bzip2 0.4`、`rand 0.8` 系。

- 方向: 最低限 `axios` / `js-yaml` / `mermaid` を上げる。
  `cargo install cargo-audit && cargo audit` と `pnpm audit --prod` を `scripts/` に入れ、
  下の 30 (CI がない) で回す。

## [ ] 18. プレビュー機能がユーザーのファイル内容を外部サービスへ送る (B-6)

重要度: 中 (情報流出)。

09-10 以降に `FS_EXTERNAL_SERVICES` 設定と
[`config/externalServices.ts`](../../apps/frontend-web/src/config/externalServices.ts) が入り、
**宛先の集約・`enabled: false` での無効化・閉域網での理由表示**はできるようになった。
残っているのは**既定が外部**であること。

| 既定値 | 送るもの |
| --- | --- |
| `plantumlUrl: https://www.plantuml.com/plantuml/svg/` | Markdown 中の PlantUML ブロックのソース |
| `drawioUrl: https://embed.diagrams.net` | 図の XML を iframe へ `postMessage` |
| `mapTileUrl` (OpenStreetMap) | 写真の GPS 座標 |
| `soundfontUrl` (WebAudioFont) | (ファイル内容は送らない) |

- 方向: 自ホスト構成 (PlantUML サーバをコンテナで同梱 / drawio セルフホスト) を既定にするか、
  初回セットアップで明示的に opt-in させる。少なくとも設定画面に
  「外部送信が発生する機能」として明記する。

## [x] ✅ 19. `whisper_service` の内部トークン比較だけ非定数時間 (B-7)

> ✅ 2026-09-13: `check_token` を `crate::common::util::constant_time_eq` に置き換えた。

重要度: 低 / 1 行。

[`workers/whisper_service.rs:59`](../../apps/backend-rs/src/workers/whisper_service.rs#L59)
の `if provided != expected`。他は全て `constant_time_eq` (Rust) /
`hmac.compare_digest` (Python) に揃っているのにここだけ素の `!=`。
トークン未設定時は 503 で fail-closed なのは正しい。

- 方向: `crate::common::util::constant_time_eq` に置き換える。

## [x] ✅ 20. OIDC に PKCE がない (B-8)

> ✅ 2026-09-13: `login_handler` が `PkceCodeChallenge::new_random_sha256()` を認可 URL に付け、verifier を暗号化 Cookie `rag_pkce` に保存。`callback_handler` は `set_pkce_verifier` で code 交換し、Cookie 欠落は 400。ログアウト時の Cookie 掃除にも追加。実 IdP(authentik)との往復は本番でのログインで確認する(ヘッドレスからは不可、35 参照)。

重要度: 低。

[`api/auth.rs:414`](../../apps/backend-rs/src/api/auth.rs#L414) は `CsrfToken::new_random` と
`Nonce` は使っているが `set_pkce_challenge` / `PkceCodeVerifier` がない。
confidential client (client_secret あり) なので必須ではないが、認可コード横取りへの多層防御として推奨。

## [x] ✅ 21. `sandbox` なしの iframe が 11 箇所 (B-10)

> ✅ 2026-09-13: EmulatorJS 2 箇所に `sandbox="allow-scripts allow-same-origin allow-pointer-lock allow-downloads"` + `allow="autoplay; gamepad; fullscreen"` (ヘッドレス Chrome で sandbox 有無ともコアが起動することを確認)、外部サイト 2 箇所 (`MediaInfoSheet` の OSM 埋め込み / `DrawioPreview`) に `sandbox` + `referrerPolicy="no-referrer"`。PDF 3 箇所は計測の結果 `sandbox` 不可 (下記)、Collabora / Scratch は設計上不可 — この 5 箇所は直前行の `// no-sandbox:` コメントで理由を明記し、`iframeSandbox.test.ts` で全 iframe を固定。

重要度: 低。2026-09-12 の実測で iframe は 20 箇所、うち `sandbox` 付きは 9 箇所。
**2026-09-13: 20 箇所のうち `sandbox` 付き 15 / 理由付きで無し 5** (PDF 3 + Collabora + Scratch)。
`Viewers/__tests__/iframeSandbox.test.ts` が「`sandbox` があるか、直前行に `no-sandbox:` の理由があるか」を
全 `<iframe>` に対して固定している (理由付き 5 件のファイル一覧も明示的に列挙)。

| 箇所 | 中身 | 評価 |
| --- | --- | --- |
| `FullPreviewOverlay.tsx:1804,1821` | `/emulator.html?rom=...` (EmulatorJS) | 同一オリジンで大きな JS を走らせる。ROM はデータなので直接の XSS ではない |
| `PdfPreview.tsx:62` / `AiPdfPreview.tsx:96` / `EmbeddedImagePreview.tsx:156` | ユーザーの PDF | ブラウザ内蔵 PDF ビューアは別途サンドボックス済み。**`sandbox` を付けると Chrome はビューアを起動しない** (`allow-scripts allow-same-origin` を含むどの値でも「ブロックされた文書」のプレースホルダになる。Chrome 139 でヘッドレス計測、2026-09-13)。`no-sandbox:` 理由コメントで据え置き |
| `MediaInfoSheet.tsx` / `DrawioPreview.tsx` | 外部サイト | 上の 18 (外部サービスへの送信) 参照 |
| `DocumentPreview.tsx` / `ScratchPreview.tsx:283` | Collabora / 同梱 scratch-gui | 機能上サンドボックス不可 |

- 補足: サーバ側の `Content-Security-Policy: sandbox` は
  `image/svg+xml` / `text/html` / `application/xhtml+xml` / `text/xml` / `application/xml` のみに付く
  ([`api/files.rs:117`](../../apps/backend-rs/src/api/files.rs#L117) `is_active_content_type`)。
  それ以外の MIME で active content を仕込む余地がないか、`media_types.rs` の拡張追加時に
  セットで確認する運用が要る。

## [ ] 22. OIDC の admin 判定が検証済みクレームを使っていない (9-3)

重要度: 低 / **実害なしと再評価済み**。

[`api/auth.rs:431`](../../apps/backend-rs/src/api/auth.rs#L431) `has_oidc_admin_role` /
`decode_jwt_payload` — 直前に `id_token.claims()` で署名検証したのに、同じトークンを
手で base64 デコードし直している。呼び出し (`auth.rs:644`) の直前に
`id_token.claims(&client.id_token_verifier(), &nonce)` で署名と nonce を検証済みの同一トークンを渡しており、
値は IdP のトークンエンドポイントから TLS で受け取ったもの。
Cookie 由来の `rag_id_token` に対しては呼ばれていない (呼び出しは 1 箇所のみ) ため実害はない。

- 方向: 可読性の問題として、`openidconnect` の `AdditionalClaims` に `groups` / `roles` を
  型付けすれば約 40 行が消え、検証済みの値だけを使う形になる。優先度は低い。

---

## 実機確認が残っている修正

09-06 で修正したが動作を実機で見ていないもの。コードの問題ではなく**確認作業**。

- [ ] **5-8** WOPI ハンドラの共有 (`share_`) 経路 — パスワード付き共有を Collabora で開く / 長時間編集の保存
- [ ] **7-1** X3D プレビューの iframe sandbox 化 — 外部テクスチャ付き X3D で表示確認
- [ ] **8-4 / 8-5** systemd ハードニング / Caddy セキュリティヘッダ —
      次回 `async-setup.sh` 実行後にサービス起動と Caddy の検証
- [ ] **5-5** セッション Cookie の期限・世代 — デプロイ直後の全員再ログインを確認
- 運用メモ: 新しい秘密 `FS_SHARE_COOKIE_SECRET` は次回セットアップで自動生成される。
  それまでは共有 / 公開ページのパスワード Cookie がバックエンド再起動で失効する (WARN ログで通知)。

---

## バックエンド構造

## [ ] 23. SQLite が全ストアで `Mutex<Connection>` の単一接続 (3-3)

`stores/*.rs` の各ストアが読み取り用に `Mutex<Connection>` を 1 本ずつ持つ
([`metadata_store_sqlite.rs:92`](../../apps/backend-rs/src/stores/metadata_store_sqlite.rs#L92)、
[`media_metadata.rs:93`](../../apps/backend-rs/src/stores/media_metadata.rs#L93)、
[`task_queue_store.rs:52`](../../apps/backend-rs/src/stores/task_queue_store.rs#L52) ほか)。
WAL を有効にしているのに**読み取りの並列性を捨てている**。

上の 4 (共有 writer と async ハンドラの同期呼び出し) が書き手側の話なのに対し、こちらは読み手側。
2026-09-12 の全体監査で、この 1 本のミューテックスの上に
「FUSE read ごとの `get_inode`」「一覧ごとの再帰サイズ集計」「写真 API の全件走査」が
乗っていることが分かった —
[whole-repo-audit-2026-09-12.md](whole-repo-audit-2026-09-12.md) の #1 / #2 / #3。
接続プール化はそれらの前提になる。

- 方向: 読み取り専用接続プール (`Vec<Mutex<Connection>>` のラウンドロビンで足りる) +
  書き込み 1 本。`Database::open_reader()` が既にあるので、プールの生成自体は数行。

## [ ] 24. `lock().unwrap()` が 77 箇所 (3-4 / 9-6)

どこか 1 スレッドがロック保持中にパニックすると、以後そのロックを取る全リクエストが
パニックの連鎖になる。09-10 時点の 196 箇所から 77 箇所まで減っているが、内訳は変わった。

現在の上位: [`workers/ffmpeg_worker.rs`](../../apps/backend-rs/src/workers/ffmpeg_worker.rs) 21 /
[`workers/image_upscale_worker.rs`](../../apps/backend-rs/src/workers/image_upscale_worker.rs) 12 /
`vfs/file.rs` 8 / `storage/local_fs_backend.rs` 7 / `storage/google_drive_backend.rs` 7。
(`photo_store` / `task_queue_store` は既に解消済み。)

- 方向: `parking_lot::Mutex` (ポイズニングなし) への切り替えが最も安価。上位 2 ファイルから着手。

## [ ] 25. ロギングが手書き JSON の `eprintln!` / `println!` (計 217 箇所) (3-5 / 9-4)

`eprintln!` 147 + `println!` 70。対して `tracing` のマクロ利用は **8 箇所**
(09-10 時点は 392 箇所 / tracing 7 箇所)。
`tracing` / `tracing-subscriber` は依存に入っており、`rag_index_worker` の `main` では
`tracing_subscriber::fmt()` を初期化までしているのに、そのワーカー自身も `eprintln!` で書いている。

- 方向: `tracing-subscriber` の JSON フォーマッタに寄せれば
  手書きの `serde_json::json!({"level": ...})` を全廃できる。
  `system.rs` / `main.rs` に残る `println!` デバッグ出力もこれで解消する。

## [ ] 26. 環境変数の直接読み取りが 164 箇所 (3-7)

`QDRANT_URL` / `FS_INTERNAL_API_TOKEN` などを複数箇所で個別に `std::env::var`。
`OnceLock` でキャッシュしている例
([`api/util.rs:40`](../../apps/backend-rs/src/api/util.rs#L40) `physical_storage_acl_bypass_enabled`)
と毎回 `environ` を線形探索している例 (`trace_enabled()` はチャットのイベントごとに呼ばれる) が混在している。

**併せて**: 2026-09-12 の全体監査で、`async-setup.sh` の `settings_table` と実装が
両方向にずれていることが分かった — コードが読むのに表にない **37 件**
(`FS_PHYSICAL_STORAGE_ACL_BYPASS` / `FS_CORS_ALLOWED_ORIGINS` /
`FS_COLLABORA_ACCEPT_INVALID_CERTS` を含む) と、表にあるのに誰も読まない **5 件**。
詳細は [whole-repo-audit-2026-09-12.md #10](whole-repo-audit-2026-09-12.md)。

- 方向: 起動時に 1 回パースして `ApiState` に載せる。同時に
  「コードが読む env 名 ⊆ `settings_table`」を CI で検査すれば以後ずれない。

---

## フロントエンド構造

## [x] ✅ 27. ESLint の残 warning: `any` 260 件と `only-export-components` 12 件 (3-10)

> ✅ 2026-09-13: context 7 モジュール (`ShareContext` / `photoShared` / `UserContext` / `ConfigContext` / `ConversionContext` / `FileUploadContext` / `ImageUpscaleContext`) を `theme/` と同じ `<Name>Context.ts` (context + hook) + `<Name>Provider.tsx` (Provider) に分割して `only-export-components` 0 件 → `error` に昇格。`no-explicit-any` は `eslint.any-baseline.json` (現状 `any` を含む 55 ファイル) の**外**を `error` にする段階導入 — 新規ファイル / 既存の clean なファイルに `any` を書くと lint が落ちる。締め方は baseline から該当パスを消すこと (足すのは禁止)。

[`eslint.config.js`](../../apps/frontend-web/eslint.config.js) の
`@typescript-eslint/no-explicit-any` / `react-hooks/exhaustive-deps` /
`react-hooks/set-state-in-effect` はいずれも `'warn'` なので `pnpm lint` は実質何も止めない。

ただし 09-10 以降に**独自の `'error'` ルールが 3 本入っている** — 生の `/api/` リテラル禁止、
`axios` の直接 import 禁止、グローバル `fetch` 禁止。この 3 本は実際に退行を止めている
(`api` パスのハードコードは現在 0 箇所)。つまり「全部 warn」ではなくなった。

- 2026-09-13: `react-hooks/exhaustive-deps` / `set-state-in-effect` / `unsupported-syntax` を
  全件解消したうえで **`error` に昇格**し、Unused eslint-disable も `error` にした
  (commit `06de005`、経緯は下の [フロントエンド設計](#フロントエンド設計) 節)。
  残る warning は `no-explicit-any` 260 と `react-refresh/only-export-components` 12 だけ (計 272)。
- `no-explicit-any` 260 の大半は型を提供しないライブラリとの境界 (three.js のローダー /
  x3dom / v86 / capstone / WebAudioFont) で、正しく直すには vendor の型を書くことになる。
  「間違いを隠している」類ではないので後回し。
- `only-export-components` 12 は `ShareContext` / `photoShared` / `UserContext` / `ConfigContext` /
  `ConversionContext` / `FileUploadContext` / `ImageUpscaleContext` が context + hook + Provider を
  1 ファイルに置いているため。直すなら `theme.ts` / `ThemeContext.ts` / `ThemeProvider.tsx` と
  同じ 3 分割 ([[theme-switching-architecture]])。開発時の Fast Refresh だけの話で本番挙動には無関係。
- 方向: `no-explicit-any` は新規ファイルだけ `error` にする段階導入 (`files:` を絞った
  override) が現実的。260 件を一度に消す作業にはしない。

## [ ] 28. 巨大コンポーネントの残り (3-11)

09-10 時点の 3 つのうち `FullPreviewOverlay.tsx` は **3,848 → 2,037 行 / useState 21** まで縮んだ。
残り 2 つ:

| ファイル | 行数 | useState |
| --- | --- | --- |
| [`FileExplorer.tsx`](../../apps/frontend-web/src/components/FileExplorer/FileExplorer.tsx) | 3,017 | 46 |
| [`PhotoExplorer.tsx`](../../apps/frontend-web/src/components/Photos/PhotoExplorer.tsx) | 2,551 | 46 |

`FileExplorer.tsx` の切り出し単位は上の 9 (`FileExplorer.tsx` のサイドバー詳細クラスタが未分離) に書いた。
`PhotoExplorer.tsx` は未分析。

- 方向: `useReducer` かカスタムフックへの分割。監査の「全部を一度に割ろうとしない」に従い 1 クラスタずつ。

---

## リポジトリ衛生

## [ ] 29. `git-update.sh` が無条件に `git add . && git commit -m "update"` (4-3)

運用判断。不要ファイルや秘密が混入しやすい。
「生成物が追跡されている」ケースと組み合わさると秘密混入が確実に起きる。

- 併せて: シェバンが `#bin/bash` (`!` 欠落) で、`#!` として機能していない
  ([`git-update.sh:1`](../../git-update.sh#L1))。

## [ ] 30. CI がない

`.github/` が存在しない。一方で Rust の `#[test]` / `#[tokio::test]` が **217 個**、
フロントの vitest が **22 ファイル / 310 ケース**、clippy の警告が **156 件**ある。
下の [フロントエンド設計](#フロントエンド設計) 節が「退行を止めている機構(消さないこと)」として挙げている
`styleConventions.test.ts` などは、人が手で `pnpm test` を打たない限り実際には何も止めていない。

- 方向: `cargo test` / `cargo clippy` / `pnpm test` / `pnpm lint` / `tsc -b` を回す
  最小のワークフロー 1 本。上の 17 (依存の脆弱性) の
  `cargo audit` / `pnpm audit --prod` もここに載せる。

## [ ] 31. `async-setup.sh` が 159KB・4,336 行・139 関数・21 ヒアドキュメント (4-4)

シェルと Python が 1 ファイルに混在しテスト不能。09-10 時点 (142KB / 133 関数) より増えている。

- 方向: 埋め込み Python を `scripts/` に独立ファイルとして出すだけでも大きく改善。
  `curl | sh` は rustup と ollama の 2 箇所 (公式手順どおりだがバージョン固定なし)。

## [ ] 32. Python 依存が完全未固定 (8-2)

重要度: 低。[`requirements.txt`](../../apps/ai-worker/requirements.txt) の全 14 パッケージに
バージョン指定がない。torch / torchvision / onnxruntime の組み合わせ問題は既に運用で踏んでいる
(Pascal 機の venv 再構築)。

- 方向: `pip-compile` で `requirements.lock` を生成しハッシュ固定。
  `install_worker_requirements.py` は既に index を切り替えているので、lock を index 別に 2 本持つ
  (cu126 / cpu の 2 index で `pip-compile` を回せる環境が必要)。

## フロントエンド設計

`frontend.md` (`frontend-progress.md` / `frontend-followup.md` / `frontend-remaining.md` /
`frontend-style-audit.md` を 2026-09-10 に統合したもの) を 2026-09-13 にコードと突き合わせ、
着手可能だったもの — 理由の消えた eslint-disable 8 件、react-hooks の警告 56 件、z-index の
第 2 の帯 — を修正 (commit `f42279b` / `06de005` / `eb8d514`) したうえで削除した。
ここには**未実装のもの**と、**意図的に見送った判断とその理由** (再監査で蒸し返さないため) を残す。

**到達点 (実測 2026-09-13)**: `pnpm lint` 0 error / 272 warning (上の 27) ・ `pnpm test` 23 files /
368 tests 全パス ・ 外部 CDN 実行時依存 0 ・ `/api/` リテラル / `axios` 直 import / 生 `fetch` 0
(ESLint で禁止) ・ 未定義トークン参照 / 未定義 `className` / 潰れたホバー 0 (テストで固定) ・
`style={{` 3,586 対 `className=` 735 ・ 3,000 行超のコンポーネントは `FileExplorer.tsx` 3,017 のみ (上の 28)。

**退行を止めている機構 (消さないこと)** — 新しい指摘を入れるときは、まずこの表のどれかで
機械的に捕まえられないかを見る:

| 機構 | 守っている不変条件 |
|---|---|
| `theme/__tests__/tokens.test.ts` | 全 `var(--x)` に書き手がいる / 両テーマが同じ集合を宣言 / 宣言した色は必ず参照される / 二重宣言なし / `--z-*` に同値なし・宣言順が昇順 |
| `theme/__tests__/contrast.test.ts` | 文字と背景のトークン組み合わせのコントラスト (両テーマ、半透明は下地に合成して計算) |
| `theme/__tests__/styleConventions.test.ts` | インラインがクラスの `:hover` を潰していない / `className` に定義がある / パーサ健全性 (JSX を TS のパーサで読む。正規表現版は「該当 0 件」と偽報告した) |
| `locales/__tests__/translationKeys.test.ts` | 静的キーの en/ja 存在と両 catalog の一致 |
| `Viewers/__tests__/registry.test.ts` | 拡張子索引が旧来の線形走査と全既知拡張子で一致 (宣言漏れの検出) |
| `utils/__tests__/fileExtensions.test.ts` | 拡張子表の重複・大文字混じり・ビューア間の競合一覧 (インラインスナップショット) |
| `preview-runtime/__tests__/reactEntry.test.ts` | 自己ホスト React エントリの re-export 列挙漏れ |
| `eslint.config.js` | `/api/` リテラル禁止 / `axios` 直 import 禁止 / 生 `fetch` 禁止 (`src/lib/api/**` のみ除外) / `react-hooks` 3 ルールと Unused eslint-disable は `error` |

**決着済みの判断 (蒸し返さない)**:

- **`style={{}}` 3,586 箇所の全面 CSS 化と寸法トークン (`--radius-*` / `--font-size-*`) は採らない**。
  「インラインでは表現できない」機能的な理由がある部分 (ホバー・フォーカス・モーダル外枠) は
  片付いており、残りはレイアウト値で、CSS へ移す利得が小さいわりに全画面の再検証が要る。
  **トークンだけ先に足すのも採らない** — `--space-*` 6 個は 7 回しか使われず (全部ユーティリティ
  クラス内、`--space-xl` / `--space-2xl` は 0 回) 使われないトークンが増えるだけ。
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

## [-] ⏸ 33. ビューア 89 ファイルのダーク固定 (段階移行の途中)

> ⏸ 2026-09-13: ビューアごとの目視 (CDP) 確認を伴う段階移行で、1 ビューアずつ別タスクとして進める。
> 本セッションではコード変更なし。

ビューア内の色リテラル約 1,400 箇所はもともと全部ダーク前提。`data-theme` は `:root` 限定にせず
**任意の深さでマッチ**するので、[`FullPreviewOverlay.tsx:1511`](../../apps/frontend-web/src/components/FileExplorer/FullPreviewOverlay.tsx#L1511)
と [`:1711`](../../apps/frontend-web/src/components/FileExplorer/FullPreviewOverlay.tsx#L1711) の
コンテナに `data-theme="dark"` を付けるだけで部分木のトークンがダーク側に再解決され、light でも
破綻しない。写真 / 動画 / 3D / コードのキャンバスがダークなのは Google Photos や VS Code と同じ慣習。

- 手順: ビューアを 1 つトークン化 → そのビューアが `data-theme="dark"` の外に出せるか確認、を繰り返す。
  全ビューアが移行し終わった時点で `FullPreviewOverlay` の 2 箇所の属性を外す。
- **移行と同時にやる残件** (今切り離すともう一度触ることになる):
  - 正方形アイコンボタン残 18〜28 箇所 (数え方で変わる。寸法 18〜56px・角丸 4/6/8/50%/999px)。
    テーマ移行済みのクローム部分だけ `.ui-icon-button--framed` / `--round` に寄せてある
  - レンジスライダー 3 箇所の `outline: 'none'` (`MMDPreview.tsx:527` / `VerticalResetSlider.tsx:27` /
    `MidiDAWPlayer.tsx:1827`。`::-webkit-slider-thumb` まで書く必要がある)
  - ホバー反応が無い `<button>` 244 / 415 (着手前 263)。残りはダーク固定ビューア内が大半
  - 上の 10 の 140 桁超の行 (長い行の 60〜84% が `style={{`)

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

## 統合時に落とした項目

`audit-remaining-2026-09-10.md` の未対応項目のうち、2026-09-12 にコードを確認して
**既に解消していた**もの。参照されても困らないよう理由ごと残す。

| 元番号 | 09-10 の記述 | 2026-09-12 の実態 |
| --- | --- | --- |
| B-9 | ai-worker の `GET /api/ai/status` だけトークン不要 | `require_internal_token` を呼ぶようになった ([main.py:406](../../apps/ai-worker/main.py#L406))。`/api/ai/device-status` も同じハンドラで保護されている |
| 7-2 | TSX ライブプレビューが esm.sh から React を読み込む | `vite.config.ts` の `tsxPreviewRuntimePlugin` が `react` / `react-dom` / `lucide-react` を自ホストの `/libs/tsx-preview` へバンドルする。`esm.sh` の参照は 0 件 |
| 3-9 | フロントエンドの自動テストが 0 件 | vitest が **22 ファイル / 310 ケース**。回していないのは別問題 (上の 30) |
| 3-12 | API クライアント層がない | `src/lib/api/`(client / paths / errors)が整備済み。生 `fetch` は `client.ts` 内の 1 箇所のみで、ESLint の `error` ルールが新規混入を止めている |
| 3-6 | 巨大ファイル (`rag_index_worker.rs` 6,321 行 / `photo_store.rs` 5,824 行 / `photos.rs` 5,347 行) | いずれも分割済み。最大は `api/shares.rs` 3,905 行。上の「コード構造」節に対応記録あり |
| 4-1 | 約 362MB のバイナリ資産が git 追跡下 | 追跡サイズ **441.5MB → 94.3MB**。履歴に残っている分は上の 11 (`.git` が 404MB のまま) |
