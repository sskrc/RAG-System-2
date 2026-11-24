# 設計の監査の残り 14 項目の直し (2026-10-30)

> 2026-11-15 に分けた (最終の整理): AR-107 以外の 13 項目は ✅ (うち AR-8・AR-110 は行わない) で、この文書を `done/` に置く。AR-107 の残り (使われない pub の 17 件を 0 にして `continue-on-error` を外す) は [architecture-review-leftovers-remaining-2026-11-15.md](../done/architecture-review-leftovers-remaining-2026-11-15.md) へ。

元の調査: [architecture-review-remaining-2026-10-26.md](../../research/done/architecture-review-remaining-2026-10-26.md)。ID (`AR-n`) は元の監査のまま。

## 行わないもの

- **AR-8 (`Box<dyn Error>` に包む)**: 文言で分岐していた受け手は全部型にした (10-17・10-18)。包んだまま返す所に、型で分けたい受け手は今は無い。275 か所の型を変えても、挙動も正しさも変わらない。受け手が型で分ける必要ができたら、その経路だけを型にする。
- **AR-110 (yomitoku の差し替え)**: 調査の時点で「判断は妥当で、記録としての指摘」。版は `pyproject.toml` で固定し、出力が 1 ビットも変わらないことを試験が確かめている。

## 方針

### AR-27. 中継の表を 1 つにする

- Caddy の `CADDY_PROXY_ROUTES` と Vite の `server.proxy` を、1 つの表から作る (セットアップと `vite.config.ts` が同じ表を読む)。
- Vite の既定のバックエンドのポートを `FS_API_PORT` に従わせる。
- `scripts/check-proxy-routes.sh` は、表が 1 つになって要らなくなるなら消す。残すなら、本文の上限・ヘッダの剥がし・ブロックするパスも比べる。
  - 結果: 突き合わせの部分は要らなくなって消し、Collabora の許可表の検査だけを `scripts/check-collabora-gate.sh` に残した (中身は経路の比べ合いと別の約束)。

### AR-28. dev の `/share` は Vite が答える

- dev の Vite のページはインラインのスクリプトが要り、アプリの CSP の下では動かないので、dev はこのままにする。
- その代わり、共有のページの HTML (OGP の meta と CSP のヘッダ) を、バックエンドの試験で確かめる。試験が既にあれば、行わないと決めて理由を書く。

### AR-37. 設定の既定値を Python に重ねて書かない

- AI ワーカーの `os.getenv(名前, 既定)` のうち、設定の表と同じ名前を読むもの (`PHOTO_IMAGE_EMBEDDING_MODEL` など) の既定を、表の 1 か所から取る。バックエンドが渡す値か、表から作った既定の一覧を読む。

### AR-80・AR-81. プレビューでできることを、開いた呼び手でなくファイルで決める

- テキストの保存を、呼び手の `onSave` でなくオーバーレイ (と登録表のビューア) が持つ。どこから開いても、書ける利用者は保存できる。
- 「エミュレータで開く」の `forceEmulatorActive` も、呼び手の状態でなく、ファイルと選んだ開き方で決める。
- ほかに呼び手ごとに渡す props (顔の操作・MIDI の位置など) を洗い、ファイルで決められるものはオーバーレイの中で決める。

### AR-82・AR-86. ファイル形式の対応を表 1 つに寄せる

- 残りの 4〜7 (Monaco の言語・動画の MIME の表と `'video-native'` の一覧・`FullPreviewOverlay` と `FileDetailsSidebar` の名指しの特例・サムネイルを出すかの判定) を、`FILE_KIND_EXTENSIONS` の行の属性か、登録表の行に移す。
- 新しい形式を足すときに触る所を、表の行と登録表の行にする。試験が、種別ごとに必要な属性があることを確かめる。
- AR-86: zip の中身で形式を決める経路 (コミック・埋め込みのプレビュー・Gerber・ROM) を、1 つの判定に寄せる。

### AR-84. 共有のページとエクスプローラで、一覧の操作を共有する

- `SharedView.tsx` が自前で持つ名前の変更・削除・新規フォルダ・ドラッグ&ドロップ・選択分の ZIP を、エクスプローラと同じフック・部品にする。タッチの複数選択とスワイプも同じものを使う。
- 状態の持ち主の段 S7 ([frontend-state-owners-2026-10-30.md](../done/frontend-state-owners-2026-10-30.md)) と同じ担当で行う。

### AR-89. 大きさを測る土台を 1 つにする

- 自前で `ResizeObserver` を作るファイル (23) のうち、大きさを測るだけのものを `useElementSize` / `useElementWidth` にする。
- 画像の部品が 2 系統 (`ZoomablePreviewImage` と `useStagePanZoom`) なのは、10-18 に決めたとおり残す。

### AR-105. AI サービスの約束事を、2 つの言語が同じ試験で確かめる

- `/api/ai/status`・load・unload の約束事を、Python (`apps/ai-worker/main.py`) と Rust (`whisper_service`) の両方が、同じ取り決めの例 (JSON) に対して試験する。実装を 1 つにはしない (言語が違うのは、whisper サービスを Rust で書いた理由のため)。

### AR-107. CI が見ていないもの

- vite build: ベンダリングの資産を `scripts/assets-dist.py ensure` で取ってから組む。
  - 補足 (2026-10-30): 組み立て自体は `public/` を読まない (`copyPublicDir: false`)。取らずに組めることを、git archive の木で確かめた。ensure を足すのは、セットアップが配る `dist` + `public/` の資産がリリースから取れ sha256 が合うことを CI で見るため。WebVensim は別のリポジトリのリリースなので、`secrets.WEB_ASSETS_TOKEN` (無ければ `github.token`) で読む。
- pub の死蔵: `scripts/dead-pub-scan.sh` を CI で回す。

### AR-116. ファイルの中でしか使わない export を外す

- ほかのファイルから参照されない関数・定数の `export` を外す。テストからだけ参照する口 (12 個) は残す。ほかの段が全部済んでから、最後に行う。

## 進み具合

| 段 | 内容 | 状態 |
| --- | --- | --- |
| AR-8 | 行わない (上の理由) | ✅ 行わない |
| AR-110 | 行わない (上の理由) | ✅ 行わない |
| AR-27 | 中継の表を 1 つに | ✅ 描いた Caddyfile を前後で diff (本番・dev とも差 0)・cargo setup_script 30 件・vitest proxyRoutes.contract 5 件・tsc/eslint・Vite の設定を実際に読み込んで 11 経路と FS_API_PORT ([prs](../../prs/architecture-review-proxy-routes-2026-10-30.md)) |
| AR-28 | 共有のページの HTML を試験で確かめる | ✅ 試験が無かったので足した: cargo `share_page_html` 1 件・`api::shares` 96 件・clippy 指摘なし ([prs](../../prs/share-page-html-test-2026-10-30.md)) |
| AR-37 | 設定の既定値を Python に重ねない | ✅ ai-worker の unittest 133 件 (dev の venv)・番人 test_worker_settings 7 件 (表の既定・足りない値で起動が止まる・表の名前の getenv が戻ると落ちる)・check-settings-registry.sh 全 OK ([prs](../../prs/ai-worker-settings-2026-10-30.md)) |
| AR-80・81 | プレビューでできることをファイルで決める | ✅ tsc・eslint・vitest FileExplorer 132 ファイル・新しい番人 emulatorChoice 4 件・e2e text-saves-from-chat (着手時の HEAD は落ち、直した版は通る)・explorer 台本 29 件・preview の dirty-close と vensim ([prs](../../prs/preview-save-and-emulator-by-file-2026-10-31.md)) |
| AR-82・86 | 形式の対応を表に寄せる・zip の判定を 1 つに | ✅ tsc・eslint・vitest 全件 (落ちる 3 件は他の変更の ChatThreadView・PersonDetailView で、この段の外)・新しい番人 editorLanguages 3 件と archiveRoute 5 件・画面 vwa-emulator・vwa-embedded・vwb-archive・vwb-collab-editor・vwb-gzip-text・vwc-comic・vwc-gerber(-list) が前の版と TOTAL 0・e2e text-saves-from-chat と dirty-close ([prs](../../prs/preview-format-tables-2026-10-31.md)) |
| AR-84 | 共有のページの一覧の操作をエクスプローラと共有 | ✅ tsc・eslint・vitest 146 ファイル・エクスプローラの台本全部と新しい shared-write-ops・shared-drop-upload・shared-touch が通る (前の版で shared-write-ops・shared-drop-upload は同じく通り shared-touch は無い)・画面 misc-share-files(-mobile) TOTAL 0 ([prs](../../prs/shared-view-state-and-ops-2026-10-30.md)) |
| AR-89 | 大きさを測る土台を 1 つに | ✅ 測るだけの 3 つ (Pcap・Sequence・Touchstone) を useElementSize へ・番人 elementSize 2 件・tsc/eslint・vitest Viewers 114 ファイル・画面 vwc-sequence・pcap・touchstone 12 場面が TOTAL 0 ([prs](../../prs/architecture-review-element-size-2026-10-31.md)) |
| AR-105 | AI サービスの約束事を同じ例で試験する | ✅ 例 docs/ai-service-lifecycle.json (3 場面)・Python の unittest 134 件 (3 つの系統を例で)・cargo test -p rag-core --lib whisper_service 9 件・clippy 指摘なし ([prs](../../prs/ai-worker-lifecycle-contract-2026-10-30.md)) |
| AR-107 | CI に vite build と pub の死蔵 | vite build は済み: 資産を ensure (4 つ取れ verify OK)・取らずにも取ってからも vite build が通る (clean な git archive の木)。pub の死蔵は途中: dead-pub-scan.sh は workspace 分割から組めなかったので直し、CI に足した (`continue-on-error`) が、17 件の指摘が残る ([research](../../research/done/dead-pub-items-2026-10-30.md))。全部消すまで ✅ にしない ([prs](../../prs/architecture-review-ci-assets-2026-10-30.md)) → **残りは [architecture-review-leftovers-remaining-2026-11-15.md](../done/architecture-review-leftovers-remaining-2026-11-15.md) へ分けた** (vite build の分は ✅) |
| AR-116 | 要らない export を外す | ✅ コンパイラ API の洗い出しで 181 か所の export を外し (使われない 2 つは物ごと消した)・番人 unusedExports 1 件・tsc・eslint 0 エラー・vitest 全件 (落ちる 3 件は前から: focusVisible 2 件の ChatThreadView.tsx:32 と styleConventions の PersonDetailView、どちらも未変更)・本番の build が通る ([prs](../../prs/architecture-review-unused-exports-2026-10-31.md)) |
