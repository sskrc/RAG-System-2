# 動画のプレイヤーに取り付けの口を作り、MPEG-TS・HLS・プレイリストの音声を自前の操作にした (段 W11、2026-10-18)

方針: [architecture-review-2026-10-16.md](../plan/done/architecture-review-2026-10-16.md) の段 W11 (AR-95)。前の段: `architecture-review-router-2026-10-18.md`。

`VideoPlayer` が受け取るのは URL の文字列だけだった。Media Source Extensions で流す形式は、ブラウザの標準の操作で出ていた。

- MPEG-TS (`.m2ts`・`.mts`) と FLV は、mpegts.js を `<video controls>` に付ける別の部品 (`MpegtsPlayer`) だった。
- HLS のプレイリスト (`.m3u8`) は、hls.js を `<video controls>` に付ける別の部品だった。
- プレイリスト (`.m3u`・`.pls`・`.cue`) の音声は、下の帯の `<audio controls>` だった。
- そのため、これらでは player のスコープのショートカット、ジェスチャ (長押しの 2 倍速・ダブルタップの 10 秒送り)、文字起こしのパネル、テーマに合う操作の帯が使えず、プレイヤーに機能を足しても届かなかった。

## 変えたこと

- **取り付けの口** (`Video/mediaSources.ts` の `AttachMedia`): `(video, fail) => undo`。ライブラリに要素を渡して読み込みを始め、失敗を知らせ、後片付けを返す。
  - `attachMpegts(URL, 名前, 文言)`: mpegts.js。URL は絶対のまま (worker の中では相対の URL を解決できない)。
  - `attachHls(マニフェスト, 文言)`: マニフェストを兄弟のファイルの URL に書き換えてから hls.js (またはブラウザの HLS) に渡す。外の origin を読まない守り (`hlsManifest.ts`) はそのまま。
- **`VideoPlayer` の `attach`**: 渡されると、URL を付けない要素 1 つをライブラリに渡し、自分の操作・ジェスチャ・キー・文字起こしのパネルはそのまま使う。失敗はメッセージとダウンロードの案内で出す (前の `MpegtsPlayer` と同じ)。`posterUrl: null` でポスターを付けない (HLS のマニフェストにはサムネイルが無い)。
- `MpegtsPlayer` は `VideoPlayer` に `attachMpegts` を渡すだけになった。HLS の部品も `VideoPlayer` に `attachHls` を渡す。
- **プレイリストの音声**: 要素は隠し、下の帯を自前の操作にした (再生と一時停止・位置のスライダー・時間・ミュート)。キーは player のスコープ (`usePlayerShortcuts`): Space・k で再生と一時停止、j・l で 10 秒、数字で位置、m でミュート。曲を選んでいなければ最初の再生できる曲から。HLS の表示では、動画のプレイヤーが自分のキーを持つので答えない。

## 確かめたこと

- tsc・eslint・vitest (205 ファイル・1,857 件) が通った。
- 足した試験 (`VideoPlayer.attach.test.tsx`): 取り付けたソースでは、要素は 1 つで URL も標準の操作も無く、ライブラリはその要素を受け取り、描き直しでは取り付け直さず、外すと後片付けを呼ぶ。失敗はメッセージとダウンロードの案内になる。
- 画面の台本 (e2e) に `attached-sources` (プレビュー) を足した: FLV は自前のプレイヤーで開き `k` で再生と一時停止、HLS も自前のプレイヤーと操作の帯、プレイリストは下の帯の再生のボタンで音が鳴り Space で止まる。どれにも `<video controls>`・`<audio controls>` が無い。前の版では落ちる。プレビューの台本 6 件が通った。
- 画面の比較 (e2e): 動画 (5)・音声 (2) の場面は前の版と差 0。違うのは意図した 3 場面 (`vwa-mpegts`・`vwb-hls`・`vwb-m3u`: 自前のプレイヤーと帯) で、画像を目で確かめた。
