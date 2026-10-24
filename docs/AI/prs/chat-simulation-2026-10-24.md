# `create_simulation` (チャットの中で動くシミュレーション) (2026-10-24、段 M1)

方針: [chat-features-2026-10-22.md](../plan/done/chat-features-2026-10-22.md) の M。

## 何を変えたか

| 変えたこと | 場所 |
| --- | --- |
| ツール: `title` と `html` (200 KB まで) を受け、ページを会話のメッセージの添付 (`document`・`text/html`) に置き、トレースには id・題・大きさだけを入れる。保存されていない会話・空・大きすぎるものは断る。外の読み込みらしい書き方があれば、結果に「枠が止める」と添える。定義は `defer: true` | `backend-rs/src/ai_chat/simulation.rs` (新規)・`tool_spec.rs`・`schema.rs`・`tools.rs`・`operations.rs`・`mod.rs` (`ToolPayload::Simulation`) |
| 枠のページ: インラインのスクリプトとスタイルだけを動かし、外へ何も出さない。文書は親から `postMessage` で 1 回受け取って書く (200 KB まで) | `public/simulation-frame.html` (新規) |
| 枠を持つ「ホスト」のページ: 枠を作って文書を渡し、`simulation:` の型の `postMessage` だけを上へ渡す。`frame-src 'self'` | `public/simulation-host.html`・`simulation-host.js` (新規) |
| 方針 2 つと、Caddy の 2 つの扱い (`isolated`: `X-DNS-Prefetch-Control: off`・`Referrer-Policy: no-referrer`) | `deploy/content-security-policies.env` (`SIMULATION_FRAME_…`・`SIMULATION_HOST_…`)・`setup/container/80-caddy.sh` |
| 画面: カード (題・大きさ・「動かす」「コードを見る」)。押すまで読みも動かしもしない。ページは添付から取る (`useSimulationHtml`、200 KB の検査)。`ScriptedPreviewFrame` に `src` の引数を足した | `components/AIChat/SimulationCard.tsx`・`.module.css`・`useSimulationHtml.ts` (新規)・`ToolTraceView.tsx` に 1 行・`chatTypes.ts`・`chatStreamEvents.ts`・`chatMessages.ts` (添付のカードに二重に出さない)・locales |
| 説明 | `docs/AI_Chat.md`・`docs/architecture.md` |

## 設計で決めたこと

- **枠を 2 重にした。** 方針は 1 つの枠 (`/simulation-frame.html`) だった。CDP で確かめると、その枠の中のページは CSP で `fetch`・XHR・WebSocket・画像・フォームなどを全部止められる一方、**自分の枠そのものを別のアドレスへ送る** (`location.href = 'https://外/?d=…'`) のは、枠の CSP のどの指示でも、サンドボックスでも止められなかった (外のサーバーに届いた)。ページはモデルが読んだものから書くので、読んだ中身をクエリに載せて外へ出せる。
  - Navigation API (`navigate` の取り消し) は、opaque origin のサンドボックスの中では cross-origin の移動で発火せず、使えない (試験で確かめた)。
  - 枠の移動は、**その枠を持つページの `frame-src`** が止める (Chrome は、入れ子の枠の移動を持ち主の CSP で見る)。アプリ全体の CSP に `frame-src` を足すと、ほかの外部の枠 (Office・外部サービス) を壊すので、枠を持つだけの小さいホストのページ (`/simulation-host.html`、`frame-src 'self'`) を挟んだ。
  - 枠の `frame-ancestors` は付けない: 親のホストは opaque origin のサンドボックスで、`'self'` に当たらず枠が出なくなる (試験で確かめた)。枠は親が渡した文書しか受けず、何も持たないので、ほかのページが枠に入れても得るものはない。
- **「動かす」を押すまで動かさない。** 確認待ちのカードにはしない (ファイルも書かず、外へも出ないので)。代わりに、押す前に読めるコードを出す。
- 添付の配信は HTML をダウンロードとして返す (`attachment_headers`) ので、アドレスを開いても動かない。
- 1 回のターンに作れる数の上限は置いていない (1 つ 200 KB まで。ターンの手数の上限が効く)。

## 試験

- `ai_chat::simulation` 3 件 (外の読み込みらしい書き方への注意・ページが会話に添付として残りトレースに載らない・他の利用者は読めない・空/大きすぎる/保存されていない会話の拒否)、`tool_spec` の表の試験 (行・class・生成した型)、`cargo test --workspace --lib -- ai_chat` が通った。
- vitest: `simulationFrame.test.ts` (枠とホストの方針が、閉じるべきところを閉じていること・ページの `<meta>` が方針と同じであること・文書を受ける相手と上限)・`SimulationCard.test.tsx` (押すまで読まない・押すと閉じた枠で動く・コードだけ見せる・読めないとき)・`caddyFrontendPolicy.test.ts` (2 つのページの扱い)。
- **CDP (`e2e/checks/simulation.mjs`)**: 手元の簡易サーバーが、実際のページを実際の方針と見出しで返す (Caddy は dev に無いので、`setup/container/80-caddy.sh` の `FRONTEND_OWN_POLICY_FILES` が付けるものと同じ)。外のサーバーが、届いたものを数える。
  - ページが動く (インラインのスクリプト・canvas・インラインのスタイル)。
  - `fetch`・XHR・WebSocket・EventSource・画像・スクリプト・スタイルシート・音・ワーカーが、どれも止まり、外のサーバーには 0 件 (ビーコン・フォーム・prefetch も)。
  - 親の文書・`localStorage`・Cookie・上の画面は読めず、ポップアップも開かない。
  - 枠を外へ移す 5 つの書き方 (`location.href`・`location.replace`・`navigation.navigate`・スクリプトで押したリンク・`<meta http-equiv=refresh>`) が、どれも外に届かない (`Refused to frame … frame-src 'self'`)。ホストを挟まない 1 重のときは届いた。文書内の移動 (`#hash`・`pushState`) は動く。
  - 200 KB を超える文書は書かれない。
- **CDP (`e2e/checks/chat.mjs` の `simulation-runs-on-request`)**: ビルドしたアプリで、押すまで添付を取りに行かず枠も無い → 押すとホストの枠が出てページが動く (`simulation:` の型の `postMessage` がアプリに届く) → 止めると枠が消える。この経路は開発サーバーと同じ、`<meta>` の方針だけの形 (Caddy のヘッダー無し)。
- フロントの tsc・eslint・番人 (`styleConventions`・`cssModules`・`controlNames`・`clickables`・`translationKeys` など) が通った。

## 実機で確かめていないこと

- Caddy を通した本物のヘッダー (CSP・`X-DNS-Prefetch-Control`・`Referrer-Policy`) での動き。dev の Caddy は開発サーバーの前に立つ形で、`FRONTEND_OWN_POLICY_FILES` を使わない。CSP の値と Caddy の出力は試験 (`caddyFrontendPolicy.test.ts` が `frontend_own_policy_handles` を実際に走らせて、出る行を見る) と、手元の簡易サーバー (同じ値) で確かめた。
- Firefox・Safari での動き (CDP は Chrome だけ)。
- `<link rel="preconnect">` が名前の解決を外へ出すか。
- モデルが実際に書いたシミュレーションが、この枠で動くこと (CDN の読み込みに頼る書き方は動かない。ツールの説明と使い方の行で伝えているが、小さいモデルが守るかは見ていない)。
