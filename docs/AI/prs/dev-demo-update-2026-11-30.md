# dev と demo を最新にした (2026-11-30)

利用者の指示 (11-30): 「新しい AI-Router にして dev と demo を最新に」。GPU (CDI) の件は直さずに進める、demo は一時的に止まってよい、
`/tmp` の古い作業場所は消してよい、と決まった。

## 入れたもの

| | 前 | 後 | いつ |
| --- | --- | --- | --- |
| dev (`rag-system-dev`) | 14:09 のビルド | `1093bd75` | 21:18 にインストーラ全体 (`./async-setup.sh --dev rag-dev.toml`、8 分 13 秒、終了コード 0)。その後 22:26・23:24 にインストーラの dev の段 (`--phase dev`) で今日の直しを入れた |
| demo (`rag-system-demo`) | `c9a792c0` (11-25) | `1093bd75` | 23:33 (`./async-setup.sh rag-demo.toml`。4 回目で通った。下の「流した回」) |
| AI-Router の取り込み | v0.8.0 | v0.9.0 | `ai-router-v0-9-0-adoption-2026-11-30.md`。ai-router-dev は別のセッションが 20:44 に HEAD (v0.9.0 の後) にしていた |

## GPU

- `rag-dev.toml`・`rag-demo.toml` (どちらも git の外) に `ENABLE_GPU = "none"` を書いた。LXD 5.21.10 の CDI の不具合で、GPU を付けたコンテナは
  起動しない (`lxd-cdi-gpu-start-fails-2026-11-28.md`)。インストーラはコンテナを止めて GPU を付け直すので、`auto` のままでは止まったまま戻らない。
- dev と demo は GPU なしで動いている (ffmpeg の HW 加速はソフトウェアに落ちる)。直ったら 2 つの行を消す (`lxd-cdi-gpu-fix-2026-11-30.md` の G6)。

## demo の DB

- `ai_chat_messages`・`ai_chat_schedules` の表と索引 1 つが今の `metadata.sql` と違い、新しいバイナリは開かない (11-26・11-28・11-30 の変更)。
  サービスを止め、SQLite の backup で `metadata.db.bak-align-2026-11-30` に控え、使い捨ての台本で組み直した (表を別名にする → 今の定義で作る →
  共通の列を写す → 古い表を消す → 索引とトリガーを作り直す。比べ方はバックエンドの `schema_objects`/`normalize_ddl` と同じ)。先に写しで試した。
- 組み直した後、違いは 0、`foreign_key_check` は空、`integrity_check` は ok。行は残った (メッセージ 6・会話 4・予定 0)。
- 1 回目のインストールが失敗している間 (21:35〜21:51)、古いバイナリが新しい DB を拒んで起動を繰り返した (DB を先に変えたため)。

## demo を流した回

1. 21:28: 画面のビルドが 10 GiB の枠の中でメモリ不足 (`Killed`、137)。バックエンドは通った。
2. 21:51 から: ホストのメモリが少なく、Claude Code がアイドル中の裏のコマンドを止めた (21:56)。新しいバックエンドはこの間に起動していた。
3. 23:24: 画面は通ったが、同時のバックエンドの `rustc` が `SIGKILL` (枠の中のメモリ不足)。
4. 23:29: 画面はビルド済みで飛ばし、バックエンドだけ。4 分 21 秒、終了コード 0。

画面と Rust のビルドを並べて走らせると 10 GiB の枠を超える件は、`demo-parallel-build-oom-2026-11-30.md` (research) に分けて書いた。
終わった後で枠 (`limits.memory`) を外した。`/tmp` の古い作業場所 (今日更新の無いもの、1.7 GB) は利用者の許しで消した。

## 確かめたこと

- dev: `rag-backend`・`rag-index-worker`・`caddy`・`rag-frontend-dev` が active、起動のログに ERROR が無い。
- demo: `/api/fs/system/version` が `1093bd75` (dirty なし)。`rag-backend`・`rag-index-worker`・`caddy` が active、スキーマの不一致や ERROR が無い。
  `http://192.168.5.3:28090/` と `https://demo.rag-system.reach-world.net/` が 200。`/api/fs/ai/chat/capabilities` で AI-Router は `up`。
- 本物のモデルでのチャットは、どちらでも試していない (demo はログインなしの公開で、試した会話が残るため)。
