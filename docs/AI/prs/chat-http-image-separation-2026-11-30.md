# http_request の画像のダウンロードを伝え、音源の分離でモデルを選べるようにした (2026-11-30)

調査は `chat-http-image-context-separation-2026-11-30.md` (research)、段は同じ名前の plan の H1・S1。C1 (送る文脈の大きさ) は利用者の決め待ち。

## H1: http_request

- 道具の説明の最初の文を「公開ウェブへ HTTP 要求を送り、テキストの応答は読み、画像・PDF などは会話のファイル (chat:<id>) に
  ダウンロードします (curl のようなもの)。」にした。後で読み込む道具は、読み込む前はこの 1 文だけが一覧に出る
  (`ToolSet::index_lines`、90 字で切る)。84 字で、切れない。
- 案内 (`ToolSpec::guide`) にも「画像・PDF などテキストでない応答は会話のファイルになるので、URL の画像をダウンロードするのにも使える」を足した。
- 試験 `the_line_a_deferred_tool_is_named_by_says_it_downloads_files` (一覧の 1 行が画像・ダウンロード・chat:<id> を言い、切れていない)。

## S1: separate_audio

- AI-Router が `GET /v1/engines` で言う分離のモデル (`separation.models`) を、`Reachability::separation_models` (ハーネス。既定は空、
  `Arc` も転送する)・`ChatReach::separation`・`Liveness::separation_models` で道具に渡す (曲の `music_engine` と同じ道)。
- 道具に `separation_model` (言われたモデルの id の enum) を足し、`stems` の項目も言われた音源の名前の enum にした。説明に
  「モデルごとに分けられる音源」と既定のモデルを書いた (dev の AI-Router では、vocals・instrumental の `UVR-MDX-NET-Inst_HQ_3` が既定、
  4 つに分ける `htdemucs`、6 つに分ける `htdemucs_6s`)。
- 呼ばれたら、AI-Router に頼む前にモデルと音源の組を確かめる (`separation_params`)。選んだモデルに無い音源を頼まれたら、
  それを作るモデルの名前を添えて、モデルが直せる誤りにする。`separation_model` も AI-Router に送る (前は `stems` だけで、
  いつも先頭のモデルになっていた)。AI-Router が何も言っていないときは、欄をそのまま送って AI-Router に任せる。
- 試験 `a_separation_names_the_models_ai_router_said_and_sends_the_one_asked_for`。

## U1: image_upscale (同じ日の後から)

- 利用者の指示: 高解像度化のモデルを指定できるようにする。S1 と同じ道 (`Reachability::upscale_models`・`ChatReach::upscale`・
  `Liveness::upscale_models`) で、AI-Router が言う `upscale.models` (`id`・`scale`・`label`・`description`) を道具に渡す。
- `upscale_model` を言われたモデルの id の enum にし、説明にモデルごとの倍率と言葉、既定のモデルを書いた。外れた id は頼む前に
  モデルが直せる誤りにする (`upscale_params`)。AI-Router が何も言っていないときは、そのまま送って AI-Router に任せる。
- 試験 `an_upscale_names_the_models_ai_router_said_and_sends_the_one_asked_for`。`cargo test -p fs --lib ai_chat::turns` 59 件・
  harness 291 件、clippy 0 件。

## 確かめたこと

- `cargo clippy --workspace --all-targets -- -D warnings` 0 件。`cargo test -p ai-harness --lib` 291 件、`cargo test -p fs --lib` 1,644 件 (1 ignored)。
- 本物のモデルと AI-Router では、まだ試していない。

