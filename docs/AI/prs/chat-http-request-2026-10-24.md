# `http_request` (curl のようなツール) (2026-10-24、段 O1)

方針: [chat-features-2026-10-22.md](../plan/open/chat-features-2026-10-22.md) の O。見直し (O2) は同じ文書の下の節に書く。

## 何を変えたか

| 変えたこと | 場所 |
| --- | --- |
| ツール本体: 引数の解析 (`HttpRequest::parse`)・見出しの拒否・カードの規則 (`needs_card`)・許可ホスト (`host_is_allowed`)・カード (`http_request_confirmation_card`)・送信と手動のリダイレクト (`fetch`)・応答の整形・承認後の実行 | `backend-rs/src/ai_chat/http_request.rs` (新規) |
| 外向きのクライアント: 要求ごとに専用の `EgressProxy` を立て、そのプロキシだけを通す `EgressClient`。`Clients::egress()` (公開ウェブの方針)・`Clients::egress_with(policy)` (試験用)。他の場所で `reqwest::Client` を作らない | `backend-rs/core/src/http.rs` |
| URL の検査を、yt-dlp 用の 1 つの関数から 2 つに分けた: `parse_http_url` (形・認証情報なし) と `refuse_non_public_url` (ポート 80/443・アドレスで書かれたプライベートな行き先)。yt-dlp は今までどおり `AI_YTDLP_ALLOW_PRIVATE_URLS` で後者を飛ばせる。`http_request` は飛ばせない | `ai_chat/fs_helpers.rs` |
| 表の行 `http_request` (`ToolClass::HttpRequest`・`Switch::HttpRequest`・`defer: true`)。小さい class を足したので、`explore` の子には出ない。`tool_reads` は呼んだ会話を「読んだ」ことにする | `tool_spec.rs`・`schema.rs`・`tools.rs`・`approval.rs` |
| カードの差し込み (`web_search` のカードの次) | `agent_step.rs` |
| 承認後の実行と、承認の続きの結果 (16,000 字) | `operations.rs`・`followup.rs` |
| 画面とトレースに出す `pending_operation` は、秘密になりうる見出しの値を `***` にしたもの。サーバーが登録した元の操作は、そのまま | `runtime.rs` (`pending_for_screen`) |
| 設定 2 つ: `ai_chat_http_request_enabled` (既定 **オフ**)・`ai_chat_http_allow_hosts`。画面は「チャットに http_request を使わせる」のスイッチと、入れたときだけ出るホストの欄 | `core/src/settings.rs`・`setup/host/10-settings.sh`・`docs/settings-reference.toml`・`UnifiedConfigForm.tsx`・locales・生成した型 |
| システムプロンプトの「外へ送ってはいけない」の行に `http_request` と、見出し・本体を足した | `prompt.rs` |
| 説明 | `docs/AI_Chat.md` |

## 決めたこと

- **許可ホストは GET と HEAD にだけ効く。** 方針は「許可リストのホストだけ確認を外せる」とだけ書いていた。変える要求 (POST など) は、行き先を管理者が信じていても、モデルが組んだ本体を送る道なので、確認待ちのまま残す。
- **本体のある要求は、リダイレクトを追わない。** 301・302・307・308 の応答をそのまま返し、`Location` を見せる。カードで承認したのは 1 か所で、本体を別のホストへ送り直さないため。
- **見出しの拒否は、外すのでなく断る。** 黙って外すと、モデルは付いたつもりで進む。
- **応答は上限まで読んで切る** (`read_capped`)。方針は `read_text_capped` (超えたらエラー) だったが、1 MB を超える HTML のページは普通にあるので、最初の 1 MB を渡し、「ここまで」と添える。
- 秘密の見出しの判定は名前で行う (`auth`・`key`・`token`・`secret`・`password`・`cookie`・`credential`・`signature`・`session` を含む)。値を見分ける方法は無い。
- DNS の再束縛は、プロキシが名前を 1 回解決して検査し、検査したアドレスへつなぐ作り (`EgressPolicy::open`) で防ぐ。名前を引き直す道が無い。試験は `localhost` の名前の経路 (名前 → 検査したループバックのアドレスへ接続) と、公開の方針で名前が拒まれる経路。

## 試験

- URL: プライベート・ループバック・リンクローカル・CGNAT・`0.0.0.0`・IPv6 のループバックとその写し・10 進/16 進/8 進の書き方・80/443 以外のポート・認証情報・`ftp`・`file`・`gopher`・スキームなし・`-` で始まる値 (22 件を断り、公開の URL は通す)。
- メソッド・見出し・本体: `TRACE`・`CONNECT` を断る、GET の本体を断る、本体の上限、`Host`・`Cookie`・`Proxy-*`・`X-Forwarded-*`・`X-Internal-*`・`Content-Length`・`Transfer-Encoding`・`Connection` を断る、CR/LF の混入と名前の不正と重複を断る。
- 許可ホスト (`*.` の意味、末尾のドット、似た名前・親・子を通さない)・カードの規則 (変える要求は常に、GET は読んだ後、許可ホストの GET は通す、許可ホストの POST は通さない)。
- カード: 秘密の見出しが画面・トレース・`preview.arguments` に出ず、サーバーの元の操作には残る。「常に許可」の鍵が method とホストを含む。解析できない呼び出しはカードにならない。
- 通信 (ループバックの試験サーバー): テキストを読み、バイナリは種類と大きさだけ・先頭の 1 MB で切る・同じオリジンのリダイレクトでは `Authorization` を付けたまま、別のオリジンでは付けず、ふつうの見出しは付ける・プロキシが断る行き先へのリダイレクトは通らず (行き先のサーバーに 0 回)・リダイレクトの輪は 5 回で終わる・本体のある要求はリダイレクトを追わない。
- 公開の方針: `localhost` の名前 (http・https) が断られ、行き先のサーバーに 0 回。
- 切れているとき (既定) は出ず、ツールを直接呼んでも断る。入れても、プライベートなアドレスは断る。
- `cargo test --workspace --lib`: 1,408 件が通り、2 件が落ちた (どちらも環境の既知の落ち)。dev コンテナの toolchain の clippy は、他の段 (Y1) の `ani_cursor.rs` の新しい指摘 1 件を除いて 0 件。フロントの tsc・関係する vitest・番人 (292 件) が通った。

## 実機で確かめていないこと

- 本物のサイト (https) への要求。CONNECT のトンネルの経路は、`core/src/egress_proxy.rs` の試験と同じものを使うが、このツールからは通していない。
- 承認のカードの画面の見え方 (秘密を伏せた引数の表示)。
