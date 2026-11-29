# チャットのブラウザの道具: いまの不安定さの構造と、他の製品の作り方 (2026-11-29)

事実だけを書く。直し方は書かない (`plan/` の仕事)。確かめていないことは「未確認」、人づての話は「また聞き」と書く。
調べた日: 2026-11-29。いまの仕組みは HEAD `4d6cf41b`。前の調査は firefox-wasm-client-browser-2026-11-20.md と firefox-wasm-spike-2026-11-20.md、選んだ経緯は ai-chat-move-back-2026-11-20.md の J10・J11 (利用者の指示)。

利用者から「やはり安定性に問題がある」と聞いた。**どの症状か (落ちる・固まる・開かないサイトがある・遅い・スマホで動かない) は記録が無く、未確認**。Issue はセキュリティの #3 (閉じた) だけ。

## 1. いまの仕組みで、壊れやすさにつながる構造

どれも構造から読んだもので、症状と結びつけて実測したものではない。

| # | 構造 | 出どころ |
| --- | --- | --- |
| S1 | エンジンは HeyPuter/firefox-wasm の Release `v0.0.1` (2026-07-15)。最後の push は 2026-07-23 で、4 か月以上更新が無い。作者の CI は「RELEASE の経路は検証していない (検証は DEBUG ビルド)」と書く | firefox-wasm-client-browser-2026-11-20.md §2.1・§2.3 |
| S2 | 外から操作する API は `load`・`resize`・`evalChrome` だけ。読み込みの完了は readyState と href を 250ms ごとに引いて推測する。失敗した宛先でも `ok` で返る (`timedOut:true`)。クリック・入力・本文の取得は、ページに注入した自前の JS (`browser-ops.js`) | browser-b1a-2026-11-20.md |
| S3 | 会話 1 つでレンダラが約 1.1GiB。これが**利用者のブラウザのタブの中**に載る | browser-b1a-2026-11-20.md (試作の実測) |
| S4 | 動く条件が多い: 安全なコンテキスト・cross-origin isolation (枠は Document-Isolation-Policy、Chrome 137+ のデスクトップだけ)・SharedArrayBuffer・WebAssembly JSPI。Safari・Firefox・iPhone では動かない。Android は DIP が M146 予定と言われていた (実機未確認) | browser-in-chat-2026-11-21.md・メモリ browser-in-chat-frame |
| S5 | 道具の実行は**画面のタブが取る**。タブが 20 秒以内に取らなければ失敗 (`CLAIM_WAIT`)。枠を外すとページが終わる。タブを閉じる・裏に回る・スマホが画面を消すと、続かない | `browser_host.rs:34-39`・browserFrame.ts |
| S6 | 定期実行 (セッションの無いターン) ではブラウザを使えない。「there is no tab」 | `schedules.rs:16` |
| S7 | 通信は WISP (WebSocket 1 本の上に TCP を多重)。TLS は wasm の中で終える。網の出口は**今もサーバー** (`/api/fs/ai/browser/wisp/`、名前を引いた後の IP でプライベートを断る) | browser-b1a-2026-11-20.md |
| S8 | 日本語のフォントは起動の後に入れている。JIT・GPU の設定は既定のまま | browser-japanese-fonts-2026-11-21.md |

前の形 (2026-11-20 の c869d0ea で消した): ai-chat の harness がサーバー側の Chrome を CDP で操作していた (`harness/src/browser.rs` 1116 行、自前の WebSocket)。画面は**操作のたびの静止画 (PNG)** で、ライブの表示も利用者の操作の受け口も無かった。Chrome は運用者が別に立てる前提で、隔離 (サンドボックス) はインストーラが用意していなかった。

## 2. 他の製品の作り方

### 2.1 OpenAI Codex / ChatGPT

公式の文書 (learn.chatgpt.com の browser・chrome-extension) から。3 つの道がある。

- **内蔵ブラウザ (@Browser)**: ChatGPT のデスクトップアプリだけ (CLI・IDE 拡張には無い)。普段のブラウザと別のプロファイル。ページは会話の横に分割で出て、利用者が注釈を付けられる。開発者モードで CDP を使える (使う前に毎回承認)。**エンジン名と、モデルが DOM を読むのか画面を見るのかは文書に書かれていない (未確認)**。
- **Chrome 拡張 (@Chrome)**: 2026-05-07 公開。利用者のいつもの Chrome・Edge・Brave ほかの、ログイン済みのタブで動く。**新しいサイトごとに許可を聞く** (一度だけ・このサイト・全サイト・断る)。履歴は毎回聞く。拡張の仕組み (debugger API か native messaging か) は文書に無い (未確認)。
- **Playwright / Chrome DevTools の MCP**: CLI で足すもの。クラウドのタスクは網の無いサンドボックスで、Playwright は headless の試験だけ。
- クラウドで動くときは「Desktop」を開くと作業を見られ、マウスとキーボードを取り上げられる。
- 前身の Operator → ChatGPT agent (2025-07): **クラウドの仮想マシンの中のブラウザ**を、スクリーンショットと仮想のマウス・キーボードで操作する。ログイン・支払い・CAPTCHA で利用者に手渡す。agent は「見るブラウザ」と「文字のブラウザ」と端末を 1 台の仮想マシンで持つ。画面を利用者に流す方式 (WebRTC か VNC か) は公開されていない (未確認)。

### 2.2 DeepSeek Harness (dsh)

**公式のリポジトリは読んでいない。公式の方式は第三者のプラグインの README からの、また聞き**。

- また聞き (tonyd2wild/DeepSeek-Harness-Browser の README): dsh 0.2 の組み込みのブラウザの欄 (`ui-sidebar-browser`) は「利用者が見るためのもので、モデルの道具は登録しない」。自動操作は**実験的な browser-use の提供元** (`chrome-devtools-mcp`・`playwright-mcp`・`stagehand`) で、既定は無効・明示して載せる・保証なし。
- コミュニティのプラグイン (README を読んだ):

| プラグイン | ブラウザの場所 | 操作 | 利用者への見せ方 | モデルの読み方 |
| --- | --- | --- | --- | --- |
| tonyd2wild/DeepSeek-Harness-Browser (MIT) | ホストが起動する本物の Chrome (専用プロファイル)。デスクトップ版はアプリの `<webview>` | 生の CDP (依存なし、WebSocket 1 本) | 会話の横の欄に **`Page.startScreencast` の JPEG を SSE で約 22fps**。クリック・スクロール・キーは CDP の Input で返す (双方向) | `innerText` (DOM の文字) |
| try-works/dsh-browser-agent (ISC) | ホストの Chrome を puppeteer-core で (既定 headless。利用者の Chrome に `--remote-debugging-port` でつなぐ道もある) | CDP | 右の欄に screencast を SSE で、**見た目が変わったときだけ**。入力は `Input.dispatchMouseEvent`/`dispatchKeyEvent` | DOM・アクセシビリティの木 (`browser_a11y`) が主、スクリーンショットは従。道具 15 |
| omdsh-dev/dsh-browser (MIT) | 利用者の Chrome / Firefox の拡張 (MV3) | 拡張の API + Chrome の debugger (本物のキー入力・貼り付け・アップロード) + トークン付きのローカルの仲立ち | ライブの欄は無い。スクリーンショットは承認の後 | 構造化した文字と、番号付きの操作できる要素の一覧 |
| dsh-agent-enhancer 0.3.9 | 専用プロファイルの Chrome / Edge (デスクトップ版) | 書かれていない | ログインの手渡し (「済んだ」を押す)・重い操作の承認 | 書かれていない |

### 2.3 自前で載せる部品

| 部品 | 形 | モデルの読み方 | 利用者への表示 | ライセンス・成熟度 |
| --- | --- | --- | --- | --- |
| microsoft/playwright-mcp | Playwright (Chromium・Firefox・WebKit)。MCP (stdio か HTTP)。`--cdp-endpoint`・拡張でつなぐ道もある | **アクセシビリティの木の snapshot と ref**。画面の座標は `--caps=vision` で任意。README は「セキュリティの境界ではない」と書く | 既定は headed。録画・注釈は `--caps=devtools` | Apache-2.0・★40k |
| vercel-labs/agent-browser | Rust の CLI + 裏のデーモンが CDP で Chrome for Testing を操作。Lightpanda・Firefox・クラウドの提供元にも差し替え可。MCP の口もある | snapshot と ref (`@e1`)。隠れた・覆われた要素へのクリックは**成功と言わずに失敗**する | `stream`・`dashboard` のコマンドがある (中身は未確認) | Apache-2.0・★54k |
| lightpanda-io/browser | Zig 製の新しいエンジン (V8・libcurl・html5ever)。**描画エンジンが無い**。CDP・WebDriver BiDi・MCP | `tree`・Markdown の出力 | 無い (スクリーンショットの扱いは README の記述が矛盾していて未確認) | **AGPL-3.0**・テレメトリが既定で有効・Windows のネイティブ無し。100 ページの巡回で最大 123MB (Chrome 2GB) という自社の数字 |
| steel-dev/steel-browser | Puppeteer + CDP の Chrome をまとめたサーバー。Docker 1 つで自前で立てられる | (使う側次第) | 見る・再生する画面がある。配信の方式は README に無い (未確認)。3000・9223 番は認証なし | Apache-2.0 |
| m1k1o/neko | Docker の中のブラウザ (Firefox・Chromium) の画面を **WebRTC** で流す。音声あり・複数人で操作 | (自動操作の口は無い) | 映像として滑らか (画像を WebSocket で送る VNC 系と対比) | Apache-2.0。資源の数字は README に無い |
| Browserbase (ホスト型) | クラウドの Chrome。Playwright/CDP | — | iframe に埋める live view。見るだけ (`pointer-events:none`) か操作もか。終わりを postMessage で知らせる | 有料・自前で立てられない |

### 2.4 共通して見えること (整理)

- 調べた製品で、ブラウザのエンジンそのものを WebAssembly で利用者のブラウザに載せているものは無かった。
- 道は 3 つに分かれる: **(a) サーバー (かクラウドの仮想マシン) の Chromium を CDP/Playwright で操作し、画面を流す**・**(b) 利用者のブラウザの拡張で、ログイン済みのタブを操作する**・**(c) デスクトップアプリに組み込んだ webview**。
- (a) で画面を見せるものは、CDP の screencast の JPEG を SSE/WebSocket で流し、入力を CDP の Input で返す形 (DSH のプラグイン 2 つ) か、WebRTC の映像 (neko) か。ホスト型は iframe の live view。
- モデルへの渡し方は、アクセシビリティの木か DOM から作った「番号付きの操作できる要素の一覧」が主流。画面の座標での操作は任意 (Playwright MCP の vision、Operator は画面が主)。
- 危ない操作は、サイトごとの許可 (Codex の拡張) か、操作ごとの承認 (DSH のプラグイン、いまの RAG-System の click/type) で止める。

## 3. 比べるための事実 (RAG-System 側)

- **サーバー側の Chrome 1 つの大きさ**: ホストの `google-chrome` を `--headless=new` で起動し、`https://www.wikipedia.org/` を開いて 10 秒後、子を含む 15 プロセスの PSS の合計が **351 MiB** (2026-11-29、1 回だけの実測。重いサイト・タブ数・長時間での増え方は未実測)。firefox-wasm の約 1.1GiB (利用者の側、S3) と同じ条件の比較ではない。
- ホストは負荷試験で OS ごと落ちた前歴がある (メモリ dev-load-test-host-oom)。サーバー側に置けば、会話の数だけサーバーのメモリを使う。
- 網の出口は今も WISP でサーバーから出ている (S7)。サーバー側に Chrome を置いても、網に出る場所は変わらない。変わるのは、**ブラウザのエンジンの脆弱性を突かれたときの被害がサーバー側に来る**こと。
- 隔離の道具はインストーラにある: run_code の gVisor (`setup/container/65-code-sandbox.sh`、docker の runtime `runsc`)。ただし既定は `AI_CHAT_CODE_SANDBOX = false`、dev は入れ子の LXD で gVisor の版を 20261109 に固定して動かしている (gvisor-20261116-in-lxd-2026-11-21.md)。**Chrome が gVisor の中で動くかは未確認**。
- 道具の出口の判定 (`ai_chat_base::egress_proxy::is_public_address`) と、承認の仕組み (click/type のカード、Issue #3 で navigate もホストごとに確認) は、どちらの形でも使える部品としてある。
- 画面には、ブラウザを出す枠 (BrowserPanel・useBrowserFrame) と、スクリーンショットを出すカードが既にある。
