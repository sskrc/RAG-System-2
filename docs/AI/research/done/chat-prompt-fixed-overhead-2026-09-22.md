# 「こんにちは」が 5,972 トークン — プロンプトの固定費 (2026-09-22)

きっかけ: 送信欄のリング (`prs/chat-context-gauge-2026-09-22.md`) が、
「こんにちは」でも tool を何度も回すターンでもあまり動かない。数字を疑って中身を測った。

**数字は正しい。動かないのは、プロンプトのほぼ全部が固定費だから。**

**2026-09-29**: 無駄だった `photo_search` の別名を外し (7,541 → 7,430 トークン)、小さい窓向けの絞り込みは理由を書いて行わないことにした ([chat-prompt-fixed-overhead-2026-09-29.md](../../plan/done/chat-prompt-fixed-overhead-2026-09-29.md))。

**追記 (2026-09-28)**: 同じ「こんにちは」を dev に送り直すと 7,541 トークン (窓 32,768) だった。09-22 から run_code・メディア・create_directory のツールが増えた分。
履歴はこれを踏まえ、窓の半分から固定分を引いた残りに入るだけ積むようにした ([ai-chat-multi-session-remaining-2026-09-28.md](../../plan/done/ai-chat-multi-session-remaining-2026-09-28.md))。

## 内訳 (gemma4:e4b, num_ctx 32,768 で実測)

`AI_CHAT_TRACE_INCLUDE_TEXT` で実際に送っている messages を取り出し、
同じ payload を Ollama に 3 通り投げて `prompt_eval_count` の差を取った。

| 送ったもの | prompt_eval_count | 差分 |
| --- | ---: | ---: |
| チャットテンプレート + `こんにちは` だけ | 17 | — |
| + システムプロンプト (4,045 文字) | 1,767 | **+1,750** |
| + tool 定義 23 本 (13,856 文字) | 5,968 | **+4,201** |

実アプリの 1 ステップ目は 5,972。つまり

- **固定費 5,951 トークン (99.6%)** — システムプロンプト 1,750 + tool 定義 4,201
- ユーザーが打った「こんにちは」は **約 5 トークン (0.1%)**

## 何が起きるか

- 32k の窓では**何も打たない状態で既に 18%**。リングはそこから始まる。
- `AI_OLLAMA_NUM_CTX_MIN` は 8,192 で、`auto` はモデルの `context_length` を
  この下限まで丸める。**8k のモデルを選ぶと、最初の 1 往復で 73% を使う**。
- tool を回しても伸びは小さい。実例:

  | ターン | step 1 | step 2 | step 3 |
  | --- | ---: | ---: | ---: |
  | 「落陽の結月ゆかりカバーを探して、なければダウンロードして」 | 5,985 (18%) | 8,055 (24%) | 10,100 (30%) |
  | 「ルート一覧 → 中身も見て」 | 5,991 (18%) | 6,647 (20%) | 10,531 (32%) |

  伸びているのは事実だが、**下駄が 18% あるので比率として目立たない**。
  tool 結果は `prompt.rs` の `SOURCE_BODY_KEYS` で本文を落として意図的に小さくしてあるので、
  変動分が小さいのは設計どおりでもある。

## tool 定義 23 本の内訳 (JSON 文字数)

```
1555 photo_search      1397 task            952 image_upscale   939 grep_files
 829 edit_file_replace  760 yt_dlp_download 730 web_search       720 read_file
 634 todo_write         618 yt_dlp_download_search              561 edit_file_lines
 497 search_rag         456 present_files   454 search_files     429 yt_dlp_search
 397 write_file         373 ffmpeg_convert  367 open_original_file
 274 move_file          257 list_files      218 inspect_file     210 delete_file
 205 yt_dlp_info
```

**23 本すべてが毎リクエスト送られる。** 「こんにちは」のように 1 本も要らないターンでも同じ。
絞り込みや段階的な開示は今のところ無い。

## 測り方 (再現手順)

1. `/etc/rag-system/backend.env` の `AI_CHAT_TRACE_ENABLED` / `AI_CHAT_TRACE_INCLUDE_TEXT` を
   `true`、`AI_CHAT_TRACE_PREVIEW_CHARS` を大きく (既定 240 では本文が切れる)。
   **systemd の drop-in で `Environment=` を足しても効かない** — 同ユニットの
   `EnvironmentFile=` が勝つので、env ファイル側を直接書き換える。
2. 再起動して 1 往復。`llm_input` イベントに実際の messages が入る。
3. tool 定義の実物は SSE の `metadata` の `raw_outputs.available_tools`。
4. その 3 つを組み替えて Ollama の `/api/chat` に直接投げ、`prompt_eval_count` の差を取る
   (`num_predict: 1` にすれば生成を待たなくて済む)。
5. **測り終わったら env ファイルを戻す**。上の実測後は復旧済み。
