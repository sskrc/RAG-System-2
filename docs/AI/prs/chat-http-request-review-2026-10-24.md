# `http_request` のセキュリティの見直し (2026-10-24、段 O2)

方針: [chat-features-2026-10-22.md](../plan/done/chat-features-2026-10-22.md) の O2。見直した対象は [chat-http-request-2026-10-24.md](chat-http-request-2026-10-24.md) (O1) の実装 (`ai_chat/http_request.rs`・`core/src/http.rs` の `EgressClient`・URL の検査の分け方・カードと画面への出し方・設定)。

書いた本人の目を離して、「モデルが書く引数」「プロンプトインジェクションで動かされたモデル」「応答を返す側のサイト」の 3 つを攻撃者として、入口から出口までを読み直した。

## 直したもの

| # | 見つけたこと | 直し方 |
| --- | --- | --- |
| 1 | **トレースのログ (`AI_CHAT_TRACE_ENABLED`、既定はオフ) に `Authorization` の値がそのまま出る。** `log_chat_trace` が伏せるのは `raw` の鍵と本文の鍵だけで、`headers.Authorization` も、呼び出しの `arguments` を JSON の文字列で持つ形 (`"arguments": "{\"headers\": …}"`) の中も、そのまま書いていた。カードと画面の伏せ (`pending_for_screen`) では届かない道。 | `trace.rs` に `is_secret_key` (`authorization`・`api-key`・`token`・`secret`・`password`・`cookie`・`credential`・`signature` を含む鍵の文字列は `[REDACTED]`。`session_id` などは残す) を足した。`arguments` が JSON の文字列なら、中を解釈して同じ規則を当ててから書く。試験 `credentials_are_kept_out_of_the_trace` |
| 2 | **全体の時間の上限が無い。** 1 回ごとの要求は 30 秒だが、リダイレクトを 5 回追うと最大 3 分、プロキシの向こうの応答が遅い相手でツールの 1 歩を長く塞げた。 | `fetch` を 60 秒の全体の上限で包んだ (`TOTAL_TIMEOUT`) |
| 3 | **URL の長さに上限が無い。** 長い URL は、読んだ中身を URL に載せて運ぶ道の幅になる。カードにも出し切れない。 | `url` は 4,096 字まで (`URL_MAX_CHARS`)。試験 |

## 読んで、直さなかったもの (理由つき)

- **プロキシの迂回。** `reqwest::Proxy::all` は明示のプロキシで、環境の `NO_PROXY`・`HTTP_PROXY` に勝つ。リダイレクトは自分で追い (`Policy::none`)、行き先を毎回 URL の検査 → プロキシの検査に通す。URL の検査をすり抜ける書き方 (`2130706433`・`0x7f.1`・`017700000001`・`[::ffff:127.0.0.1]`・`localhost.`) は、`url` クレートが `127.0.0.1` などに直す (試験済み) か、名前としてプロキシが解決して断る。
- **DNS の再束縛。** プロキシは名前を 1 回解決し、**全部のアドレス**を検査して (公開と私用が混ざった名前は丸ごと断る)、検査したアドレスへつなぐ。名前を引き直す道が無い。
- **資格情報のリダイレクト越しの漏れ。** 秘密になりうる見出しは、元のオリジンの外へは付けない (別のオリジンの試験あり)。本体のある要求はリダイレクトを追わない。`Referer`・Cookie は付かない (Cookie の機能は入れていない)。
- **見出しの注入。** CR・LF や空白の入った名前と値は `HeaderName`・`HeaderValue` の検査で断る。`Content-Length`・`Transfer-Encoding`・`Connection`・`Upgrade`・`Expect` はモデルに付けさせない。
- **応答側の攻撃。** 読むのは 1 MB まで・テキストの種類だけ (gzip は `reqwest` の機能が入っていないので展開しない = 展開爆弾が無い)。応答の見出しは 300 字で切る。本文は「信頼できないデータ」と書いて渡す。`Set-Cookie` は無視される。
- **許可ホストの広げすぎ。** `*.example.com` は `example.com` 自身にも `evil-example.com` にも当たらない (試験あり)。許可は GET と HEAD だけで、変える要求は効かない。
- **カードの偽装。** カードの行き先は `Url` の正規化した形 (`https://example.com\@evil.com/` のような書き方は、カードにも実際の送信にも同じ解釈で出る)。引数の表示は、モデルが書いた形のまま。
- **「常に許可」の広がり。** 鍵は行・method・ホストごと。POST への許可が GET や別のホストに広がらない。
- **サブエージェント。** `explore` には出ない (`Read`・`WebSearch` だけ)。`general` の子のカードは親のターンのもので、画面に出る前に `pending_for_screen` を通る (子の `pending` も `StepEnd::Pending` を経由する)。
- **フルアクセス。** `http_request` もほかの確認待ちの道具と同じく、フルアクセス・「常に許可」では確認しない。読んだ後の GET も、変える要求もである。プロンプトインジェクションで動かされると、確認なしで外へ送れる。これは `web_search`・yt-dlp と同じ作りで、管理者が「チャットの『フルアクセス』を許可」を切れば全員が都度確認になる。この見直しでは変えない (フルアクセスの意味そのもの)。

## 残る危険 (受け入れたもの)

- **URL のクエリに入れた秘密は、カードとトレースに出る。** 見出しと違い、URL は利用者が確かめるために全文を見せる必要がある (読んだ中身を URL に載せて運ぶ攻撃を、利用者の目で止める道なので)。API の鍵を URL のクエリに書く API を使うときは、見出しで渡すか、そのホストを許可リストに入れる。
- **読んだ後の許可ホストへの GET は確認なしで、URL に中身を載せられる。** 許可リストは、そのホストが外へ漏らさないと管理者が信じる範囲を書くもの。

## 試験

`ai_chat::http_request` と `ai_chat::trace` の 16 件が通った (`cargo test --workspace --lib -- ai_chat::trace ai_chat::http_request`。新しい試験は `credentials_are_kept_out_of_the_trace` と、URL の長さの検査を足した `the_url_must_name_the_public_web`)。clippy は M1 のあとにまとめて流す。
