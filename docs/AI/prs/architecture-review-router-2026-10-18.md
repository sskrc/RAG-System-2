# URL と履歴の持ち主を自前の小さなルーターにした (段 W9、2026-10-18)

方針: [architecture-review-2026-10-16.md](../plan/done/architecture-review-2026-10-16.md) の段 W9 (AR-93)。前の段: `architecture-review-shortcuts-2026-10-18.md`。

URL と履歴には、持ち主がいなかった。

- **history を書く所が 13 ファイル、popstate の受け手が 8 個あった**。どれも `window.history` を直接書き、`history.state` に自分の目印 (エクスプローラのプレビューとフォルダ、写真のプレビューと人物、人物のフォルダ、場所、チャットのプレビュー) を手で足し引きしていた。
- **ページをまたぐ移動が偽の popstate だった**。ファイルのプレビューで顔を押すと、`/photos?person=` を pushState し、`new PopStateEvent('popstate')` を投げてシェルにタブを切り替えさせていた。移動する側が写真のページのクエリの名前を知っていた。
- **チャットの「エクスプローラーで開く」は、ファイルを開けなかった**。今の URL (`/chat`) に `?file=` を書いてから、シェルのタブの切り替えが `/explorer` を積むので、クエリが落ちてエクスプローラは一番上のフォルダを開いた。
- **タブの定義が 3 か所にあった**。シェルのキーの一覧と switch、サイドバーのメニューと表示の条件。条件も別々に書き (チャットはサイドバーが `!== false`、シェルが真偽で見る)、開けないページの扱いは、写真は URL を `/explorer` に直し、チャット・ダッシュボード・操作ログは URL をそのままにしてエクスプローラを出していた。

## 変えたこと

- **`src/router/history.ts`**: 履歴を書く唯一のモジュールと、唯一の popstate の受け手。
  - ページの場所は URL。別のページへは `navigate(リンク)` で行く (目印を持たない新しい entry。同じ URL なら何もしない)。リンクはそのページの持ち主が出す: エクスプローラの `explorerLink({ dir | file })`、写真の `photoSubjectPath`、タブの `tabPath`。
  - entry の上に開いているもの (プレビュー・フォルダ・人物など) は、持ち主ごとのキーの目印 `historyMark(キー, 読み取り)`。`pushEntry(URL, 目印の差分)`・`replaceEntry`・`setQuery`・`goBack` で動かす。
  - Back と Forward は `onHistoryPop` / `useHistoryPop` が、受け手の来た順に伝える。
  - `useLocationValue(選ぶ関数)` は URL から作った値が変わったときだけ描き直す (シェルのタブ)。積んだ・置き換えた・戻ったのどれでも追う。
- **`src/router/tabs.ts`**: タブの表 1 つ。id・サイドバーの位置とアイコンと名前・誰が開けるか (`available`)。
  - シェルは URL からタブを読み (`useActiveTab`)、ページの部品は `Record<TabId, …>` で引く (表に足したタブの部品が無いと型で通らない)。
  - 開けないページは、どれもエクスプローラを出し、URL を `/explorer` に置き換える (新しい entry を積まない)。セッションと設定を読み込んでから決める。
  - サイドバーは表の行のうち開けるものを出す。
- **移したもの**
  - エクスプローラ (`explorerUrl.ts`): プレビューと選択の目印、フォルダの目印 (`folderEntryPatch`)、深いリンクのフォルダごとの entry、`?dir=`・`?file=`・`?preview=` の書き換え。`useExplorerUrlSync`・`useFullPreview`・`useExplorerSelection`・`useFolderNavigation`・Alt+←/→ もルーターを通る。
  - 写真 (`photoUiHistory.ts`・`placesShared.ts`・`albumShared.ts`): プレビューと人物、人物のフォルダ、場所の目印、`?photo=`・`?album=` の書き換え。`usePhotoRoute`・`usePhotoLightbox`・`usePersonGroupHistory`・`PlacesView`・`AlbumsView` の受け手。
  - ファイルのプレビューの顔 → `navigate(photoSubjectPath(…))`。偽の PopStateEvent を消した。
  - チャットのプレビューは目印の id を持ち、自分の entry が上にあるときだけ Back で閉じる (別のページへ移ったときは、その下に残す)。「エクスプローラーで開く」は `navigate(explorerLink(…))`。
  - チャットと設定に渡していた `onNavigate` を消した (設定の「エクスプローラーに戻る」は `openTab`)。
- **ESLint**: `src/router/` の外で `window.history`・`history.pushState` などと `popstate` の受け手、`new PopStateEvent` を禁じた。

## 確かめたこと

- tsc・eslint・vitest (204 ファイル・1,855 件) が通った。
- 足した試験 (`router/__tests__/history.test.ts`): 積むときに変えない目印を持ち越す、popstate の state から読む・知らない形は無視、クエリだけの書き換えは entry を増やさず目印を残す、目印を消すのは持っているときだけ、別のページへは目印なしで行き同じ URL には積まない、Back を受け手の来た順に伝える。タブ: パスから読む・それ以外はエクスプローラ、開ける人だけ、開いているタブのクリックはクエリを残す。
- 画面の台本 (e2e) に足したもの:
  - `tabs-and-back` (エクスプローラ): サイドバーで設定 → `/settings`、Back でエクスプローラ。管理者でない人の `/dashboard` と、写真が無効なときの `/photos?person=5` は、`/explorer` でエクスプローラになる。前の版では `/dashboard` の URL が残った。
  - `open-in-explorer` (チャット): 提示されたファイルの「エクスプローラーで開く」で `/explorer?file=…` になり、そのファイルが選ばれ、Back でチャットに戻る。前の版ではクエリが落ちて失敗した。
- 画面の台本 (e2e) 4 系統の 42 件が通った (前からあるフォルダと Back・深いリンク・プレビューの送り・タッチの選択・写真の人物と検索の Back を含む)。
- 画面の比較 (e2e): ビューア以外の 105 場面のうち、撮れた場面は前の版と差 0 だった (設定の SMB のスクロールバーは表示の時間差で、撮るたびに向きが変わる)。`ph-person`・`ph-place-detail`・`ph-empty`・`ex-ai-index`・`ex-preview-info`・`ex-preview-face-menu` は前の版でも同じく落ちる (模擬のずれ。この変更の前から)。
