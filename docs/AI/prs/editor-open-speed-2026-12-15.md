# テキストエディターを早く開く (2026-12-15)

調べたこと: `editor-open-speed-2026-12-15.md` (research)。方針: `editor-open-speed-2026-12-15.md` (plan)。

## 変えたこと

- **S1 隠れているタブは同期の流れを手放す**
  - `lib/releaseWhileHidden.ts` (新しいファイル): ページが 10 秒 (`HIDDEN_RELEASE_MS`) 隠れたままなら手放し、見えたら戻す。
  - `useReconnectingEventSource` に `releaseWhenHidden` を足した。手放すときは「切れた」と同じに `onDisconnect`、戻って開いたら `onOpen` を呼ぶ。隠れているあいだは打ち直さない。
  - `useFsWatcher` (`fs/events`) と `usePhotoEventStream` (`photos/events`) でこれを有効にした。見えたときは、今までの切れた後の読み直し (フォルダーの読み直し・写真の `resync`) が走る。
  - `lib/userNews.ts` (`user/events`) は、ページで 1 本の接続を同じ決まりで手放す。戻って開いたら、聞いている全部に `onResync` を知らせる。
  - 次の流れは手放さない (終わりを逃すと困るか、管理の画面のもの)。
    - 自分のジョブの `/jobs/events` (終わるとダウンロードする)
    - 要約の進み
    - 監査ログ
    - ダッシュボード
    - チャットのサムネイル待ち
- **S2 エディターのコードを先に読む**
  - `Preview/textEditorModule.ts` (新しいファイル): `loadTextEditor` を `PreviewTextEditor` の `React.lazy` と分け合う。
    - `preloadTextEditor` は 1 ページに 1 回読む。失敗したら次にまた読む。
    - `preloadTextEditorWhenIdle` は手の空いたときに読む。
  - `FileExplorer` は最初の一覧が出たら、手の空いたときに読む。
  - `FullPreviewOverlay` は、テキストになりうる (`needs-head`・`text`) ファイルを開いたとき、頭を読むのと並べて読み始める。
- **S3 言語の推測は 1 ファイルに 1 回、頭だけで**
  - `utils/editorLanguages.ts` に `guessEditorLanguage` を足した。頭の 64 KiB を、行の終わりで切って読む。
  - `TextEditor` は、拡張子で決まらないファイルだけ、最初に来た本文で 1 回推測し、ファイルごとに覚える。
  - 打つたび・ほかの人の編集が来るたびに全文を JSON と YAML として解析することは無くなった。
  - 64 KiB より長い JSON を `.txt` で開くと、`plaintext` になる。

## 気づいたこと

`c45b18e7` (live-sync-tail) から、`UserJobsProvider` が全ページで `user/events` を聞くようになった。そのため、エクスプローラーのタブは常に 2 本の流れを持っていた。素の HTTP の dev では、全部のタブで合わせて 6 本までしかつながない。タブ 3 つで残りが 0 本になり、ファイルの読み込みとエディターのコードが待たされていた。

## 試験

- `lib/__tests__/releaseWhileHidden.test.tsx` (新規、6 件)
  - 短く隠れただけでは手放さない。10 秒で手放し、見えたら戻す。隠れて始まったページも数える。
  - フックは閉じて「切れた」と知らせる。隠れているあいだは打ち直さず、見えたら開き直す。打ち直しの途中で隠れた流れも閉じる。頼まなかった呼び手の流れは閉じない。
  - `watchUserNews` は 1 本を閉じる。隠れているあいだにほかの部分が聞き始めても開かない。見えて開いたら `onResync` を知らせる。最後の聞き手が去ったら何もしない。
- `Preview/__tests__/textEditorModule.test.ts` (新規、2 件): 手の空いたときに 1 回だけ読み、`React.lazy` と同じものを使う。取り消せば読まない。
- `utils/__tests__/editorLanguages.test.ts` (2 件を足した): JSON・XML・YAML・平文の推測と、頭だけを読むこと。
- `vitest run src`: 4049 件が通った。落ちたのは前からある見た目のチェック 3 件 (`breakpoints`、`cssModules` ×2) だけ。
- tsc・eslint はどちらも何も言わない。

## 測ったこと

ヘッドレス Chrome で dev のサイト (Caddy 経由、HTTP/1.1) を開き、エディターのコードを読んだ。ログインへの移動は止めた。

| 条件 | 頼みの数 | 時間 |
| --- | --- | --- |
| 空のキャッシュ | 139 件 | 約 0.4 秒 |
| 同じキャッシュでページを読み直す | 139 件 | 約 0.3 秒 |
| 1 往復の遅れ 30 ms、空のキャッシュ | 139 件 | 1.1 秒 |
| 1 往復の遅れ 30 ms、読み直し | 139 件 | 0.8 秒 |

- 変えた後も、エディターの読み込みは同じに通る (0.47 秒、0.32 秒)。
- S2 は、この時間を開く時から一覧が出た後へ移す。読む量は変わらない。
- **ログインした画面で、開いてから文字が出るまでの時間は測っていない** (OIDC のため)。U75 で利用者が見る。
- 接続が埋まったときの遅さは、ここからは再現できなかった。CDP で応答を止めても接続は持たれなかった。数はコードから数えた。

## dev に入れたこと

画面だけの変更なので、作り直しは要らない。dev の vite は作業ツリーをそのまま出している。

- 12-15 08:55 に、vite が `textEditorModule.ts` と `userNews.ts` の新しい中身を出すことを見た。
- ヘッドレス Chrome で `TextEditor.tsx` が読めることも見た。
