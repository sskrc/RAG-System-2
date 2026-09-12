# VFS — 残課題 (2026-09-12)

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
