# 残課題 (2026-09-12)

## VFS

`vfs-fsevent-audit.md` / `vfs-fsevent-coverage.md` / `vfs-sqlite-busy.md` の指摘は
2026-09-12 に実装・検証済み（commit `dc7433c`, `b87e638`）のため元文書は削除した。
ここには**実装後も残っている問題だけ**を書く。進捗は 1 件直すごとに ✅ にすること。

検証環境: `rag-system-dev`（`/mnt/rag`、DB は 2026-09-12 に新スキーマで再作成済み）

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

## [ ] 10. 140 桁超の行が 1,337 行(インラインスタイル由来)

`Dashboard.tsx` 103 行 / `VensimPreview.tsx` 91 行 / `UnifiedConfigForm.tsx` 89 行ほか。
監査 E-6 で原因を確認済みで、長い行に `style={{` を含む割合は **60〜84%**。
つまりこれは独立した問題ではなく `style={{}}` 3,585 箇所の見え方。

**先に決着がついていること(蒸し返さない)**:

- **インラインスタイルの全面 CSS 化はやらないと決めてある**(2026-09-10 の第 2 巡、[frontend.md](frontend.md) /
  [[component-class-vocabulary]])。`padding` の上書き 50 箇所は 3 段階が drift したのではなく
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

## [ ] 11. `.git` が 404MB のまま(履歴の書き換えが未実施)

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

