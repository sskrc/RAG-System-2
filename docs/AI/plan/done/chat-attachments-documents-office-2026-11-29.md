# 添付は 5 GiB まで・文書を見る/作る・デザインの書き出し・Collabora の AI (2026-11-29)

調査: `chat-attachments-documents-office-2026-11-29.md` (research)。記録: 同じ名前の prs。

## 方針

### A. 添付

- **1 件 5 GiB まで**。合計は利用者ごとの枠 (`AI_CHAT_FILES_MAX_BYTES_PER_USER`、既定 20 GiB) に当たるまで許す。
  - 会話ごとの枠は今も無く、作らない。利用者の「1 チャットの上限」は、この利用者ごとの枠のこととして扱う。
  - 5 GiB はエンジンの置き場の 1 ファイルの上限 (`AI_CHAT_ENGINE_FILE_MAX_MB` = 5120) と同じ数にする。
  - 設定の名前は `AI_CHAT_MEDIA_ATTACHMENT_MAX_BYTES` から `AI_CHAT_ATTACHMENT_MAX_BYTES` に替える。録音だけの数ではなくなるため (旧名は読まない)。
- **道を分ける規則**: 要求の本文に入れるのは、小さいテキスト (512 KiB 以下) と小さい画像 (12 MiB 以下・4 枚まで) だけ。
  ほかは全部、先に送る道 (ストリーム) で送る。文書は大きさによらず先に送る。
  - 先に送る道は、どの種類のファイルも受ける (zip・exe なども)。
  - 先に送った文書・ファイルはエンジンの置き場にも渡す。`run_code` の `input_files` に `chat:<id>` で渡せるようにするため。
  - 先に送った画像は、変換した写し (`image_copy::from_file`) だけをエンジンに渡す (SC-25)。会話の添付の種類は `image`。
  - エンジンが録音以外を受けなかったとき (`file_too_large`・`files_full`) は、ターンを止めない。会話のファイルとしてモデルに示す。
- **文書の言葉**: 先に送った文書の言葉も、今と同じくメッセージに入れる。ファイルからストリームで抜き出し、メモリに丸ごと読まない。
  - `only_words` の枝は、抜き出した言葉があるときは使わない。
  - 大きすぎる文書 (512 MiB 超) は言葉を抜かず、道具で読むようモデルに言う。
- 画面は、先に送るファイルを 3 件ずつ順に送る (サーバーの同時 3 件に合わせる)。待ちの上限は 32 件 (1 回に添付できる数) にする。

### B. 文書を見る・作る

- `read_file chat:<id>` の文書の言葉も、ファイルから抜き出す (メモリに丸ごと読まない)。
- **頁を見る**: `open_original_file` が PDF・Office・OpenDocument の頁を画像にして、モデルに見せる。
  - 画像を読めない行のモデルには、今と同じく言葉を返す。
  - Office は `soffice --convert-to pdf`、PDF の頁は `pdftoppm` で PNG にする。どちらも変換器の砂場 (broker) で動かす。broker の `PROGRAMS` に `pdftoppm` を足す。
  - 1 回に見せる頁の数には上限を付け、`pages` (例 `"3-6"`) で選べるようにする。
- **作る**: `run_code` の像に python-pptx・python-docx・openpyxl・reportlab を入れる。
  `run_code` の説明に、pptx・docx・xlsx・pdf を作れることを書く。日本語の字体が像にあるかも確かめる。

### C. デザインの書き出し

- 書き出しの形式は PDF・PNG・PPTX・DOCX の 4 つにする。どれもサーバーで作る。
  - **PDF**: サーバーの Chromium で `Page.printToPDF` (`preferCSSPageSize`) を使う。
  - **PNG**: 紙 (`data-design-page`) ごとに 1 枚撮る。2 枚以上なら zip にまとめる。
  - **PPTX**: 紙ごとの画像を 1 枚ずつスライドにし、スライドの大きさは紙の縦横比に合わせる。各紙の文字はノートに入れる。
    見た目は崩れないが、スライドの文字は編集できない。
    2026-11-23 の「PPTX は行わない」(D8) を、利用者の依頼で見直した。図形に移すと崩れるという理由は今も正しいので、画像で作る。
    編集できる PPTX が要るときは、B の `run_code` (python-pptx) で作る。
  - **DOCX**: HTML を `soffice` で Word の形式にする。
- デザインは、利用者が画面で見ているものと同じ写し (スクリプトを抜いた写し・`chat:<id>` の画像を埋めたもの) から作る。
  読み込みは `browser_preview_html` の道を使い、新しい道は作らない。
- 画面の書き出しの欄に 4 つを足す。
  - 画面が、いま見ている写し (スクリプトを抜き、`chat:<id>` の画像を埋め、直しとつまみの値も入れたもの) を送る。
    サーバーは利用者のブラウザの別のページ (`design-export`、会話のページは触らない) で、ネットワークを止めて描く。
  - モデルの道具 (`design_export`) は作らない (2026-11-29)。写しを作る仕組み (スクリプトを抜く・画像を埋める) は画面にあり、
    サーバーにもう 1 つ作ると 2 つが食い違う。モデルが PDF を渡すときは `browser_preview_html` と `browser_pdf`、
    PPTX・DOCX は `run_code` で作れる。

### D. Collabora の AI

- Collabora 26.04 に組み込まれている AI のアシスタント (横の欄・文書を読んで直す道具・承認) を使う。自分で作り直さない。
- まず dev で試す: coolwsd の `ai.api_url` を記録するだけの口に向け、何が届くかを見る (認証・ストリーム・道具・利用者)。
- RAG-System に OpenAI 互換の口 (`/api/wopi/ai/v1/chat/completions`・`/v1/images/generations`) を置き、AI-Router へ中継する。
  - Collabora のネットワークが届くのは WOPI ホスト (28080) だけなので、`/api/wopi/` の下に置く。
  - 鍵はセットアップが作る `AI_OFFICE_KEY` 1 つ (coolwsd の `ai.api_key` と backend.env)。AI-Router のトークンを `coolwsd.xml` に書かない。
  - `allow_user_settings` は false にする (利用者が勝手な宛先を向けられないように)。
  - モデルは道具を呼べる行にする (`AI_OFFICE_MODEL`、空ならチャットの既定か道具を呼べる行)。
  - 利用者ごとに分けるのは行わない (2026-11-29)。coolwsd は利用者の鍵を利用者の設定の置き場 (WOPI の UserSettings) からしか読まず、
    CheckFileInfo の `UserPrivateInfo` に入れた鍵は dev で届かなかった。AI-Router には `rag-office-assistant` として伝わる。
- この段は A〜C を止めない。

## 進捗

| # | 項目 | 状態 |
| --- | --- | --- |
| A1 | 先に送る道がどのファイルも受ける。種類 (audio・video・image・document・file) を返す。上限の設定は `AI_CHAT_ATTACHMENT_MAX_BYTES` (5 GiB)、待ちは 32 件 | ✅ 2026-11-29 |
| A2 | ターン: 先に送った文書・ファイルをエンジンに渡す (受けなくても止めない)。画像は変換した写し。文書の言葉をファイルから抜く。`only_words` を直す。添付の種類を `image`・`document` に分ける | ✅ 2026-11-29 |
| A3 | 画面: 道を分ける規則・5 GiB・3 件ずつ順に送る・録音以外の送信中の表示 | ✅ 2026-11-29 |
| A4 | 設定の名前・既定の値 (setup・参照の toml・文書・dev の env) | ✅ 2026-11-29 |
| A5 | dev で確かめる: 数 GB の PDF (疎なファイル) と本物の pptx を送る間のバックエンドのメモリ・PDF 6 件を一度に・文書だけのメッセージで言葉がモデルに届く・`run_code` で添付の xlsx を開ける | ✅ 2026-11-29。3 GiB の PDF の受け取り・会話への移動・エンジンへの写しの間、バックエンドの最大の RSS は 133 MB (`VmHWM`)。画面で PDF 6 件と pptx・xlsx の 8 件を一度に添付し、全部 200 (3 件ずつ)。文書だけのメッセージで、モデルがスライドのグラフの値を読んだ。`run_code` が添付の xlsx を `chat:<id>` で開いて合計 5,640 を出した |
| B1 | `read_file chat:<id>` の文書の言葉をファイルから抜く | ✅ 2026-11-29 |
| B2 | `open_original_file` が PDF・Office の頁を画像で見せる (`pages`)。broker に `pdftoppm` | ✅ 2026-11-29 |
| B3 | `run_code` の像に python-pptx・python-docx・openpyxl・reportlab (と日本語の字体)。説明を直す | ✅ 2026-11-29 |
| B4 | dev で確かめる: pptx の頁を見て答える・`run_code` で pptx・docx・xlsx を作って会話に出る | ✅ 2026-11-29。2 枚目の頁の画像から「Q4 が約 240」と答えた。`run_code` 1 回で pptx・docx・xlsx・PDF (reportlab、日本語) を作り、4 つとも会話に入って LibreOffice で開けた。モデルが作ったファイルを `present_files` に渡そうとしたので、`run_code` の答えに「会話のファイルとして画面に出ます」と書いた |
| C1 | サーバーの書き出し (PDF・PNG・PPTX・DOCX) と画面の口 | ✅ 2026-11-29 |
| C2 | 画面の書き出しの欄 (モデルの道具は作らない: 上の理由) | ✅ 2026-11-29 |
| C3 | dev で確かめる: スライドのデザインを 4 形式で書き出し、開いて見る | ✅ 2026-11-29。3 枚のスライドが PDF 3 頁・PNG 3 枚の zip・PPTX 3 枚 (LibreOffice で描け、python-pptx で読める)・DOCX (文字を直せる。背景の色は落ちる)。画面の欄から PPTX を保存できた |
| D1 | dev で coolwsd の AI を記録の口に向け、届くものを書き留める | ✅ 2026-11-29。調査の文書の「Collabora の AI を dev で試した結果」 |
| D2 | RAG-System の中継の口・setup の coolwsd の `ai.*` (Caddy は `/api/wopi` のまま通る) | ✅ 2026-11-29 |
| D3 | dev で確かめる: AI の欄から読んで答える・直してもらう | ✅ 2026-11-29。スライド 11 枚を日本語の 1 文に要約した (読む道具は承認のあと)。書き込める試験用の pptx で 3 枚目の本文を書き換え、WOPI で保存された。表計算 (xlsx) でも、数量の書き換えと D 列への見出しと式 (`=B2*C2` ほか) が入って保存された |
