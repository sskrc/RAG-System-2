# dev の実画面の確認で気づいたこと (2026-10-14)

名前の無いボタンを直したとき (`unnamed-icon-buttons-2026-10-14.md`)、dev を headless Chrome で開いて確かめる途中で見つけた。どちらもボタンの名前とは関係しない。まだ直していない。

## 1. dev ではトラッカーのプレビューが開けない

dev は DEV_MODE で、Vite の開発サーバーがリポジトリをそのまま配っている。この開発サーバーは、`public/` のファイルを `import()` すると 500 を返す。

- `TrackerPlayer.tsx` は、手元に置いた libopenmpt のランタイムを `import(/* @vite-ignore */ '/libs/chiptune3/chiptune3.js')` で読む。開発サーバーはこれを `/libs/chiptune3/chiptune3.js?import` として受け、500 と次のエラーを返す: `This file is in /public and will be copied as-is during build without going through the plugin transforms, and therefore should not be imported from source code.`
- 同じファイルを `?import` 無しで GET すると 200 である。
- そのため、dev で `.mod` などのトラッカーの形式を開くと、ビューアのエラー境界に落ちる。模擬の API の上で dev の開発サーバーに `chip.mod` を開かせて確かめた。
- 本番のビルドでは起きない。同じ場面を本番のビルドで開くと、再生・一時停止・停止まで通った。
- `/libs` のランタイムを `import()` で読むのはトラッカーだけである。MMD (`ammo.wasm.js`) と DjVu (`djvu.js`) は `<script>` で読むので、開発サーバーでも通る。
- `?import` は、Vite の開発サーバーのクライアントが `import()` の URL に付ける (`injectQuery`)。`/` か `.` で始まる URL にだけ付け、オリジン付きの URL には付けない。
- `?import` を避けても、dev ではトラッカーは鳴らない。libopenmpt は AudioWorklet で動き、ブラウザは AudioWorklet を安全なコンテキスト (HTTPS か localhost) でしか出さない。dev は平文 HTTP なので `audioContext.audioWorklet` が `undefined` で、`Cannot read properties of undefined (reading 'addModule')` で止まる。本番のビルドを 127.0.0.1 で開いたときに鳴ったのは、127.0.0.1 が安全なコンテキストだからである。AudioWorklet を使うのはトラッカーだけである。

## 2. 詳細の面がサムネイルの無い形式のサムネイルを取りに行く

`Components/Thumbnail.tsx` は、`file_uuid` を持つものなら形式を問わず `/api/fs/files/<uuid>/thumbnail` を取りに行き、失敗したら (`onError`) アイコンに切り替える。DICOM・EPS・torrent だけは、初めから取りに行かない。

- dev の実画面で、詳細の面にフォルダ (`5.5Test`) と MIDI (`candy_candy.mid`) を出すと、サーバーが 415 (Unsupported Media Type) を返した。ブラウザは失敗した要求を console に `Failed to load resource` と記録する。
- 画面にはアイコンが出るので、見た目は正しい。console に毎回エラーが残ることと、無駄な要求が 1 回出ることだけが問題である。
- 部品のコメントは、本 (サーバーにサムネイルの無い形式) を選んだときもこの筋を通ると書いている。サムネイルの有無を画面の側で知る手段 (一覧の項目の欄や、形式の表) は無い。

## 済んだこと

2026-10-14 に 2 つとも直した。計画は [dev-check-followups-2026-10-14.md](../../plan/done/dev-check-followups-2026-10-14.md)、記録は [prs/dev-check-followups-2026-10-14.md](../../prs/dev-check-followups-2026-10-14.md)。

- 1: ランタイムをオリジン付きの URL で読む。平文 HTTP (AudioWorklet が無い) では、英語の例外の代わりに HTTPS で接続するよう案内する。dev で鳴らすことはできない。
- 2: サーバーの判定を `fileExtensions.ts` に写し、サムネイルの部品は表に無い形式とフォルダを要求しない。写しはテストが Rust のソースと突き合わせる。
