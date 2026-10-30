# 同じオリジンで配る外部のスクリプトと DOM (42b)

方針: [security-leftovers-fixes-2026-10-30.md](../plan/open/security-leftovers-fixes-2026-10-30.md) の 42b。
調査: [security-leftovers-remaining-2026-10-31.md](../research/open/security-leftovers-remaining-2026-10-31.md) の 42。

## 読んだもの

| 対象 | 埋め込み方 | 結論 |
| --- | --- | --- |
| Ruffle (`.swf`) | `swf-frame.html` を opaque origin の sandbox で。meta と Caddy の CSP は `default-src 'none'`・`connect-src 'self'`。設定 (`allowNetworking: none` など) は `swf-frame.js` の固定値 | 欠陥なし。動画の中身は親が取って postMessage で渡し、枠は親の origin と source だけを受ける。セッションの Cookie は枠に届かない (SC-1) |
| EmulatorJS | `emulator.html` を `sandbox="allow-scripts allow-same-origin …"` (実質アプリと同じオリジン)。CSP は付けない | 欠陥なし。下の「EmulatorJS」を参照 |
| Scratch の GUI | `libs/scratch/editor.html` を sandbox なしの同じオリジンで。CSP は付けない | 欠陥あり。下の「Scratch」を参照 |

## EmulatorJS (欠陥なし)

- 設定の入口は `window.EJS_*` で、`emulator.html` のインラインのスクリプトが決める。ローダー (`loader.js`) が読むのは `EJS_externalFiles` などのグローバルだけで、DOM の属性・URL の query・ROM の中身から設定を読む経路はない。
- query の `rom` と `system` は `emulator-params.js` が固定の表と内容配信の道だけに絞る (SR-1。`emulatorParams.test.ts` が見る)。
- `localStorage` は `ejs-settings` と核ごとの鍵で、自分のものだけを読み書きする。
- CDN への取りに行く 2 か所は `emulator.html` が fetch と XHR で塞いでいる。
- 残る前提: ROM のバイトは WASM の核が読む。核の脆弱性は静的な読みの外。

## Scratch (欠陥)

### 欠陥

- scratch-vm の `loadExtensionURL` は、同梱していない id が来ると、同じオリジンの Worker (`extension-worker.js`) を作り、その id (URL) のスクリプトを読み込む。
- プロジェクトのファイル (`.sb3`) は、使う拡張を URL で名指しできる (`extensionURLs`、id が URL そのもの)。
- エディターはアプリのオリジンで動き、CSP を持たない (`setup/container/80-caddy.sh` が `/libs/scratch/*` をアプリの CSP から外している)。
  開く人のセッションで、ファイルの作者が選んだスクリプトが動く経路になる。

### 変えたこと

- `public/libs/scratch/extension-gate.js` を足し、`vm.extensionManager.loadExtensionURL` を、同梱の拡張 13 個の id 以外では拒否する形に包む。
  `editor.html` が、プロジェクトを読み込む直前 (`loadBuffer`) に 1 回だけ適用する。
- 外の拡張が要るプロジェクトは、エディターの読み込みエラーで開けなくなる。
- CSP を足す案は取らなかった。`editor.html` はインラインのスクリプトを 2 つ持ち、バンドルの動作を実機なしで確かめられないため。ゲートは同梱の表だけに頼るので、バンドルを更新して拡張が増えたら表に足す (README に書いた)。

### 確かめたこと

- 新しい `src/__tests__/scratchExtensionGate.test.ts` 2 件 (同梱の id は通り、URL・相対パス・data URL・空は拒否される。`editor.html` が読み込みの前に適用している)。
- バンドルの `loadExtensionURL` の中身と、同梱の拡張の表 (13 個) を `gui/scratch-gui-standalone.js` で読んで確認した。
- 実ブラウザでのプロジェクトの読み込みはしていない。

## 残したこと

- ライブラリのスプライト・背景・音は、上流のとおり `assets.scratch.mit.edu` から取る (README に既にある)。
