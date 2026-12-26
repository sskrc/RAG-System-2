# 曲の長さの上限秒: dev での通し (残り) (2026-11-22)

> **2026-11-24 に done へ** (`open-docs-cleanup-2026-11-24.md`、利用者の指示「今の状態が正しい・必要なものだけ・利用者の操作が要るものだけ残す」): 3〜5 は利用者の操作 (example-ai-router は向こうの別の作業を待つ・YuE2-V100 は利用者が入れる) なので `user-actions-2026-11-24.md` の U9 へ。


[music-duration-cap-2026-11-22.md](../done/music-duration-cap-2026-11-22.md) の段 6 を分けた。段 1〜5 (YuE2-V100・AI-Router v0.7.1・RAG-System の取り込みと道具の定義) は済み。

## 順番 (この順でないと壊れる)

古い `ai-router-client` (v0.7.0 まで) は `GET /v1/engines` の `"capped"` を読めず、`Engines` ごと読み損ねる (声・分離のモデル・CLIP も消える)。
v0.7.0 の AI-Router は `capped` と答えるエンジンを落とす。だから取る側 → AI-Router → エンジンの順。

## 段

| # | 内容 | 状態 |
| --- | --- | --- |
| 1 | example-dev を v0.7.1 のクライアントのバイナリに (`bf07c6a3`) | ✅ 2026-11-22 clean-src を HEAD の `git archive` と `vendor/ai-router-crates` (v0.7.1) にして `rag-dev-build` で release ビルド (3 分 43 秒)・`rag-backend`・`rag-index-worker` を再起動。バイナリに `bf07c6a3` と新しい説明の文字があることを確かめた。画面は Vite が `@sskrc/ai-router-types` 0.7.1 を入れ直した |
| 2 | example-demo を同じ版に (`./async-setup.sh rag-demo.toml`) | ✅ 2026-11-22 1 回目は Authentik の API (`127.0.0.1:9000`) が 10 秒で答えず止まり、同時のバックエンドと画面のビルドが打ち切られた (それでも `rc=0` と出る。c13 の残りと同じ)。画面は前の版のまま無事だった。流し直して全部 `rc=0` (5 分)。バイナリに `bf07c6a3`・画面は新しい束・`/` は 200。v0.7.0 の AI-Router の答えを読む誤りはログに無い |
| 3 | example-ai-router を v0.7.1 に。**作業ツリーに別のセッションの管理画面のコミット前の作業があるので、それがコミットされるまで待つ** (利用者の判断、2026-11-22)。`router.db` の `music-gen` の行の `max_duration` は 500 (実効の上限は `min(500, 300)` = 300 秒) | |
| 4 | YuE2-V100 の機械 (`192.0.2.14:18500`) に `dcfac3e4` を入れる。**利用者が入れる** (こちらからは SSH で入れない)。3 が済んだら合図する | |
| 5 | 通し: 1 巡 (15 秒) 待って新しいターンで、`generate_music` の定義に `duration` (5〜300) が出ること。数分になる長い歌詞で 30 秒ほどを頼み、出来たファイルの長さを測る (短い歌詞では区別がつかない)。4 の前は `duration` が定義に無く、無理に付けると直せる誤りになることも見る | |
