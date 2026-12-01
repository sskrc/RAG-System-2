# チャットから画像の背景を消す (AI-Router の BiRefNet) と dev・demo・LAN 用のコンテナ (2026-12-01)

利用者の依頼 (12-01): 「画像の背景削除ツールが AI ルータに入ったので AI がそれを呼び出せるようにする。demo および dev を最新バージョンにする。
dev と全く同じ設定 (AI ルータのトークンなども同じ。マウント先などは変える) で 192.168.1.62 からアクセスする前提のコンテナを立ち上げて。
0.0.0.0 の適当なポートで公開する」。

AI-Router の側: `birefnet-background-removal-2026-12-01.md` (BiRefNet・`POST /v1/images/background-removal`)、
`release-v0-10-0-2026-12-01.md` (Release)。透過の画像の調査は `transparent-image-generation-2026-12-01.md` (research、この道具で道ができたので done へ移した)。
実装の記録: `chat-background-removal-2026-12-01.md` (prs)。

## 決め

| 問い | 決め | 理由 |
| --- | --- | --- |
| 道具の名前 | `image_remove_background` | `image_upscale` と並ぶ。`remove_background` は 3D の道具の欄の名前なので避けた |
| 呼び方 | 同期の `RouterSide::remove_background` (場所を取ってから `ai-router-client` の `remove_background`)。ジョブにしない | AI-Router の API が同期 (1 枚 1〜2 秒)。`speak` と同じ形: 答えのバイトを作業の置き場に書き、`keep` で `Kind::Image` |
| 欄 | `target` (必須)・`output` (`rgba`・`mask`、AI-Router が言ったもの)・`background_removal_model` (AI-Router が言ったモデル) | 外れた値は頼む前にモデルが直せる誤りにする (`image_upscale` と同じ) |
| 出す条件 | AI-Router が `background-removal` を使えると言い (`router_offers`)、置き場に空きがある | 言っていなければ出さない |
| 入力の上限 | 64 MiB (AI-Router の 1 枚の上限)。答えは置き場の残り (`scratch.cap()`) まで | 読む前に大きさで断る |
| AI-Router が言ったことの通り道 | `Reachability::background_removal` (ハーネス、既定は `None`)・`ChatReach::background_removal`・`Liveness::background_removal` | `mesh_engines` と同じ形 |
| 新しいコンテナ | 本番の形 (`./async-setup.sh rag-lan.toml`、`LXD_CONTAINER_NAME = "rag-system-lan"`)。`rag-dev.toml` の値をそのまま写し、待ち受け `0.0.0.0:28100`・`29100`、公開の URL `http://192.168.1.62:28100`・`:29100` (利用者が 192.168.1.62 がブラウザで打つ URL と答えた)、実ファイル `~/rag-system-lan-data` | 2 つ目の `--dev` は同じ作業ツリーと root の `node_modules` を分け合う。設定は git の外 |
| SMB | 新しいコンテナでは切る (`FS_SMB_ENABLED = false`) | SMB の口は 445 に固定。`0.0.0.0:445` は dev の `100.89.33.65:445` とぶつかり、LXD の proxy が立たない。「dev と同じ」から外れる唯一の値 |

## 進捗

| 段 | 中身 | 状態 |
| --- | --- | --- |
| C1 | AI-Router v0.10.0 を取り込む (マニフェスト・`vendor/`・`package.json`・`pnpm-lock.yaml`・`Cargo.lock`・網羅の `match`) | ✅ 2026-12-01 (網羅の `match` は無く、コンパイルはそのまま通った) |
| C2 | 道具 `image_remove_background` (`turns/cutout.rs`・`media.rs`・`services.rs`・通り道)、試験 | ✅ 2026-12-01 |
| C3 | 画面 (`chatTools.generated.ts`・`ja.json`・`en.json`)、文書 (`AI_Chat.md`) | ✅ 2026-12-01 |
| C4 | dev を最新に (`./async-setup.sh --dev rag-dev.toml`) | ✅ 2026-12-02 00:21〜 (`05e835d4`、インストーラ全体 2 回、どちらも終了コード 0) |
| C5 | demo を最新に (`./async-setup.sh rag-demo.toml`) | ✅ 2026-12-02 (`0096f1a9`。2 回目は lockfile の `version` の取り残しで `pnpm install` が落ち、直して 3 回目で通った) |
| C6 | 新しいコンテナ `rag-system-lan` を立てる | 立てた (12-02 00:48、15 分 55 秒、終了コード 0。dev の設定 DB の値も写した) が、192.168.1.62 からのログインはまだできない。残りは user-actions の U25 へ移した |
| C7 | 3 つで `background-removal` が up で、道具が出ることを確かめる | ✅ 3 つとも AI-Router が同じトークンで `background-removal` を `up` と答え、dev からルーター経由の本物の切り抜きが通った。道具が出ることはログインの要らない demo の `/api/fs/ai/chat/capabilities` で見た。チャットでモデルに呼ばせる確認は user-actions の U24 へ移した |
