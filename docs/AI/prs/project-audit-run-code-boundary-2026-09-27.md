# 監査の段 3: run_code と AI の操作の境界 (2026-09-27)

方針: [project-audit-fixes-2026-09-26.md](../plan/open/project-audit-fixes-2026-09-26.md) の段 3。
調査: [project-audit-2026-09-25.md](../research/open/project-audit-2026-09-25.md) の PA-5・PA-52・PA-54・PA-17 (直したので本文から消した)。

## 入ったもの

| 項目 | 何を変えたか | どこ |
| --- | --- | --- |
| PA-5 (critical) | 成果物の収集は、`DirEntry::file_type()` (リンクを辿らない) で通常ファイルだけを候補にする。読むときは `O_NOFOLLOW \| O_NONBLOCK` で開き、開いたハンドルの fstat で通常ファイルかと大きさを確かめ、読み込みも上限 +1 で止める (`read_regular_file_capped`) | `common/code_sandbox.rs` |
| PA-52 | `read_capped(path, cap)` を作った: 開いたハンドルの長さで先に断り、読み込みも cap+1 まで。`collect_inputs` は inode.size を残りの予算と比べてから、これで読む | `ai_chat/fs_helpers.rs`、`ai_chat/run_code.rs` |
| PA-54 | `open_original_file` の画像は `read_capped` で読み、64 MiB (か `AI_CHAT_DIRECT_IMAGE_MAX_BYTES` の大きい方) を超えるものは読まずに断る | `ai_chat/fs_helpers.rs` |
| PA-17 | `ensure_conversion_output_writable`: 変換結果の置き場 (変換元の親) に書き込み権を要求する。確認カードを出す前と実行時の両方で呼ぶ | `ai_chat/operations.rs`、`ai_chat/tools.rs` |

## 判断

- **PA-5 は、候補の選び方と開き方の両方で止めた。** 実行が終わってから収集するまでの間に、コンテナの中のものがファイルをリンクに差し替える余地を残さないため。
  開くときの `O_NONBLOCK` は、リンクではなく FIFO を置かれた場合に open が止まらないようにするため (通常ファイルには効かない)。
  ハードリンクは bind mount をまたげないので、コンテナから作業ディレクトリの外の実ファイルは指せない。
- **PA-54 は縮小ではなく上限で断る形にした。** 方針では「上限を超えたら解析用の縮小画像を使う」とした。
  しかし既存の縮小 (`prepare_indexable_image_bytes`) は元の全体をデコードする作りで、読み込みを避けられない。64 MiB を超える原本は RAW や巨大な TIFF で、
  モデルに渡すには縮小コピーを別に用意してもらう方が確実なので、そう案内する。

## 確認

- 単体テスト: 収集がリンク・FIFO・上限超えを捨てること、`read_capped` の境界、変換先の書き込み権 (他人のフォルダの読み取りだけでは断られ、所有者は通る)。
- 実際のサンドボックスで、`os.symlink('/etc/hostname', …)` と `/etc/rag-system/backend.env` へのリンクを作るコードを走らせ、成果物に入らないことを確かめるテストを足した
  (rag-system-dev では skip されずに実行された)。ログの規約テストの許可リストの数も合わせた (skip の告知の eprintln が 1 行増えた)。
- `cargo test --lib` 499 件通過。release ビルドを入れて rag-backend を再起動した。
