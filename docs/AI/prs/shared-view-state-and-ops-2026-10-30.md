# SharedView の状態の持ち主を 1 つにし、一覧の操作をエクスプローラと共有した (S7・AR-84、2026-10-30)

方針 [frontend-state-owners-2026-10-30.md](../plan/open/frontend-state-owners-2026-10-30.md) の S7 と、[architecture-review-leftovers-2026-10-30.md](../plan/open/architecture-review-leftovers-2026-10-30.md) の AR-84。調査は [frontend-large-files-2026-10-18.md](../research/open/frontend-large-files-2026-10-18.md) の 7 節。
対象は `apps/frontend-web/src/pages/SharedView.tsx`。S7 と AR-84 は別のコミットに分けた (S7 が先)。

## S7: 状態の持ち主

- **開いているフォルダは 1 つの state (`trail`)。** 根の下に開いた順の `{ name, uuid }` を持つ。パス・フォルダの uuid・戻る・パンくずは、ここから読む。
  - 前は `currentPath`・`currentDirectoryUuid`・パスから uuid への ref の 3 つで、値を変えない effect と、`setCurrentDirectory` が 3 つを書いていた。全部消えた。
  - フォルダを移す入口は `goToFolder` の 1 つ。選択を消すのと、新しいフォルダの名前の欄を閉じるのを、ここだけが行う (前は `openSharedFile` と effect の 2 か所)。
- **一覧は、どのフォルダの物かを持つ (`ShareListing`)。** 今のフォルダの物でなければ、行は空になる。
  - 読み込みには番号を振り、いちばん新しい読み込みの答えだけを取る (`latestReadRef`)。速く移ると、前のフォルダの答えが後から届いて一覧を上書きしていた。
  - フォルダを移ってから答えが届くまで、前のフォルダの行が新しいパスで出ていた。今は読み込み中の空の一覧になる。
- **パスワードの旗 (`needsPassword`) は書かない。** 共有の情報 (`has_password` かつ未検証) と、フォルダの読み込みが 401 だったこと (`contentsDenied`) から出す。
  - `contentsDenied` を書くのは、401 の答えと、パスワードのあとに読み直した情報 (`applyInfo`) の 2 つだけ。旗そのものの書き手は 3 つから 0 になった。
  - パスワードを入れ直しても、今のフォルダに留まる。前は `fetchInfo` が根に戻していた。
- **開いているページの番号 (`activePage`) を、`usePageStrip` の 1 つの持ち主にした。**
  - 横のスクロールの位置から書くのは、利用者が動かしたときだけ。タブを押すと、先にそのページを書いてから滑らかにスクロールする。その間に通り過ぎるページは書き戻さない (タブの強調が行き来していた)。帯に触れるかホイールを回すと、そのスクロールは終わる。
  - ページの数が減ったときは、effect で直さず、読むときに丸める。
  - 帯を作り直したとき (パスワードの画面から戻ったとき) は、帯をそのページの位置に合わせる。前は、タブは「ファイル」なのに帯は先頭のページだった。
- ダイアログは、エクスプローラの `useExplorerDialog` の共用体にした (名前の変更と削除)。開いているかと対象の 2 つの state 4 組が無くなった。名前の変更は、ダイアログが持つ行の番号から uuid を引く。
- 共有のトークンは、最初の描画で URL から読む (前は、マウントの effect で state に入れていて、最初の描画では空だった)。

## 確かめ方 (S7)

- `tsc -p tsconfig.app.json --noEmit`、`SharedView.tsx`・`usePageStrip.ts` の eslint (新しい `eslint-disable` は無い)。
- e2e の台本 (`e2e/checks/explorer.mjs`)。前の版 (着手時の HEAD) と直した版で流した。
  - `shared-view-rules`・`shared-upload`・`shared-keyboard`: どちらも通る。
  - 新しい `shared-password-keeps-folder`: 下のフォルダを開いたときに読み込みが 401 → パスワード → 同じフォルダとファイルのページに戻る。前の版は根に戻って落ち、直した版は通る。
  - 新しい `shared-stale-listing`: 遅い答えのフォルダを開いてすぐ戻る。前の版は遅い答えが根の一覧を上書きして落ち、直した版は通る。
- e2e の画面の比較 (前 = 着手時の HEAD、後 = 作業ツリーのビルド): `misc-share-*` の 9 場面 (読み込み・誤り・パスワード・共有のファイル・フォルダ・一覧・プレビュー・スマホの 2 場面) が TOTAL 0。
