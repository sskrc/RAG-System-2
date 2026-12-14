# 写真の右クリックのメニュー (2026-12-15)

利用者の指示 (2026-12-15): 「写真機能で右クリックの機能を追加する」。

## 変えたこと

- **共通の右クリックのメニュー** `components/common/ContextMenu.tsx` を作った。エクスプローラーのメニュー
  (`FileContextMenu.tsx`) にあった置き方 (指の所に開き、画面の中に寄せる)・閉じ方 (外のクリック・スクロール・
  大きさの変更・窓を離れる・Escape)・矢印/Home/End の移り方をそのまま移し、行は `items` で渡す。`FileContextMenu` は
  これに名前の変更・削除・共有・詳細を渡すだけになった (見た目・振る舞いは同じ。CSS は `FileContextMenu.module.css` を
  `common/ContextMenu.module.css` へ移した)。写真のメニューも同じものを使う。
- **写真のメニュー** `components/Photos/PhotoTileMenu.tsx`: 写真の升を右クリックすると開く。出す行は、その場所で
  できることだけ。
  - 開く (プレビュー。開いた一覧のまま前後へ進める。検索で見つかった動画は見つかった時刻から)
  - 選択 / 選択を外す (Ctrl+クリックと同じ。選択の状態に入る)
  - アルバムに追加 (その写真が選んだものの 1 つなら選んだもの全部。アルバムの選び方は選択の道具の列と同じ `AlbumPickerModal`)
  - エクスプローラーで表示 (ファイルのあるフォルダーを開き、そのファイルを選ぶ。共有のギャラリーでは出さない)
  - ダウンロード
  - プレビューを作り直す (プレビューを作る設定のとき・共有のギャラリーでは出さない)
  - アルバムの中では、上に加えて「カバーに設定」「アルバムから外す」(危険の色。選んだものの 1 つなら選んだもの全部)。
- 出る所: 写真の升 (`PhotoAssetTile`) を使う一覧すべて (タイムライン・検索・人物の写真・似た写真)、場所の一覧の升 (`PlacesView` の `onAssetMenu`)、アルバムの中の升。
  升の右クリックはブラウザーのメニューを出さない。
- `AlbumsView` の外す・カバーは、選択だけでなく指定した写真でも動くように分けた (`removeAssets`・`setCover(assetId)`)。
- 足した言葉: `photos.menu.*` (ja・en)。

## 確かめたこと

- `tsc --noEmit`・eslint (触ったファイル) が通る。
- 試験 `Photos/__tests__/photoTileMenu.test.tsx`: 行の並び・行を押すと閉じてから動くこと・渡されない行は出ないこと
  (共有のギャラリー)・選んだ複数のときの言葉・アルバムの行 (外すは危険の色)・升の右クリックが view のメニューを呼び
  ブラウザーのメニューを止めること。
- dev のコンテナで `vitest run src/components/Photos src/components/FileExplorer src/components/RagSystemChat src/chat src/__tests__`: 385 ファイルのうち落ちるのは前からある style の番人 3 件と、負荷で時間を越えた `kicadPcbLayers` の 1 件 (単独で流し直すと通る) だけ。新しい試験 5 件は通る。
- 画面で右クリックして確かめるのは user-actions の U67。画面だけの変更なので dev の vite がそのまま出す。
