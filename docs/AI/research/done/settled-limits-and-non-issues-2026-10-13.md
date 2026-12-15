# 仕様として確定した制限と、問題ではないと判断したもの

**問題としては扱わない** もの。読んで確かめたうえで、指摘しない。

2026-10-13 に、常設の残課題表 remaining.md を廃止してこの文書に移した (本文は移しただけで、書き換えていない)。remaining.md の項目番号は、それまでのコードのコメントと過去の文書が指していた番号で、[docs/AI/README.md](../../README.md) の「remaining.md の廃止」に対応を書いた。

---

## 仕様として確定した制限 (問題としては扱わない)

- 管理者が作った共有リンク・公開ページは、管理者の権限で動く (SE-23、2026-10-12 の所有者の判断)。範囲の中で他の利用者が非公開にした子孫が匿名の訪問者に届くことも、書き込み可の共有で消せることも、受け入れる ([security-review-2026-10-12.md](../done/security-review-2026-10-12.md))。
- `RENAME_EXCHANGE` / `RENAME_WHITEOUT` は `EINVAL`。
- マウントの `fcntl` と `flock` のロックはカーネルの中だけで効く。FS は `FUSE_POSIX_LOCKS` を求めないので、
  `getlk`・`setlk` は届かない。同じ機械のプロセスどうし (端末・smbd) では効き、Web と WebDAV の書き込みとは
  突き合わせない (2026-12-15 に書き直した。前の「`setlk(F_OFD_SETLKW)` はヘルパースレッドで待つ」は届かないコードの
  話だった。fuse-terminal-audit-2026-12-15.md の F2)。
- FUSE 監査キュー (65536 件) が溢れた分はドロップして計数・警告する。
- FUSE 書き込み中のサイズは 1 秒間隔でしか inode 行に反映されない (getattr / lookup /
  flush / fsync / release では強制反映、書いた後に止まったハンドルは見回りが 0.5 秒ごとに書く)。
  Web の一覧表示だけ最大 1.5 秒ほど遅れる (PA-129)。
- ディレクトリ移動・同名移動では RAG を再インデックスしない (`rag_repath` で名前とパスだけ直す)。
- 文字起こしと動画フレームキャプションは blob 単位で RDB に持ち、保存時の (size, mtime) を
  指紋として付ける。再インデックスでは指紋が現在の inode と一致するときだけ再利用し、
  一致しなければ GPU 段をやり直す。size も mtime も変えない上書きは検出できない
  (rsync と同じ割り切り。FUSE 経由の書き込みは必ず mtime を更新する)。

---

## 問題ではないと判断したもの

読んで確認したうえで、指摘しないもの。

- **ai-worker のブロッキング処理** — `asyncio.to_thread` で正しくオフロードされている。
- **`stores/db.rs` の writer 設計** — `BEGIN IMMEDIATE` 統一と `WRITER_BUSY_TIMEOUT` (500ms) の
  根拠がコメントで明示されていて、判断が追える。
- **スキーマ設計そのもの** — `dir_entries` 単一正・`inode_paths` / `inode_visibility` の
  マテリアライズは筋がよい。
- **`public/emulatorjs` 296MB など** — git 管理外で GitHub Releases 配布
  (`scripts/web-assets-dist.sh`)。意図どおり。
- **W-1 FUSE のメタデータ問い合わせ / W-24 FsEvent の受け手ごとの `get_inode`** (2026-10-05 に測って閉じた) —
  `get_inode` は 1 回 15.7 µs、`get_path` は 6.1 µs (release、10 万 inode の一時 DB で 2 万回の平均)。
  `FileCreated` 1 件で受け手 7 本が引き直しても約 0.12 ms で、各ワーカーの実作業 (サムネイル・索引) に比べて小さい。
  dev の FUSE の `lstat` は、属性の TTL (1 秒) が切れた後で 1 回 49〜79 µs、TTL の中で約 4 µs (自分で作って消した 500 ファイル)。
  inode のキャッシュで削れるのは切れた後の 3 分の 1 ほどで、書き込みの経路のどれかが無効化を漏らすと古い ACL を返す。
  カーネルのキャッシュの能動的な無効化で TTL を上げる案は、認証ありの構成では非公開の inode を TTL 0 で返す (PA-132) ので、
  効くのは公開のファイルと無認証の構成だけで、`inval_entry` のデッドロックの危険と釣り合わない。
  `git status` のような同じ木の繰り返しの `stat` が遅いという実害が出たら、そのときに測り直す。
