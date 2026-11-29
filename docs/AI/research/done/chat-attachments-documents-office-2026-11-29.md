# チャットの添付の上限・文書の扱い・デザインの書き出し・Collabora の AI (2026-11-29)

方針と記録: `chat-attachments-documents-office-2026-11-29.md` (plan・prs)。

利用者の依頼 (2026-11-29):

- チャットの添付の上限を 5 GB くらいにする。1 チャットの上限に当たるまでは許す。
- pptx などのスライド・文書・PDF に、今の状態で対応できているか。できていなければ対応する。
- デザインの道具も、それらの形式で書き出せるようにする。
- PowerPoint などは Collabora がある。AI とうまく統合できるなら、ClaudeSheet のようにしたい。

## 添付の今の作り

道は 2 つある。

| 道 | 何が通るか | 上限 |
| --- | --- | --- |
| 要求の本文 (data URL・base64) | 画像・文書 (pdf・Office・OpenDocument・rtf)・テキスト | 画像と文書は 1 件 12 MiB・合計 24 MiB (画面)・要求 32 MiB (サーバー `MAX_REQUEST_ATTACHMENT_BYTES`)。テキストは 1 件 512 KiB・合計 1 MiB |
| 先に送る (`POST /api/fs/ai/chat/uploads`・ストリーム) | 音声・動画だけ。ほかは `NotMedia` で断る | `AI_CHAT_MEDIA_ATTACHMENT_MAX_BYTES` (既定 2 GiB) |

- 合計の枠は **利用者ごと** の `ai_chat_files_max_bytes_per_user` (既定 20 GiB) だけ。会話ごとの枠は無い。
  先に送る道は、書く前と書き終えたあとに、この枠を確かめる。
- 先に送る道は、1 人 3 件まで同時 (`MAX_UPLOADS_AT_ONCE`)・待ち 24 件まで (`MAX_STAGED_UPLOADS`)・1 日で消える。
  画面 (`useChatComposer`) は、選んだファイルを全部同時に送り始める。
- 先に送ったファイルは、ターンで会話の添付に移す (`file_staged_upload`)。種類の列は `"document"` に決め打ち。
- エンジンの置き場 (チャットサーバー) に渡るのは、画像 (変換した写し、SC-25) と先に送った録音だけ。
  文書とテキストは「言葉がメッセージに入る」ので渡らない (`chat_turn_files.rs` の冒頭)。
  - そのため、添付した PDF・xlsx を `run_code` の `input_files` に `chat:<id>` で渡せない。
  - `copy_to_chat` はフォルダのファイルだけを受ける (会話のファイルは「もう会話のファイルです」で断る)。
- エンジンの置き場の数: 1 ファイル 5 GiB (`AI_CHAT_ENGINE_FILE_MAX_MB` = 5120)・全体 10 GiB・1 日で消える。
  エンジンが受けない (`file_too_large`・`files_full`) と、`send_attachments` はターン全体を失敗にする。
- `chat_turn.rs` の `only_words`: エンジンに渡ったものだけのメッセージは、利用者の言葉だけにする。
  文書をエンジンに渡すと、抜き出した言葉 (`attachment_context.text`) がこの枝で消える。
- dev の `/etc/rag-system/backend.env` は `AI_CHAT_MEDIA_ATTACHMENT_MAX_BYTES="2147483648"` を書いている。
  Caddy の `/api/fs` の本文の上限は無い (`deploy/proxy-routes.json`)。

## 文書 (pdf・docx・pptx・xlsx ほか) の今の扱い

- **読む**: 言葉だけ。
  - 添付は `document_words` で言葉を抜き出し、メッセージに 6,000 字まで入れる。
  - `read_file chat:<id>` も同じ抜き出し (`chat_files::read_text` → `fs_helpers::read_document_words`)。
  - 抜き出しは `common::document_text`: pdf は pdftotext、docx・pptx・xlsx・odt・ods・odp は zip の XML、
    古い形式は `soffice --cat`。どれも変換器の砂場 (broker) で動く。
  - 抜き出しの入口は `Vec<u8>` を取る。1 GB の文書はメモリに丸ごと読まれる。
- **見る**: できない。PDF の頁・スライドを画像にしてモデルに見せる道具は無い。
  - 画像だけのスキャンの PDF は「文字を取り出せませんでした」になる。
  - サーバーで Office・PDF を画像にする仕組みも無い (ImageMagick は PDF を読まない方針、`imagemagick.rs`)。
  - dev には `pdftoppm`・`pdftocairo`・`soffice` がある。broker が起動を許すのは
    `ffmpeg`・`ffprobe`・`pdftotext`・`soffice`・`libreoffice` (`core/src/convert_broker.rs` `PROGRAMS`)。
- **作る**: できない。
  - `run_code` の像 (`deploy/code-sandbox/pyproject.toml`) は numpy・pandas・matplotlib・pillow だけ。
    python-pptx・python-docx・openpyxl は無く、ネットワークも無いので入れられない。
    pandas の `to_excel` も openpyxl が無いので動かない。
  - `design-workspace-2026-11-23.md` の「要るときは run_code で python-pptx」は、今の像では誤り。
  - PDF を作れるのは `browser_pdf` (開いているページ) と、デザインの印刷 (利用者の印刷の画面) だけ。

## デザインの道具の書き出し

- デザインは版ごとに HTML 1 ファイル (200 KB まで) の会話のファイル (`design_create`・`design_update`)。
- 紙 (A4・スライドなど) は `data-design-page` の要素と `@page { size }` の決まり。
  スライドは 16:9 の `<section>` を縦に並べ、`@media print` で 1 枚 1 頁。
- 書き出しは画面だけ (`components/Design/DesignWorkspace.tsx`): HTML の保存・ブラウザの印刷 (PDF)・フォルダへ保存。
- PNG・PPTX・DOCX は無い。PPTX は 2026-11-23 に「行わない」と決めた (D8。HTML を PPTX の図形に移すと崩れるため)。
  今回、利用者が書き出しを頼んだので、この判断を見直す。
- サーバーの Chromium (利用者ごと) には、HTML を開いて PDF (`Page.printToPDF`)・画面 (`captureScreenshot`) にする道がある
  (`browser_preview_html`・`browser_pdf`)。

## Collabora

- 今の統合は iframe だけ (`DocumentPreview.tsx`)。PostMessage の API も `convert-to` も使っていない。
  `convert-to` は Caddy と coolwsd の `post_allow` で意図して閉じている (`setup_script.rs`)。
- チャットと開いている文書をつなぐものは無い。
- **dev の像 `collabora/code:26.04.4.1.1` には AI のアシスタントが入っている。**
  - `coolwsd.xml` の `<ai>`: `enabled` (既定 false)・`allow_user_settings` (既定 true)・`api_url`・`api_key`・`model`・
    画像生成の `image_api_url` ほか・`deck_budgets.max_slides` (30)。
  - 説明: OpenAI 互換の `/v1/chat/completions` なら何でもよい。文書を調べて直す道具を使うには、
    モデルが関数呼び出しに対応している必要がある。
  - 会話のループは coolwsd の中 (`AIChatSession`: `callLLMAPI`・`executeToolCall`・`handleApprove`・`startDeckExpansion`)。
    画面は横の欄 (`AIChatSidebar`)。道具の承認 (`aichatapproval`) もある。
  - 利用者ごとの設定の名前が見える: `aiProviderURL`・`aiProviderAPIKey`・`aiProviderModel`・`DisableAISettings`・`EnableRemoteAIContent`。
    どこから渡すか (WOPI の CheckFileInfo か、利用者の設定の JSON か) は、まだ確かめていない。
  - 公式の文書 (sdk.collaboraonline.com) は bot よけで読めなかった。
- 画面の iframe から送れる PostMessage (同じ像の `bundle.js`): `Send_UNO_Command`・`CallPythonScript`・
  `Action_Save`・`Action_SaveAs`・`Action_Export`・`Get_Export_Formats` ほか。

## Collabora の AI を dev で試した結果 (2026-11-29、D1)

- 試し方: Collabora のコンテナのネットワークの中に、届いたものを記録する口 (127.0.0.1:9999) を置き、
  `--o:ai.enabled=true --o:ai.allow_user_settings=false --o:ai.api_url=http://127.0.0.1:9999` で coolwsd を起こし直した。
  文書を開き、AI の欄から質問を送った。
- coolwsd が送ってくるもの:
  - `POST {api_url}/v1/chat/completions`。ストリームなし。`model`・`temperature` 0.1・`tool_choice` auto・`messages`・`tools`。
  - 道具: `generate_image`・`extract_document_structure`・`transform_document_structure`・`propose_outline`・`extract_link_targets`。
  - 鍵は設定の `ai.api_key` 1 つ (`Authorization: Bearer`)。利用者の名や文書の名は入らない。User-Agent は `COOLWSD HTTP Agent 26.04.4.1`。
  - 道具を呼ぶ前に、画面に承認を求める (`aichatapproval`)。
- Collabora のネットワークからは AI-Router に届かない (`rag_office_guard` が新しい接続を 28080 だけ通す)。
  届くのは `host.docker.internal:28080` (Caddy) だけなので、問い合わせ先はこのサーバーの `/api/wopi/` の下に置くしかない。
- CheckFileInfo の `UserPrivateInfo.aiProviderAPIKey` に利用者ごとの鍵を入れても使われなかった
  (`allow_user_settings` が true でも false でも、口には鍵が届かなかった)。coolwsd の中の文言は
  `Migrating field [...] from user private info` で、利用者の設定の置き場へ移すだけと読める。
- このサーバーの口とサーバーの鍵 1 つで試すと、Qwen (AI-Router) が文書を読む道具を呼び、承認のあと、11 枚のスライドを日本語の 1 文に要約した。
  書き込める試験用の pptx では、3 枚目の本文の書き換えを頼むと、承認 2 回 (読む・書き換える) で書き換わり、WOPI で保存された。
- dev の Qwen (`qwen3.8-27b`) は文脈が 16,384 トークン。頁の画像を何枚も見たターンや、デザインの HTML を書くターンは超えることがあり、
  AI-Router は llama の 400 (`exceeds the available context size`) を 502 `upstream_error` にして返す。
  前の会話で原因の分からなかった 502 も、これだった。
