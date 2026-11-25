# demo を c9a792c0 に上げた (2026-11-25)

demo (`rag-system-demo`) を `1179717c` から `c9a792c0` に上げた。コードは変えていない。間のコミットは 33 件 (出典・Issue #2〜#13 の修正・サムネイルの正方形・会話のファイルを RAG のビューアで開く ほか)。

## 入れる前に見たこと

- DB: `1179717c..c9a792c0` で `apps/backend-rs/src/stores/schema/` に差が無い。DB には手を入れていない。
- AI-Router の版 (`ai-router-assets.manifest.json`) も変わっていない。
- ホストの空きメモリ (`MemAvailable`) が 5.6 GB しかなかった。/tmp (tmpfs) に古いセッションの作業場所が溜まっていたので、利用者の許可を得て 3 つを消した。ai-router の 11-16 のもの 3.2 GB・RAG-System の 11-21 のもの 3.0 GB・11-15 のもの 1.0 GB。消した後は 15.6 GB 空いた。

## 流したこと

- demo に 11 GiB の枠 (`limits.memory`) を付けて `./async-setup.sh rag-demo.toml` を 1 回流した。4 分 46 秒、終了コード 0。
  - 前回と前々回は 8 GiB の枠で、画面のビルドと Rust のビルドが同時に走って OOM になり、画面だけを先に作る手順が要った。今回は 11 GiB の枠とホストの空きで、両方が同時に通った (画面 2 分 37 秒・Rust 3 分 37 秒)。
- 終わってから枠を外した。
- demo が止まっていたのは、サービスが入れ替わる 12:45 ごろの短い時間だけ。

## 確かめたこと

- `/api/fs/system/version` は `c9a792c0` (dirty なし) を返した。
- `rag-backend`・`rag-index-worker`・`caddy` は active。起動のログにスキーマの不一致は出ていない。
- `http://192.168.5.3:28090/` と `https://demo.rag-system.reach-world.net/` は 200。
- `/api/fs/ai/chat/capabilities` で AI-Router は `up`。
- 画面のバンドル (`/var/lib/rag-system/frontend/bundle`) は 12:45 に作り直された。
- 本物のモデルでのチャットは試していない。demo はログインなしで公開されていて、確かめで作った会話が残るため。
