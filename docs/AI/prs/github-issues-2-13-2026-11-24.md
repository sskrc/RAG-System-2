# GitHub Issue #2〜#13 の対応 (2026-11-24)

調べたこと: `github-issues-2-13-triage-2026-11-24.md` (research)。直し方と進み: `github-issues-2-13-2026-11-24.md` (plan)。
Issue の主張は、直す前にコードで 1 つずつ確かめた。誤りの主張と、直すと製品が悪くなるものは直していない (理由は research)。
Issue ごとに 1 コミットにした。

## 変えたこと

### 安全 (#2〜#7)

- **#2 チャットの添付** (`9c3e5310`): 保存した mime は利用者が送った値なので、小文字にして `;` の前だけを取り、
  ラスタ画像・音声・動画の許可の表に当たるものだけを inline にする。`image/SVG+xml`・`image/x+xml`・
  `image/png, text/html` はダウンロードになる。`serve_attachment` の答えには常に `Content-Security-Policy: sandbox`。
  公開の会話の共有も同じ関数を通る。
- **#3 ブラウザの道具** (`1c20c46a`): `browser_navigate` は、会話が何かを読んだ後は、アドレス全体を見せる確認のカードを出す。
  `browser_preview_html` はカードを出さず、開く前にその利用者のブラウザの通信を WISP の口で止める
  (`BrowserNetwork`: 開いていた接続を閉じ、新しい接続を断る)。開け直すのは `browser_navigate` だけ。
- **#6 一括操作と SSE** (`a6d140b7`): 一括移動と空のフォルダの作成は 1 回 1000 件まで (画面は分けて送る)、処理は `spawn_blocking`。
  長く開く SSE 4 種は利用者ごと・種類ごとに 16 本まで。ログの SSE は、接続ごとに毎秒 SQLite を読むのをやめ、
  監査の書き手がバッチを書いたら読む。
- **#5 Collabora の中継** (`7ed4d413`): ホストと口の形でない X-Forwarded-Host は `data-host` に書かない。
  502 の本文は決まった文 (詳細はログだけ)。
- **#4 Collabora の枠** (`0ad20983`): `allow` は `autoplay` だけ。
- **#7 ビューア** (`fa5aaf68`): v86 の円盤は、このサーバーの中身の道だけ (`resolveContentUrl`)。
  draw.io は自分の枠の知らせだけ (`evt.source`)。LaTeX の置き換えの印は私用領域の文字で、入力から先に消す。

### 不具合 (#8・#10・#11)

- **#10** (`788bba21`): 撮影日時の切り出しは先頭 19 バイトが ASCII のときだけ (`é` を含む EXIF で worker が panic していた)。
  古いベクトルの削除と写真のキューの完了・失敗の失敗を記録する。アルバムに足すときの資産の二重の読みをやめた。
  外部マウントの比較の時刻の表を刈る。`McpLease::drop` は全体のロックを持ったまま最大 2 秒待たない
  (終わりかけの名前だけを待たせる)。
- **#11** (`68729412`): DjVu の読み込みの失敗で永久に待つのを直した・Viewer の `destroy()`。tsx のプレビューの誤りは `textContent`。
  モバイルの自動同期はログインしているときだけ。`git-update.sh` は対象のパスだけをコミットする。
  `apply-config` は `AI_CHAT_CODE_SANDBOX` の false→true を断る。古い記述 4 つ。
- **#8** (`419deb9c`): モバイルのダウンロードは転送を追わない。

### セットアップと CI (#9、`a579e403`)

- TOML の `[env]` の名前はシェルの変数名の形だけ。`PATH`・`LD_*`・設定表の名前などを断る。
- compose の秘密は YAML の文字列として書く (`$` は `$$`)。`/root/rag-dev.env` は 0600・root。LDAP の待ちは引数で渡す。
- CI の action を 40 桁の SHA に固定し、shellcheck-py をハッシュで入れる。

### 片付け (#12) と分割の方針 (#13)

- 使われない Cargo の依存 15 件と harness の `ts` feature、`ModelKind` (束) と `kind`・`rows`・`up` の欄、
  `host_tools.rs` の古い `allow(dead_code)`、生成元の無い `admin.generated.ts`・`sessionTokens.generated.ts`、
  今の構成で動かない `rag-score-distribution*.py` を消した。`standaloneChatHost.ts` は試験の手伝いへ移した。
- git の外の残骸を消す操作は `user-actions-2026-11-24.md` の U15 にした (追跡していない物は消さない決まり)。
- #13 は `backend-large-file-split-2026-11-24.md` (plan/open) に段 S1〜S8 として書いた。分割はまだ。

## 確かめたこと

- `cargo test -p fs --lib` (変えた所の各モジュール)・`ai-chat-base`・`ai-harness`・`ai-host-contract` の試験。
  `cargo check --workspace --all-targets`・`cargo clippy --workspace --all-targets -D warnings` が 0 件。
- 画面: `tsc -p tsconfig.app.json --noEmit` 0 件、vitest (`src/chat`・`src/components/Config` の 939 件、変えたビューアと hooks の試験)。
- モバイル: `flutter analyze` 0 件。
- スクリプト: `git-update.sh` は試しのリポジトリで、`load_toml_config.py` は試しの TOML で、`check-settings-registry.sh`・
  `check-doc-links.py`・shellcheck (`scripts/check-shell.sh`) を流した。shellcheck の fm-audio の指摘と
  `RAG_SYSTEM_MCP_UID_CLAIMS` の SC2034 は、この変更の前からある。
- 実機 (dev の画面・Collabora・ブラウザの道具・モバイルの端末) では確かめていない。`McpLease` の root の試験はこの機械では飛ぶ。
