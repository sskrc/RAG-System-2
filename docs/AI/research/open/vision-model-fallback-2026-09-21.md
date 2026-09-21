# ビジョンモデルのフォールバックは今どうなっているか (2026-09-21)

「メインのチャットモデルが画像を読めなければ llava を使う」という仕様が今も生きているかの確認。

## 結論

- **チャット側のフォールバックは生きている。ただし llava という名前はもうコードに無い。**
  2026-09-20 の `llm-model-rows-2026-09-20.md` でモデル行の表になったので、
  「画像を読める行を順に試す」一般的な規則に置き換わった。
- **RAG index (写真・動画のキャプション) 側にフォールバックは無い。** キャプション行
  (`caption` チェック) で明示的に選んだ 1 行だけを使い、その行が画像を読めなければ
  キャプションを付けずに警告を出して終わる。別の行に乗り換えることはしない。
- **gemma4:e4b は `/api/show` で `vision` を申告する** (実測: capabilities =
  `completion, vision, audio, tools, thinking`)。したがってチャットでは gemma4 の行が
  最初の候補として採用され、llava まで降りてこない。

## チャット: `resolve_image_model` の優先順

`ai_chat/provider.rs` の `resolve_image_model`。上から試して、最初に「画像を読める」と
答えた行を使う。

1. 選択中のチャット行 (`model_id`、無ければ `chat_default` の行)
2. `caption` チェックの付いた行 (管理者がビジョンモデルとして選んだ行なので優先)
3. それ以外の全行
4. 全部だめなら `no configured model accepts image input (tried ...)`

「画像を読めるか」は名前ではなく実際の問い合わせで決める (`model_supports_images`):

| 種別 | 判定元 |
| --- | --- |
| Ollama | `/api/show` の `capabilities` / `projector_info` / `model_info` (`ai_chat/ollama.rs`) |
| llama-server | `/props` の `supports_vision` (`common/openai_compat.rs`) |
| ホスト型 API (probe 不可) | モデル名のヒント表 (`ai_chat/openai.rs` の `model_name_suggests_vision`) |

いずれも 60 秒キャッシュ。

添付画像の扱いは 2 経路ある。

- ユーザーがチャットに添付した画像 (`ai_chat/attachments.rs`) …… 常に
  `resolve_image_model` で選んだモデルにキャプションを書かせ、その**テキスト**を本文に混ぜる。
- tool 結果として画像を返す場合 (`ai_chat/fs_helpers.rs` の `analyze_original_file`) ……
  チャットモデル自身が画像を読めるなら、キャプションを挟まず画像そのものを添付する
  (`AI_CHAT_DIRECT_IMAGE_INPUT`、既定 on / 20 MiB まで)。読めない時だけキャプションに落ちる。

## RAG index: フォールバックなし

`workers/rag_index_worker/ollama.rs` の `select_caption_model`。バッチが乗っている行
(`active_caption`)、無ければチェック済み候補の先頭を使う。その行が画像を読めなければ
`... model does not support image input: <model>` を警告に出して **キャプション無し**。
チャットのように次の行を試しはしない。

## llava を消すときの注意

1. 設定のモデル行から llava の行を外す (または `caption` のチェックを gemma4 の行に移す)。
   チャットは gemma4 が vision を申告するので自動で通る。
2. RAG index のキャプションは**チェックを移さないと止まる**。llava 行を消すだけだと
   候補が空になり `no model row is checked for RAG index captions`。
3. ワーカーの行表の再読込は既定 30 秒 (`AI_INDEX_REMOTE_CONFIG_REFRESH_SECONDS`)。
   変更直後のアップロードは旧行を選ぶ (`prs/llm-model-rows-2026-09-20.md` に既出)。
4. 行に書いたモデルが Ollama に無いと、ビジョン判定の問い合わせ
   (`ensure_ollama_model_available`) が **pull を始める**。llava を Ollama から削除しても
   行が残っていると再ダウンロードされる。

## 気づいた穴

- `ai_chat/openai.rs` の名前ヒント表に `gemma-3` / `gemma3` はあるが **gemma4 系が無い**。
  llama-server 以外の OpenAI 互換サーバーで gemma4 を出すと、`/props` が無いので
  テキスト専用扱いになり、無駄にキャプション経路へ落ちる。Ollama 経由なら影響しない。
- 旧設定 `ollama_vision_model` (既定 `llava:7b`) は `common/config.rs` の
  `migrate_legacy_llm_rows` が行に変換するためだけに残っている。UI からは既に消えているが、
  既定値の文字列は `bootstrap/setup.rs` / `common/app_config.rs` / `frontend-web/src/types/config.ts`
  / `async-setup.sh` / `docs/settings-reference.toml` に散っている (remaining.md 138 行目付近の
  「定義は 4 箇所に複製」と同じ話)。
