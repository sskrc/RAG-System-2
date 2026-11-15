# 変換器と MCP の小さな欠陥 3 件 (46e)

方針: [security-leftovers-fixes-2026-10-30.md](../plan/done/security-leftovers-fixes-2026-10-30.md) の 46e。調査: [security-leftovers-remaining-2026-10-31.md](../research/open/security-leftovers-remaining-2026-10-31.md) の 46「GPU と変換器」。

## 1. realesrgan の CPU 指定

欠陥: `services/user_jobs/upscale.rs` の `run_realesrgan_attempt` は、CPU モードで `-g -1` を渡していた。realesrgan-ncnn-vulkan にこの値の意味は無く `invalid gpu device` で終わるので、`AI_IMAGE_UPSCALE_DEVICE_POLICY=cpu` と `AI_IMAGE_UPSCALE_ALLOW_CPU_FALLBACK` の CPU 側は、どちらも動かなかった (この精査より前からの欠陥)。

直し方 (設定で選べなくするのでなく、CPU で動く道を作った): ncnn は Vulkan の装置の 1 つとして Mesa のソフトウェア実装 (lavapipe、`mesa-vulkan-drivers` の `lvp_icd.json`) を使える。CPU モードは GPU を付けない converter (私有の `/dev`、グループ無し) で、Vulkan のローダーを `VK_ICD_FILENAMES` でこの 1 つに固定し、`-g 0` で動かす。入っていなければ「ソフトウェアの Vulkan が要る」と答えて失敗する。`setup/container/10-packages.sh` が `mesa-vulkan-drivers` を入れているので、構成の変更は無い。

確かめ方:
- dev のコンテナで、実機の realesrgan を `-g -1` で動かすと `invalid gpu device`。`VK_ICD_FILENAMES=…/lvp_icd.json` と `-g 0` では llvmpipe を 0 番の装置として拾い、出力ができる (小さい画像で 45 秒。シェーダのコンパイルで遅い。GPU のある経路より桁違いに遅いので、既定は変えない)。
- 試験 `the_cpu_mode_runs_the_model_on_the_software_device`: `-g -1` が無いこと・`VK_ICD_FILENAMES` を渡すことの検査、ICD の探し方、lavapipe とバイナリがあれば本物の converter 経由で 8x6 → 16x12 の 2 倍拡大。

## 2. MCP の私有の `/dev` に `/dev/pts`

欠陥: `ai_chat/mcp.rs` の `STDIO_PRIVATE_DEV` は、stdio の MCP サーバーに null・zero・full・random・urandom・tty・fd・shm だけの `/dev` を渡す。`/dev/pts` と `/dev/ptmx` が無いので、pty を開くサーバーは動かなかった。

直し方: 同じ私有の `/dev` に、この mount namespace 専用の devpts (`mount -t devpts` は常に新しい instance になる) を `/dev/pts` として載せ、`/dev/ptmx` を `pts/ptmx` への link にした。サーバーが取る pty はこの instance のもので、コンテナの pty は見えない。`nosuid,noexec`・`max=256`・利用者にグループが無いので `gid` は付けない。GPU の node などのほかの出入りは広げていない。

確かめ方: 試験 `a_stdio_server_has_a_dev_of_its_own` (root で動く) に、`/dev/pts` の中が `ptmx` だけ・`/dev/ptmx` が `pts/ptmx` への link・サーバーの利用者で `os.openpty()` が通ることを足した。コンテナの GPU・fuse などが無いことの検査は元のまま。

## 3. `AI_EDIT_BACKUP_DIR` の symlink

欠陥: `ai_chat/safety.rs` の `write_backup_file` は `create_dir_all(root)` で作り、root とその途中の link を辿った。運営者が決めた先が (途中で) link だと、AI の編集前バックアップ (他人のファイルの写しと、パスを書いた索引) が link の指す先に書かれた。

直し方: `AI_EDIT_BACKUP_DIR` で決めた先だけ、`refuse_link_in_path` で根と途中の部品が link なら断り、操作を止める (バックアップが取れないときの既存の扱いと同じ)。まだ無い部品は、そこまでで確かめる。ストレージプールの下とデータディレクトリの下の既定の先は、運営者が決めたものでなくシステムの構成 (`/data` が link など) を通ることがあるので、対象にしない。`edit_backup_root` は `BackupRoot { path, own_fallback, operator_chosen }` を返す。

確かめ方: 試験 `a_linked_backup_directory_is_refused` (普通の道・まだ無い道は通り、根が link・途中が link は断り、link の先に何も作られない)。`only_the_fallback_backup_root_is_made_private` は新しい形に合わせた。`cargo test -p fs --lib ai_chat::safety` が通る。

## 残ったこと

- 変換器の CPU モードは遅い。速くはしていない。
- 途中の link の検査と作成の間の差し替え (TOCTOU) は、運営者が決めた先の途中に他人が書ける場合に限る。その先を他人が書けない構成が前提。
