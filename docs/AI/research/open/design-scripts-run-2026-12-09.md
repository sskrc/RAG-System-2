# デザインの道具とスクリプト: 今の動き (2026-12-09)

利用者の問い (12-09): 「AIChat のデザインツールにおいて、デフォルトでスクリプトを実行するように。AI がスクリーンキャプチャする場合も
スクリプトが動いている状態で撮るように。スクリプトのエラーや任意のスクリプトを一時的に実行するような機能はあるか。無いなら実装して dev を更新」。

方針は同じ名前の plan。

## 1. 答え: どれも無い

| 聞かれたこと | 今 |
| --- | --- |
| デザイン領域で既定でスクリプトを動かす | 無い。既定はスクリプトを抜いた写し (`designSanitize.ts` の `staticDesignDocument`、枠は `sandbox="allow-same-origin allow-modals"`)。「動かす」を押したときだけ 2 重の枠 (`simulation-host.html` → `simulation-frame.html`) で動く |
| AI の絵をスクリプトが動いた状態で撮る | 無い。`design/view.rs` の `draw_design` は画面の写し (スクリプトなし) を `Tab::draw_static` で描いて撮る。試験 `a_design_is_drawn_as_the_design_area_draws_it` は「スクリプトが動かない」ことを確かめている |
| スクリプトのエラーを知る | 無い。利用者の画面にも AI の結果にも出ない。`browser_console` は会話のページだけで、デザインには使わないと決まり (`MAKING` の 9) が言う |
| 任意のスクリプトを一時的に動かす | 無い。`browser_evaluate` は会話のページ (利用者のログインのあるもの) に対してで、毎回カード |

## 2. 既定でスクリプトを動かさない理由だった決め

- `design-workspace-2026-11-23.md` (plan) の決め 4: 「モデルのスクリプトは自動では動かさない」。理由は WebRTC の穴 (RS-28、
  `ai-router-security-fixes-2026-11-01.md`): Chrome は CSP の `webrtc 'block'` を持たず、スクリプトの動く枠は TURN へデータを出せる。
  シミュレーションのカード (`SimulationCard.tsx`) は、初めて見るものはコードを開いて「動かす」を出す (`simulationReviewed.ts`)。
- 今回はその決めを利用者が替える。残る危うさは「モデルの HTML (会話が読んだ物を含みうる) が、利用者のブラウザから WebRTC で外へ出せる」こと。

## 3. 写しと枠の事実

- デザイン領域 (`DesignWorkspace.tsx`) は、作品 (`design_create`・`design_update`・領域で残した版) とシミュレーション (`create_simulation`・
  `update_simulation`) を同じ一覧 (`collectDesigns` ← `simulationPagesOf`) に並べる。`SimulationRef` に種類は無い。トレースの行の `tool` で分かる。
- コメント・直接の編集・つまみ・印刷・書き出しは、親が写しの DOM を触る (`allow-same-origin`)。スクリプトの動く枠に `allow-same-origin` を足すと、
  モデルのコードがアプリの origin を持つので、同じ枠ではできない。
- 「動かす」の枠は欄いっぱいで、デスクトップ・タブレット・スマホの幅も紙の幅も効かない (`.runFrame` は 100%)。
- `simulation-frame.html` は 200 × 1024 字より長い文書を黙って捨てる。デザイン領域は会話の画像を `data:` で入れた文書 (`useDesignPictures`) を
  渡すので、画像のある作品は「動かす」で白いまま。
- `simulation-frame.html` は `document.open()` で文書を書く。`document.open()` は window の受け手も消す (HTML の document open steps)。
  `simulation-host.js` は `simulation:` で始まる種類の知らせだけを親へ上げる (今は誰も使っていない)。

## 4. サーバーのブラウザの事実

- `Tab::preview` は `PREVIEW_POLICY` の `<meta>` を文書の**前**に付けて `Page.setDocumentContent` に渡す。`<!doctype html>` より前に何かあると
  doctype は無視され、**互換モード (quirks)** になる。ホストの chrome-headless-shell で `document.compatMode` が `BackCompat` になることを確かめた。
  デザインの絵 (12-01)・書き出し (PDF・PNG・PPTX・DOCX)・`browser_preview_html` が、利用者の画面 (標準モード) と違う組み方で描かれていた。
  画面の側は `withLeadingMeta` が doctype を先に置くので標準モード。
- `preview` はスクリプトを動かす (`script-src 'unsafe-inline' 'unsafe-eval'`)。通信は `Fetch` で全部止め、`connect-src 'none'`・`frame-src 'none'`。
  コンソールと例外は最初から記録する (`record_devtools`、`Tab::console`)。保存先 (localStorage) の代わりは無い。about:blank の文書なので、
  `localStorage` を読むと例外になる (利用者の枠は `simulation-frame.html` が代わりを渡す)。
- ブラウザの WebRTC は `--force-webrtc-ip-handling-policy=disable_non_proxied_udp` で UDP を出さない。TCP の TURN は出口のプロキシ
  (公開の 80・443) を通りうる。`browser_preview_html` が「読んだ後はカード」なのはこのため (`browser_host.rs` の `approval`)。
  デザインの絵 (12-01) がカードを出さない理由の 1 つは「スクリプトを抜いている」だった。
- 無限ループのスクリプトは描画の主スレッドを止める。`Runtime.evaluate` の `timeout` は評価する式にだけ効く。
