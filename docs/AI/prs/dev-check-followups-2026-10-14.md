# dev の確認で見つけた 4 つを直した (2026-10-14)

方針: [dev-check-followups-2026-10-14.md](../plan/done/dev-check-followups-2026-10-14.md)。
調査: [dev-live-check-findings-2026-10-14.md](../research/done/dev-live-check-findings-2026-10-14.md)、[unnamed-icon-buttons-remaining-2026-10-14.md](../research/done/unnamed-icon-buttons-remaining-2026-10-14.md)。
扱わなかったもの: [keyboard-unreachable-controls-2026-10-14.md](../research/open/keyboard-unreachable-controls-2026-10-14.md)。

| 段 | 内容 | コミット |
| --- | --- | --- |
| 1 | トラッカーのランタイムをオリジン付きの URL で読み、平文 HTTP では理由を出す | 937a5154 |
| 2 | サーバーがサムネイルを作らない形式とフォルダには要求を出さない | 20267aa6 |
| 3 | 共有のフック `useModalLayer`、プレビューの器をモーダルのダイアログに | 45cdff4c |
| 4 | ほかのモーダルのダイアログ全部にフックと名前 | 9e625e22 |
| 5 | UtaFormatix の節の切り替えと出力形式のカードを button に | b78f6112 |
| 6 | ダイアログの番人 | (このコミット) |

## 1. トラッカー

- `?import` の 500 は直した。Vite の開発サーバーのクライアントは、`/` か `.` で始まる `import()` の URL に `?import` を付け、public のファイルを拒む。ランタイムの URL をオリジン付きにすると付かない。本番のビルドの動きは変わらない。
- ただし dev では鳴らない。libopenmpt は AudioWorklet で動き、ブラウザは AudioWorklet を HTTPS か localhost でしか出さない。平文 HTTP の dev では `audioWorklet` が無い。そのときは英語の例外 (`reading 'addModule'`) の代わりに、HTTPS で接続するよう案内する。

## 2. サムネイル

- サーバーの判定 (`media_types.rs` の `is_thumbnail_supported_extension`、7 つの表の和、194 の拡張子) を `fileExtensions.ts` の `SERVER_THUMBNAIL_EXTENSIONS` に写した。サムネイルの部品は、表に無い形式とフォルダを要求しない。DICOM・EPS・torrent の個別の除外は、この表に含まれる。
- 写しにしたのは、一覧の描画を要求で待たせないためと、`/media/capabilities` を呼べない共有ページでも同じに効くためである。
- `serverThumbnailExtensions.test.ts` が Rust のソースを読み、表の和と写しを比べる。関数が表のほかの判定を足しても落ちる。

## 3〜4. ダイアログ

- `hooks/useModalLayer.ts`: モーダルのダイアログの要素に付ける callback ref。要素が描かれている間、層を開く。
  - 後ろを `inert` にする。portal のダイアログでは、アプリ本体 (`#root`) と下の層だけで、自分の器の中 (背景の幕) には触らない。アプリの中に描くダイアログでは、祖先をたどって兄弟を `inert` にし、背景の幕は除く。ただし幕そのものがダイアログなら (人物のグループ)、下の層として `inert` にする。
  - body のほかの子 (ダイアログが portal で出すメニューなど) は巻き込まない。
  - 要素ごとに数を数えて外すので、重なった層が順不同で閉じても壊れない。もとから `inert` の要素には触らない。
  - 開くと器 (`tabindex="-1"`、全体の焦点の輪の外) へ焦点を移し、閉じると開く前の要素へ戻す。中身が入れ替わって焦点が body に落ちたら器へ戻す。
  - React 19 の callback ref の後片付けと、framer-motion の `motion.*` が `null` で呼ぶ形の両方で 1 回だけ閉じる。
- プレビューの器は `role="dialog"`・`aria-modal` とファイル名の `aria-label` を持つ。ファイルを送ると 2 枚のカードが一瞬重なるので、題名の `id` ではなく名前を直接付けた。共有ファイルのページでは器がページそのものなので付けない。
- 役割の無かった 9 つ (ACL・保存の確認・名前の衝突・メディア変換・高解像度化・UtaFormatix・写真の重複削除・人物の統合・地図の範囲選択) に、`role`・`aria-modal`・題名への `aria-labelledby` を付けた。
- 共有の `NestedModalShell` と `ConfirmDialog` は題名を結んだ。`ConfirmDialog` は確認なので `alertdialog` にし、本文を `aria-describedby` で結んだ。これを使う 11 のダイアログにも効く。
- そのほか、`MediaLightbox`・顔の操作・写真の情報のシート・アルバムの共有と追加・人物のグループと削除の確認・設定の写真のダイアログ・エディタのショートカットの一覧と言語の選択・アプリのショートカットの一覧にフックを付けた。動画の音量のポップオーバーは非モーダルなので付けない。

## 5. UtaFormatix

- 節の切り替えは `role="switch"` と `aria-checked` の button、出力形式のカードは `aria-pressed` の button にし、カードは題名と結んだ group にまとめた。
- カードのロゴの `alt` は空にした。すぐ下に同じ名前があり、2 回読まれていた。
- button の既定の枠線・字体・幅はクラスで打ち消し、見た目は変わらない。

## 6. 番人

- `src/__tests__/modalDialogs.test.ts`: `aria-modal` を持つ要素は、`dialog` か `alertdialog` の `role`、名前、`useModalLayer()` の `ref` を持つ。背景の幕 (`modal-backdrop`) を描くファイルには、そのようなダイアログがある。
  - 見本で検出器を確かめる。直す前の版 (20267aa6) にかけると 24 個の違反を拾った。
  - `aria-modal` も幕のクラスも持たない層 (直す前のプレビュー) は見えない。
- `hooks/__tests__/useModalLayer.test.tsx` (jsdom、11 件): portal とアプリの中のダイアログ、幕、重なり、順不同の閉じ方、もとからの `inert`、焦点の行き来、React と `motion.div` での付け外し。

## 確認

- dev の実画面 (実データ。GET 以外は読み取りの問い合わせ 2 つだけを通し、止めた要求は 0 件):
  - トラッカーを開くと、HTTPS で接続するよう案内が出る。
  - 詳細の面でフォルダと MIDI を選ぶと、要求を出さずにアイコンを出す (console のエラー 0 件)。画像と exe のサムネイルは今までどおり出る。
  - プレビュー: 名前付きのダイアログになり、`#root` は `inert`。Tab を 14 回押しても焦点は器の外へ出ない。矢印のファイル送りと Escape は今までどおり動き、送ったあとも焦点は器の中に残る。閉じると焦点は一覧へ戻る。
  - メディア変換・高解像度化・UtaFormatix・ACL・移動・削除の確認・ショートカットの一覧・設定の写真のダイアログと ACL を開いた。どれも名前付きで、後ろが `inert` になり、焦点が中に入り、閉じると元に戻る。アプリの中に描く ACL と設定の写真のダイアログは、`#root` ではなく周りの要素が `inert` になる。
  - UtaFormatix の節の切り替えは Space と Enter で切り替わり、出力形式は Enter と Space で選べる。
- 模擬の API の上 (本番のビルドを 127.0.0.1 で、または dev の開発サーバーに `/api` を全部手元で答えて): 保存の確認 (下のプレビューも `inert`)・名前の衝突・名前変更・移動・共有・公開・AI インデックス・顔の操作・削除の確認・エディタとアプリのショートカットの一覧・言語の選択・アルバムの追加と共有・人物の統合・地図の範囲選択・重複削除・人物のグループとその上の削除の確認 (下のグループも `inert`)・拡大表示・SMB。トラッカーは本番のビルドで今までどおり鳴る。
- tsc・eslint (エラー 0)・pnpm test (1,687 件) が通った。

## 確認の途中で起きたこと

最初のプレビューの確認で Tab を 8 回押したとき、焦点が `message.txt` のテキストエディタに入り、打った Tab の文字が共同編集の WebSocket で dev のセッション (メモリの中だけ) に届いた。確認の道具は HTTP の GET 以外を止めていたが、WebSocket は止めていなかった。ファイルは保存されていない (更新日時は 2026-09-24 のまま)。セッションは後で捨てられ、そのあと開いたときは「未保存の変更」は出なかった。以後の確認では WebSocket の接続も止めた。
