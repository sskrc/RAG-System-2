# MIDI プレイヤーのピアノロールをピンチで拡大縮小する (2026-09-25)

調査・方針ファイルは無い (小さい機能追加なので直接実装)。

## 変えたもの

- `apps/frontend-web/src/components/FileExplorer/Viewers/Audio/midiZoom.ts` (新規)
  ズームの上下限 (`clampTickWidth` / `clampKeyHeight`) と 2 本指ピンチの純関数
  `beginPinch` / `pinchView`。DOM に触らないので vitest (node) で押さえられる。
- `__tests__/midiZoom.test.ts` (新規) 9 件。
- `MidiDAWPlayer.tsx`
  - ズームの effect を書き直した。Ctrl+ホイールもピンチも `applyView` 1 か所で
    refs (`tickWidthRef` / `keyHeightRef`) → ghost 箱の寸法 → scroll の順に書く。
    先に ghost を広げるので、新しい scroll 値が古い内容サイズで切り詰められない。
  - 旧ホイール処理の `setTimeout(…, 0)` によるスクロール補正は消した。鍵盤列は
    `keyHeight` の再レンダー後でないと伸びないので、`useLayoutEffect([keyHeight])` で
    鍵盤列の `scrollTop` をグリッドに合わせ直す。
  - グリッドに `touch-action: pan-x pan-y`、鍵盤列に `pan-y`。1 本指は従来どおり
    ネイティブスクロール (慣性つき)、ブラウザのページ拡大だけ止める。
  - タッチ中は自動スクロールを止め、指が全部離れて 500 ms 後に戻す (マウス押下と同じ扱い)。
    これまでは再生中に指でスクロールすると再生ヘッド追従と取り合っていた。

## 挙動

| 操作 | 結果 |
| --- | --- |
| グリッドで指を横に並べてピンチ | 時間軸だけ拡大縮小 |
| グリッドで指を縦に並べてピンチ | 音高 (鍵の高さ) だけ拡大縮小 |
| グリッドで斜め (30°〜60°) にピンチ | 両軸 |
| 鍵盤列でピンチ | 音高だけ (角度を問わない) |
| 2 本指を揃えて動かす | ズームせずパン |
| 1 本指ドラッグ / タップ | 従来どおりスクロール / シーク |

軸は**ピンチ開始時の指の角度で固定**する。途中で決め直すと、手が動くたびに副軸がふらつく。
開始時の軸方向の指間が 24 px 未満の軸は割り算が不安定なのでズームしない。
指の中点の下にあった (tick, 鍵行) を常に中点の下に保つので、ズームと 2 本指パンが同じ式になる。
上下限はホイールと共通 (tick 幅 0.01〜5、鍵の高さ 6〜60 px)。

## 検証

- ホスト: eslint (既存の any 警告のみ)、`tsc -p tsconfig.app.json --noEmit` 0 件
- コンテナ: `vitest run …/Viewers/Audio` 26 件通過
- 実ブラウザ: headless Chrome をモバイル幅 (412×860, touch 有効) にして dev の
  `setono_hanayome.mid` を開き、`Input.dispatchTouchEvent` で 2 点を動かした。
  - 横に 80→160 px: ghost 幅 23994→47388 px (tick 幅 0.15→0.3)、scrollLeft 0→178 (中点 178 を保持した計算値どおり)
  - 縦に 80→160 px: 鍵 14→28 px、scrollTop 736→1800 (計算値どおり)、鍵盤列の scrollTop も 1800
  - 鍵盤列で 160→80 px: 鍵 28→14 px、scrollTop 736 に戻る
  - いずれも `visualViewport.scale` は 1 のまま (ページは拡大されない)
  - 1 本指タップでシーク (0:00→0:01)、1 本指ドラッグでネイティブスクロール (≈150/180 px)
- 実機 (iOS Safari / Android Chrome) では未確認。1 本指スクロールが始まった後に 2 本目を置くと
  ブラウザがイベントを cancelable=false にするため、そのジェスチャではネイティブのパンと
  こちらの scroll 書き込みが同時に走る (どちらも中点に追従するので向きは一致する)。
