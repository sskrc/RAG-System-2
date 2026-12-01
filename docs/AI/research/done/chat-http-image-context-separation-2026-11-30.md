# チャットの 3 つの気づき: http_request の画像・送る文脈の大きさ・音源の分離 (2026-11-30)

利用者の報告 (11-30):

1. http_request で画像をダウンロードできることを、モデルが分かっていなさそう。
2. システムの文脈を 10k 近く送っているが、正常か。
3. 音楽の分離 (separate_audio) で、ボーカルとインストの分離しかできない。

ここには事実だけを書く。直し方は `chat-http-image-context-separation-2026-11-30.md` (plan)。

## 1. http_request の画像

- 11-30 の `abe3700d` から、http_request はテキストでない応答 (画像・PDF・zip など) を会話のファイル (`chat:<id>`) として置く。
  道具の説明 (`http_request_tool_definition`) にもそう書いてある。
- ただし http_request は**後で読み込む道具** (`defer: true`) で、読み込む前のモデルが見るのは、システムプロンプトの
  「定義を省いた道具」の一覧の 1 行だけ (`ToolSet::index_lines`)。この 1 行は説明の最初の文 (`tool_set::summary`) で、
  「公開ウェブへ HTTP 要求を送り、応答を読みます (curl のようなもの)。」。ファイルや画像のことは書いていない。
- 道具の案内 (`ToolSpec::guide`) も、読み込んだ後にしか出ない。中身も、要求を送ること・確認のことだけで、ファイルのことは書いていない。
- そのため、「この画像をダウンロードして」と頼まれたモデルは、http_request を読み込む理由を一覧の 1 行から見つけられない。

## 2. 送る文脈の大きさ

- dev の DB の会話ごとの最後の入力のトークン数 (`ai_chat_sessions.last_prompt_tokens`) では、35 字の質問 1 つの会話で
  9,493 トークンだった。質問と答えの本文はほぼ 0 なので、ほとんどがシステムプロンプトと道具の定義。
- 試験の手伝いで 1 ターンを流し、アプリがエンジンに渡すものを数えた (道具の JSON の文字数):

| 中身 | 数 | 文字数 |
| --- | --- | --- |
| アプリの道具のうち、最初から定義を全部送るもの | 29 | 15,786 |
| アプリの道具のうち、後で読み込むもの (一覧の 1 行だけ) | 13 | (定義 6,502。送るのは 1 行ずつ) |
| アプリの規則 (`app_prompt.rules`、30 行) | 30 行 | 4,663 |
| 後で読み込む道具の案内 (`tool_guides`、読み込んだときだけ) | | 4,901 |

- このほかに、エンジン (ハーネス) の決まった文 (`system_prompt_with_memory` の雛形、約 1,500 字)、ハーネスの組み込みの道具
  (web_search・run_code・todo_write・ask_user・tool_search など) の定義、ブラウザの道具が開いているときはその規則が加わる。
- 最初から定義を送るアプリの道具 29 のうち、ブラウザの道具が 13 (browser_snapshot・click・type・press・select・wait・scroll・
  history・navigate・handoff ほか、約 5,500 字)。ファイルの道具が 13、写真の検索・覚え書きなど。
- 文脈の窓が 16,384 の行 (dev の Qwen) では、何も話す前に窓の約 58% を使う。163,840 の行では約 6%。

## 3. 音源の分離

- AI-Router のジョブ `separation` は `params.separation_model` (書かなければ先頭のモデル) と `stems` を取る
  (AI-Router の `docs/api/reference.md` の 3.15)。
- AI-Router の分離のエンジン (`apps/ai-worker/separator_worker.py` の `MODELS`) は 3 つのモデルを持つ。先頭が既定。

| id | 分ける音源 |
| --- | --- |
| `UVR-MDX-NET-Inst_HQ_3` (既定) | vocals・instrumental |
| `htdemucs` | vocals・drums・bass・other |
| `htdemucs_6s` | vocals・drums・bass・guitar・piano・other |

- チャットの道具 `separate_audio` (`turns/media.rs`) は `stems` だけを AI-Router に渡し (`some(&["stems"])`)、`separation_model` を
  渡さない。そのため、いつも先頭のモデル (vocals・instrumental) になる。
- 道具の説明は「声と伴奏などの音源に分け」「取り出す音源の名前 (省略可)」だけで、使えるモデルも音源の名前も言わない。
  drums などを頼むと、先頭のモデルに無い音源として `invalid_stems` で断られる。
- AI-Router は使えるモデルと音源を `GET /v1/engines` の `separation.models` (`id`・`label`・`stems`) で言う。RAG-System は
  これを読んでいる (`services/ai_router.rs` の `separation_models`) が、チャットの道具には渡していない。

## 4. 全部を後で読み込むようにした後の、名前で呼んだときの扱い (11-30、D1 の後)

D1 (`chat-tools-on-demand-2026-11-30.md`) で、`tool_search` と最初から渡す道具のほかは全部、後で読み込むようになった。
小さいモデルは一覧の 1 行を見て、`tool_search` を通さずに道具を名前で呼ぶことが多い。そのときの扱いは前のまま:

- 名前で呼ぶと読み込み、「定義を読み込みました。…もう一度呼んでください」を**再試行できる失敗** (`tool_error`、`retryable: true`) で返す
  (`ToolSet::check`)。
- ループはこれを本物の失敗として扱う (`AgentLoop::finish_call` → `note_failed_call`):
  - `workflow_state.failed_calls` に 1 件入り、そのターンの後の道具の結果に毎回付く。付くのはターンの**最初の** 12 件
    (`ai_visible_items` は `take(12)`)。名前で呼んだ読み込みの知らせが先に枠を埋めると、ターンの後の方の本物の失敗が
    `failed_calls` に出なくなる。
  - 道具の結果の `next_action_instruction` と retryable の催促は「同じ Tool を同じ引数で繰り返してはいけません」と言う
    (読み込みの知らせは「もう一度呼んで」と言う)。
  - 繰り返しの番人 (`RepeatGuard`、2 回で断る) が 1 回の失敗と数える。書き換える道具 (`write_file` など) は、やり残しの台帳にも入る。
  - 画面には失敗の行として出る。
- `ask_user` を名前で呼ぶと、1 回目は読み込みの知らせ、2 回目は「直前の Tool error は retryable です。聞く前に試して」で断られ
  (`asked_after_failure`)、3 回目でカードになる (試験の台本で確かめた)。前は `ask_user` を最初から渡していたので起きなかった。
- 名前で呼んで読み込んだ道具の案内 (`guide`・`tool_guides`) は、モデルに出ない。出るのは `tool_search` の答えだけ。
  前は `read_file` の「行頭の番号| は中身でない」や、編集の前に読む決まりなどが、いつもシステムプロンプトにあった。
- 同じ呼び出しを 2 回目にすると動く (`a_tool_called_by_name_before_it_is_loaded_runs_when_called_again`)。
- 前のターンの道具の呼び出しと結果は、履歴としてそのまま送る。道具の定義は読み込み直さない (ターンは `tool_search` と最初から渡す
  道具から始まる。承認したカードの続きのターンだけ、カードの道具を読み込む)。前から後で読む道具についても同じだった。
