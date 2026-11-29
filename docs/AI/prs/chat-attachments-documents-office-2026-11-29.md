# 添付は 5 GiB まで・文書を見る/作る・デザインの書き出し・Collabora の AI (2026-11-29)

調査と方針: `chat-attachments-documents-office-2026-11-29.md` (research・plan)。

利用者の依頼は 4 つだった。添付の上限を 5 GB くらいにする。pptx・文書・PDF に対応する。
デザインもそれらの形式で書き出す。Collabora と AI をうまく統合する。4 つとも入れ、dev で確かめた。

## 添付

- どのファイルも 1 件 5 GiB (`AI_CHAT_ATTACHMENT_MAX_BYTES`。前の `AI_CHAT_MEDIA_ATTACHMENT_MAX_BYTES` は読まない) まで添付できる。
  合計は利用者ごとの枠 (`AI_CHAT_FILES_MAX_BYTES_PER_USER`、既定 20 GiB) に当たるまで。会話ごとの枠は作っていない。
- 要求の本文に入れるのは、小さいテキストと小さい画像だけになった。ほかは全部、先に送る道 (ストリーム) で送る。
  文書は大きさによらずこちらを通る。zip などの、前は断っていた種類も受ける。画面は 3 件ずつ順に送る。
- 先に送った文書・ファイルはエンジンの置き場にも渡す。`run_code` の `input_files` に `chat:<id>` で渡して開ける。
  画像は変換した写しだけを渡す (SC-25)。録音でないファイルをエンジンが受けなくても、ターンは止めない。
- 文書の言葉は、置いた場所から抜き出す (`document_text::extract_document_text_at`)。メモリに丸ごと読まない。
  添付・`read_file`・`open_original_file` の 3 か所とも同じ。512 MiB を超える文書は言葉を抜かず、道具で読むようモデルに言う。
- 先に送った文書の言葉が、`only_words` の枝 (エンジンに渡ったものだけのメッセージ) で消えていたのを直した。

## 文書を見る・作る

- `open_original_file` が、PDF・Office・OpenDocument の頁を画像にしてモデルに見せる (`common::document_pages`)。
  - Office は soffice で PDF にし、pdftoppm で JPEG にする。どちらも変換器の砂場で動く。broker の `PROGRAMS` に `pdftoppm` を足した。
  - 画像は長辺 1024、既定は最初の 3 頁、`pages` で選べば 1 回に 6 頁まで。各頁の文字も添える。
    初めは 1536・6 頁にしたが、dev の Qwen (文脈 16k) が 2 回見ただけで文脈を超えた。
  - 画像を読めないモデルには、今までどおり言葉を返す。
- `run_code` の像に python-pptx・python-docx・openpyxl・reportlab を入れた (`deploy/code-sandbox`)。
  `run_code` の説明に、Office の文書と PDF を作れることと日本語の字体を書いた。
  作ったファイルは会話のファイルになる。答えにもそう書くようにした。モデルが別の道具で渡し直そうとしたため。

## デザインの書き出し

- デザインの領域に書き出しの欄を足した。形式は PDF・PNG・PPTX・DOCX の 4 つ。
  `POST /api/fs/ai/chat/sessions/:id/designs/export` (`ai_chat::design::export`) が受ける。
  - 画面は、いま見ている写しを送る (スクリプトを抜き、画像を埋め、直しとつまみも入れたもの)。
  - サーバーは、利用者のブラウザの別のページ (`design-export`) に、ネットワークを止めて描く。会話のページは触らない。
- PDF は印刷で作る。PNG は紙ごとに 1 枚で、2 枚以上は zip にまとめる。
- PPTX は紙ごとの画像を 1 枚ずつスライドにしたもの。PPTX の XML はこのサーバーが書く。各画像の代替テキストには、その紙の文字を入れた。
  - 見た目は崩れないが、文字は直せない。
  - 2026-11-23 には PPTX を「行わない」と決めていた。HTML を図形に移すと崩れるという理由で、これは今も正しい。だから画像で作った。
- DOCX は、LibreOffice Writer が HTML を読んで作る。文字は直せるが、背景の色などは落ちる。
- モデルの道具 (`design_export`) は作らなかった。写しを作る仕組みは画面にあるので、サーバーに 2 つ目を作ると食い違うため。

## Collabora の AI

- Collabora 26.04 に組み込まれている AI のアシスタントを、このサーバーが AI-Router に中継する (`api/office_ai.rs`)。
  - 入口は `POST /api/wopi/ai/v1/chat/completions` と `/v1/images/generations`。
  - セットアップが coolwsd に `ai.*` を書く (`collabora_extra_params`)。宛先は WOPI ホストの `/api/wopi/ai`、鍵は `AI_OFFICE_KEY`。
    `allow_user_settings=false` なので、利用者は宛先も鍵も変えられない。
  - モデルは `AI_OFFICE_MODEL` で決める。空なら、チャットの既定が道具を呼べればそれ、だめなら道具を呼べる行を使う。
- 利用者ごとには分けていない。AI-Router には `rag-office-assistant` として伝わる。
  CheckFileInfo の `UserPrivateInfo` に入れた利用者の鍵を、coolwsd が使わなかったため (調査の文書)。
- 未認証で届く経路の一覧 (`wopi.rs` の試験) に、この 2 つを理由付きで足した。
  口は鍵を確かめてから本文を読む (16 MiB まで)。PutFile と同じ順にした (SR-2)。
- デザインの書き出しは、利用者ごとに 1 つずつ描く (同じページを使うため)。チャットのブラウザが無効 (`ai_chat_browser`) なら、
  PDF・PNG・PPTX は断る (DOCX はブラウザを使わないので書き出せる)。

## ついでに直したもの

- 試験だけが読む `RAG_TEST_CHROMIUM` と、インストーラの定数 `RAG_BROWSER_VERSION`・`RAG_BROWSER_SHA256` を、設定の検査の許可リストに書いた。
- `rag-core` の試験が、前の段 (サーバーの Chromium) の `services/browser/launch.rs` で 2 つ落ちていた
  (`Command::new`・`env -i`)。それぞれの一覧に理由付きで足した。

## 確かめたこと (dev)

- 3 GiB の PDF を受け取って会話に移し、エンジンに写した。その間、バックエンドの最大の RSS は 133 MB だった。
- 画面で 8 件 (PDF 6 件・pptx・xlsx) を一度に添付すると、全部 200 で受け取られた。
- 文書だけのメッセージで、モデルはスライドのグラフの値を読んだ。
- 頁の画像から、モデルは「Q4 が約 240」と答えた。
- `run_code` で添付の xlsx を開いて合計を出した。pptx・docx・xlsx・PDF も作れた。4 つとも LibreOffice で開ける。
- デザインを 4 形式で書き出した。PPTX は LibreOffice で描けて、python-pptx でも読めた。画面の欄からの保存もできた。
- Collabora の AI の欄で、スライドの要約ができた。書き込める pptx では、3 枚目の本文の書き換えが WOPI で保存された。
- 表計算 (xlsx) でも動いた。AI は表を読み、式を試算してから、承認のあと数量を書き換え、D 列に見出しと式 (`=B2*C2` ほか) を入れた。保存されたファイルにも入っていた。
- 道具を使わない指示で、Qwen が先に送った PDF の言葉 (抜き出した本文そのもの) をそのまま答えた。言葉がメッセージに入っている。

## 確かめていないこと

- インストーラが `AI_OFFICE_KEY` を作り、compose と backend.env の両方に書く流れは、dev で流していない。dev のインストーラ全体と apply-config は、GPU (CDI) を付け直すところで止まるため。
  `collabora_extra_params` の試験と、dev に手で同じ値を入れた動作で確かめた。
- `AI_OFFICE_MODEL` が空のときの選び方は、単体の試験だけで確かめた。dev は設定の DB に `ai_office_model` が入っていて、env を空にしても効かないため。
- 画像を作る中継 (`/v1/images/generations`) は、通していない。

## 残り・気づいたこと

- dev の Qwen の文脈は 16k しかない。頁の画像が多いターンや長いデザインのターンは超えることがあり、
  AI-Router はそれを 502 `upstream_error` で返す。エンジンが画像の分をどう数えているかは、まだ調べていない。
- 設定の検査の (b) (`SSSD_DOMAIN`・`SSSD_WAIT_TIMEOUT_SECONDS` がどこからも読まれない) は、今回より前からある。
- shellcheck は、束ねたインストーラの `RAG_SYSTEM_MCP_UID_CLAIMS`・`RAG_SYSTEM_BROWSER_UID_CLAIMS` (どちらもシェルからは使わない定数) と、FM 音源の台本を指摘する。今回より前からある。
- 画面の試験の `unusedExports` (`joinGeneration`・`OUTLINE_GAP_MM`) と、eslint の error 1 件 (`useChatSessionsAddress.test.tsx`) も、今回より前の変更から来ている。
- clippy が、前の段のブラウザの 2 件 (見えない文字・clamp) を指摘したので直した。
