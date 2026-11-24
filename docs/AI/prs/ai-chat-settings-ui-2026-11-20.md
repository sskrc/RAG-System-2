# ai-chat を戻す 段 C4: チャットの設定画面 (2026-11-20)

方針: [ai-chat-move-back-2026-11-20.md](../plan/done/ai-chat-move-back-2026-11-20.md) の判断 J6 と段 C4。設定の形は [ai-chat-move-back-c2-2026-11-20.md](ai-chat-move-back-c2-2026-11-20.md)。

## 変えたこと

管理者の設定画面 (`UnifiedConfigForm`、runtime のときだけ。セットアップの画面には出さない) の AI の節の下に「チャット」の節を足した。`apps/frontend-web/src/components/Config/ChatSettings/`。

- **外部 API の接続** (`ai_chat_connections`): 一覧 (名前・種類・URL・鍵は「キー設定済み」か「キーなし」だけ・モデルの数)。追加・編集のダイアログでモデルの行を足し引きできる。鍵の欄は空のままなら今の鍵を残し、「キーを外す」でだけ消す。名前 (`router` は使えない)・重複・URL・モデルの ID はバックエンドの `chat_connections::parse` と同じ規則で保存の前に断る。
- **MCP のサーバー** (`ai_chat_mcp_servers`): 一覧と追加・編集。名前・方式 (stdio / streamable_http / sse)・コマンドと引数・URL とヘッダー・環境変数・network・使う・呼び出しごとの確認・確認なしのツール・許可 / 拒否のツール・リソースとプロンプトを出すか。一覧には環境変数の**名前だけ**を出す。画面が知らない欄は、編集しても消さずに書き戻す。
- **組み込みツール**の切り替え (`ai_chat_code_sandbox`・`_http_request`・`_yt_dlp`・`_web_search`) と、「上限とアドレス」にたたんだ残りの `ai_chat_*` (アドレス・MCP の使うサーバーとルート・同時数・ステップ数・秒・MB の行)。
- 2 つの JSON の行は `chatSettingsModel.ts` の純関数が読み書きする。空の行は「無し」、壊れた行は編集を止めてエラーを出す (上書きで壊さない)。ダイアログは `useModalLayer` で `body` へ描く (設定の form の Enter と混ざらない)。文言は ja / en の `settings.chat.*`。

## 再起動

節の頭に「ここの変更はサーバーを再起動したときに効く」と常に出す。**エンジンの作り直しは作っていない**: エンジンは `ServerState` の `OnceLock` に 1 つで、MCP の接続と常駐の背景のタスクを持つ。別の担当が `ai_chat/turns/` を触っている間に、止めて作り直す道を足すのは範囲を超えるので、起動の設定のままにした (C2 の記録のとおり)。

## 秘密

`ai_chat_mcp_servers`・`ai_chat_connections` は `[Secret]` のまま。設定の画面 (管理者の GET) は秘密の行をそのまま持つ (`ai_router_token` と同じ扱い)。この節はその値を一覧に出さない (鍵は有無だけ、MCP は環境変数の名前だけ)。セットアップの画面は秘密を空で返すので、そこには出さない。

## 試験

`ChatSettings/__tests__/ChatSettings.test.tsx`: 鍵を空で残す・外す・新しく入れる、画面が知らない欄が残る、MCP の camelCase と既定の省略、snake_case の読み、一覧が鍵を印字しない、読めない値で警告、ja / en の行の揃い。番人 (style・controlNames・modalDialogs・clickables・unusedExports) は通る。

## 行っていないこと

- MCP のつながったか・失敗の文、外部 API の死活の表示。fs にそれを返す口が無い (`Turns::round_externals` の結果は ChatLine の能力に入るだけ)。口を足すのは別の段。
- 実機 (dev) の画面確認。
