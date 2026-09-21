# ビジョン既定を llava:7b からやめ、モデル行を 1 つにする (2026-09-21)

調査: `research/open/vision-model-fallback-2026-09-21.md`

## 何が起きていたか

dev の管理画面に、誰も足していない `llava:7b` の行が「RAG index に使う」付きで出ていた。

dev の設定 DB (`/srv/rag-data/system/system_config.db`) には `ai_endpoints` が
**保存されていない**。行表が空のときは `migrate_legacy_llm_rows` が旧設定から毎回行を
合成する ([`api/config.rs` の `migrate_llm_rows`](../../../apps/backend-rs/src/api/config.rs))。
その入力が `ollama_chat_model=gemma4:e4b` (rag-dev.toml) と
`ollama_vision_model=llava:7b` (**既定値**) だったので、gemma4 (チャット既定) と
llava (RAG index) の 2 行が出ていた。llava は「昔の既定値が行に化けたもの」で、
gemma4:e4b は `/api/show` で `vision` を申告する (実測: `completion, vision, audio, tools, thinking`)
ため、そもそも要らない。

## 変えたこと

| ファイル | 変更 |
| --- | --- |
| `async-setup.sh` (settings_table) | `OLLAMA_CHAT_MODEL` 既定 `llama3.2:3b` → `gemma4:e4b`、`OLLAMA_VISION_MODEL` 既定 `llava:7b` → 空 |
| `common/app_config.rs` / `bootstrap/setup.rs` | 同じ既定値 2 つを合わせる |
| `frontend-web/src/types/config.ts` | 同上 (フォームの初期値) |
| `common/config.rs` | 空のビジョンモデル = チャットモデルが兼ねる、というコメントと回帰テストを追加 |
| `ai_chat/openai.rs` | 名前ヒント表に `gemma-4` / `gemma4` を追加 (llama-server 以外の OpenAI 互換で gemma4 を出したときの誤判定) |
| `docs/settings-reference.toml` | 再生成 |
| `rag-deploy.toml.example` / `docs/setup.md` / `docs/ai-features.md` | llava の 2 行目を消し、gemma4 の 1 行に `caption` を付けた例に直す |

`migrate_legacy_llm_rows` のコード自体は変えていない。元から
「ビジョンモデルが空ならチャットモデルで埋める / チャットと同じなら 1 行にまとめる」
という分岐があり、既定値が空になったことでその道を通るようになっただけ。

新規インストールでは **1 行** (`gemma4:e4b`、チャット既定 + RAG index) になる。
別のビジョンモデルを使いたい場合だけ、管理画面で 2 行目を足す (または
`OLLAMA_VISION_MODEL` を書く) と今までどおり分かれる。

## dev の後始末

既定値を変えてもコンテナの DB に書かれた値は消えないので、`ollama_vision_model` を
空に更新した。`ConfigStore` はプロセス内キャッシュを持つ (外から書いても効かない) ので
バックエンドの再起動とセットで行う。

## 検証

| 見たもの | 結果 |
| --- | --- |
| `cargo test --lib common::config` (dev コンテナ) | 9 passed。うち新規: ビジョンモデル空で ollama の行が 1 つ、`chat_default` と `caption` の両方が立つ |
| `scripts/check-settings-registry.sh` | (a)(b)(c) OK |
| dev 実機 `/api/fs/config` | 修正前: `gemma4:e4b` (chat_default) と `llava:7b` (caption) の 2 行。修正後: `gemma4:e4b` 1 行に `chat_default` と `caption` |
| dev の Ollama `/api/show` | `gemma4:e4b` = `completion, vision, audio, tools, thinking` / `llava:7b` = `completion, vision` |

## 注意

- **Ollama から llava を消しても、行が残っていれば pull され直す。** ビジョン判定が
  `ensure_ollama_model_available` 経由で、モデルが無ければ pull するため。行を消すのが先。
- RAG index のキャプションにフォールバックは無い。チェックを付けた行が画像を読めなければ
  キャプション無しで完了する (チャットだけが `resolve_image_model` で順送りに探す)。
