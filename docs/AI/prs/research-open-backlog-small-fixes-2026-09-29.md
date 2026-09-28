# 段 B: 小さく独立したもの (2026-09-29)

方針: [research-open-backlog-2026-09-29.md](../plan/open/research-open-backlog-2026-09-29.md) の段 B。1 件ずつコミットし、ここに追記する。

## 36. AI チャットの道具定義の場所の引数

調査: remaining.md 36 (直したので本文から消した)。

| 何を変えたか | どこ |
| --- | --- |
| yt-dlp の 2 つ (`yt_dlp_download`・`yt_dlp_download_search`) は、保存先の引数を `output_path` だけにし、「既存のフォルダならその中・ファイル名まで含めた path ならその名前・省くと選択中のフォルダ・無いフォルダは先に create_directory」と説明した。ハンドラは `path` (同じもの) と `parent_path` (名前だけのときのフォルダ) も今までどおり読む | `ai_chat/schema.rs` |
| `image_upscale` は `source` と `output_path` だけにした (`source_uuid`・`path`・`parent_path` はハンドラだけが読む)。`output_path` の意味は道具の説明に元からある | `ai_chat/schema.rs` |
| `present_files` は `paths` と `note` だけにし、`paths` を必須にした (空ならハンドラが元から失敗を返す)。`path`・`target`・`targets`・`description` はハンドラだけが読む | `ai_chat/schema.rs` |
| `edit_file_replace` と `edit_file_lines` は別名を残し、「oldString と old は search、…の別名です」を道具の説明の 1 文にした。`oldString`・`newString` の引数ごとの説明はこの 1 文に移した | `ai_chat/schema.rs` |

### 決めたこと

- **編集の 2 つの別名は外さない。** 同じ日の [chat-prompt-fixed-overhead-2026-09-29.md](../plan/done/chat-prompt-fixed-overhead-2026-09-29.md) で、「他のハーネスで学習したモデルが使う引数名を受け止めるためにあり、何が効いているかを測る手段がまだ無い」として外さないと決めてある。計画の段 B を書いたときは、この判断を見落としていた。remaining.md 36 の懸念 (同じものか、組み合わせるものか、がスキーマから分からない) は、説明の 1 文で解く。
- **yt-dlp・image_upscale・present_files の別名は外す。** 上の理由は、このリポジトリが独自に付けた名前には当てはまらない。フォルダと名前が並んでいて、組み合わせるのかどうかが分からない形は、`write_file` を壊したもの (ai-chat-write-file-args-2026-09-27.md) と同じ。
- スキーマは `additionalProperties: false` なので、制約付きの生成では外した名前が出てこず、制約の無い生成ではハンドラが読む。どちらでも呼び出しは通る。
- 場所の引数が 1 つしか無い道具 (`list_files`・`inspect_file`・`delete_file`・`open_original_file` の `target`) には説明を足さない。組み合わせの曖昧さが無く、失敗も観測していないので、固定費を増やすだけになる。
- 引数ごとの説明より道具の説明の 1 文のほうが短い (別名 9 個で約半分)。固定費を増やさないために、そちらにした。

### 確認

- `cargo test --lib` 571 件通過 (1 件 ignored)。足したテスト: 場所の引数が 1 つずつであること (`save_and_present_tools_offer_one_location_argument`)、編集の別名の対応が説明にあり、その名前が全部スキーマにあること (`edit_tool_aliases_say_what_they_alias`)。
- 道具の定義の JSON (テスト用の state の 23 本。`native_tool_schema` を直列化した文字数) は 13,425 → 13,410 文字。引数ごとに説明を足した最初の版は 13,597 文字 (+172) だったので、上の形に直した。dev でチャットを送って測る方法は、共有の dev に会話を作るので使わなかった。
