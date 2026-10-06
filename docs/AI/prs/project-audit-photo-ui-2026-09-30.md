# 監査 段 16: 写真 UI (2026-09-30)

方針: [project-audit-fixes-remaining-2026-09-28.md](../plan/done/project-audit-fixes-remaining-2026-09-28.md) の段 16。
調査: [project-audit-2026-09-25.md](../research/done/project-audit-2026-09-25.md) (直した項目は本文から消した)。1 件ずつコミットし、ここに追記する。

## 共通部品

| 何を作ったか | どこ |
| --- | --- |
| `usePagedPhotoQuery` (中身は React を持たないクラス `PagedPhotoList`): キーごとに 1 つの一覧を持つ。別のキーを開く・読み直すと世代を進めて、飛んでいる要求を AbortController で止め、古い世代の応答は捨てる。続きは返った件数ではなく `next_offset` から取り、`next_offset` が進まなければ終わりにする。0 件のページは 1 回の呼び出しで `maxEmptyPages` (既定 5) 枚まで続けて取る。`requestCount` は応答のたびに進む。`reload({ keepLoaded: true })` は、読み込み済みの件数に届くまで先頭から取り、1 回で置き換える。`shiftNextOffset` は、サーバーで先頭側の行が消えた分だけ次のページを前にずらす。`enabled` が false の間は読まず、読み直しの要求は「次に開いたら読み直す」印にする | `components/Photos/utils/usePagedPhotoQuery.ts` |
| `photoAssetsPage(data, offset)`: `assets` / `next_offset` / `has_more` の応答を読む (`next_offset` が無ければ offset + 件数) | 同上 |
| `InfiniteScrollSentinel` の `itemCount` を `observeKey` にした。一覧の要求の回数を渡す (件数だと、何も足さなかったページの後に observer を作り直さず、見えたままのセンチネルが二度と続きを取らない) | `components/Photos/InfiniteScrollSentinel.tsx` |

## PA-238 (medium)・PA-277 (low): 人物・顔クラスタの詳細が写真を 300 枚までしか出さず、前に開いた人物の遅い応答が今の人物の写真を上書きする

- PA-238: `loadPersonAssets` / `loadClusterAssets` は `POST {apiBase}/assets` を limit: 300 で 1 回送るだけで、`has_more` / `next_offset` を読まず、人物の詳細には無限スクロールも「もっと読む」も無かった。301 枚目から先は出なかった。
- PA-277: 2 つの読み込みには世代が無く、人物 A を開いてすぐに人物 B を開くと、後から着いた A の応答が B の写真一覧を上書きした。

| 何を変えたか | どこ |
| --- | --- |
| 人物・クラスタの写真は `usePagedPhotoQuery` で取る。キーは `person:<id>` / `cluster:<id>`、キーが変わったらすぐに一覧を空にする (次の人物の見出しの下に前の人物の写真を出さない)。`loadPersonAssets` / `loadClusterAssets` と、それを呼んでいた effect は消した。名前を付けた・合流したあとの再読み込みは、開く人物が変わる (キーが変わる) ことで起きる | `components/Photos/PhotoExplorer.tsx` |
| 人物の詳細に `InfiniteScrollSentinel` を置き、`has_more` の間は「この人物の写真はありません」を出さない。見出しの件数は、続きがある間は人物の `asset_count` を出す (読み込んだ枚数ではない) | 同上 |
| SSE の再取得 (`needsFocusedAssetsReload`) は、そのフックの `reload` を呼ぶ | 同上 |

### 確認

- vitest `components/Photos/__tests__/usePagedPhotoQuery.test.ts` 12 件 (新規): 後から開いたキーの応答だけが残り、前のキーの要求は abort される / 読み直しの前に出た「もっと」の応答は捨てる / 0 件のページを上限まで続けて取り、上限の後は `has_more` のまま返して次の呼び出しで続く / `next_offset` が進まなければ止まる / keep-loaded の読み直しは読み込み済みの件数まで 1 回で置き換え、`loading` を立てず、その後の続きは正しい offset から / ページが重なっても同じ行を 2 回足さない / 削除の分だけ次の offset を前にずらし、ずれる前に出た要求は捨てる / 開いているキーは読み直さないが、失敗・invalidate の後は読み直す / キーが変わったとき、`clear` のときだけすぐ空にする / 取り消しは onError に出さない。`components/Photos` の vitest 57 件が通る。
- eslint (0 errors、既存の `any` の warning 1 件のみ)・tsc (変えたファイルにエラー無し)。
- 実画面 (dev の Vite を headless Chrome で開き、`/api/*` は CDP で全部模擬): `/photos?person=2` を開き、人物 2 の応答 (2.5 秒遅らせた) が返る前に人物 1 へ移ると、人物 2 の要求は取り消され、遅れて着いても人物 1 の一覧は変わらない。人物 1 は 450 枚 (offset 200 のページは 0 件で `has_more: true`) で、下までスクロールすると offset 0 → 200 → 10200 → 10400 と取り、450 枚 (重複なし) が並ぶ。見出しは「450 件の写真」、途中で「写真はありません」は出ない。

## PA-240 (medium): 0 件のページ (has_more は true) でタイムライン・検索結果の読み込みが止まり、「写真がありません」が出る

`POST /search` (空クエリ) は ACL を SQL の後に判定し、1 回に 10,000 行まで舐めて足りなければ 0 件のまま `has_more: true` と `next_offset` を返す。タイムラインは `groupedAssets.length === 0` なら EmptyState を出し、`InfiniteScrollSentinel` は空でない分岐の中にしか置かれていなかった。センチネルは件数が変わったときしか observer を張り直さないので、途中のページが 0 件でも止まった (検索タブも同じ)。

| 何を変えたか | どこ |
| --- | --- |
| タイムラインと検索の一覧を `usePagedPhotoQuery` にした (キーはペイロード、人物を開いている間とアルバム・場所のタブでは `enabled: false`)。`loadAssets` / `loadMoreAssets` と、それぞれの ref・state・effect は消した。検索の `resolved_people` と `search_meta.degraded` は、最初のページの meta から出す | `components/Photos/PhotoExplorer.tsx` |
| 0 件のページはフックが上限付きで続けて取る。`has_more` の間は「まだ写真がインデックスされていません」を出さず、何も無くてもセンチネルを置く。センチネルは `requestCount` で observer を作り直す | 同上 |
| SSE の再取得は、一覧が隠れている間 (人物を開いている・別のタブ) は「次に出たら読み直す」印にする。前は人物を開いている間の再取得を捨てていたので、戻ると古い一覧が出た | 同上 |
| フックは、読むものがあるなら最初の描画から `loading` で始める (effect が走る前の 1 フレームに「写真がありません」が出ていた) | `components/Photos/utils/usePagedPhotoQuery.ts` |

### 確認

- vitest `components/Photos` 57 件 (0 件のページを上限まで取り、次の呼び出しで続く検査は共通部品のテスト)。eslint (0 errors)・tsc (変えたファイルにエラー無し)。
- 実画面 (CDP で `/api/*` を模擬): タイムラインの最初の 8 ページ (各 10,000 行) が 0 件・`has_more: true` で、9 ページ目に 30 枚。offset 0 → 10000 → … → 80000 と続けて取り、30 枚が並ぶ。その間 (50 ms ごとに見た) も終わった後も「まだ写真がインデックスされていません」は出ない (上限の 6 ページの後は、見えているセンチネルが続きを取った)。検索「cat」は 200 枚 → 0 件のページ → 50 枚で、下までスクロールすると offset 0 → 200 → 5000 と取り 250 枚になる。
- 検索の確認は 10 回ほど回し、3 回は 3 本目の要求が模擬の側で `net::ERR_ABORTED` になり、画面は「検索に失敗しました」を出して止まった (ページの XHR は abort されておらず、DevTools の Fetch の横取りで落ちている。残りの回と、同じ形のタイムライン・人物の確認は毎回通る)。

## PA-281 (low): アルバムの詳細のページングが、外した写真の分だけずれ、古い応答や同じページを混ぜる

`loadAlbum(id, append)` は、次の offset を描画の時点の `detail` から読んでいた。写真を外しても offset は戻らず、次のページは外した枚数ぶん写真を飛ばした。「さらに読み込む」を応答の前にもう一度押すと同じページを 2 回足し、世代も無いので、閉じたアルバムの遅いページが次に開いたアルバムに入った。

| 何を変えたか | どこ |
| --- | --- |
| アルバムの写真を `usePagedPhotoQuery` にした (キーは `album:<id>`、キーが変わったらすぐ空にする)。アルバム自体 (題・説明・枚数・表紙) は最初のページの meta で持ち、保存・表紙・外したあとは `setMeta` で差し替える。`detail` の state と `loadAlbum`、exhaustive-deps を黙らせていた effect は消した | `components/Photos/AlbumsView.tsx` |
| 写真を外したら、その枚数 (`changed_count`) だけ `shiftNextOffset` で次のページを前にずらす。「さらに読み込む」はフックの `loadMore` で、読み込み中は押せない (押しても 2 本目は出ない) | 同上 |
| 編集の下書きは、アルバムを読んだときではなく「編集」を押したときに今の題・説明から作る | 同上 |

### 確認

- vitest `components/Photos` 57 件 (offset のずらしと、ずらす前に出た要求を捨てる検査は共通部品のテスト)。eslint・tsc (変えたファイルにエラー無し)。
- 実画面 (CDP で `/api/*` を模擬、DELETE も手元で答える): アルバム 7 の 1 ページ目を 2.5 秒遅らせ、その間にアルバム 8 へ移ると、7 の要求は取り消され、遅れて着いても 8 の画面は 8 の 3 枚だけ。アルバム 7 (300 枚) で読み込んだ 2 枚を外し、「さらに読み込む」を続けて 2 回押すと、要求は `offset=198` の 1 本だけで、298 枚がサーバーの並びと同じ順に重複なく並ぶ。

## PA-278 (low): 写真の SSE の購読が検索条件ごとに張り直され、1 打鍵ごとに接続を切って保留中のイベントを捨てる

`handlePhotoEvents` は `useCallback` で、検索条件 (`assetFilterSnapshot` など) や読み込み関数に依存していた。EventSource の effect はそれを依存に持っていたので、検索欄に 1 文字打つたびに接続を閉じて開き直し、クリーンアップで 300 ms のまとめ待ちのイベントとタイマーを捨てた。

| 何を変えたか | どこ |
| --- | --- |
| `handlePhotoEvents` を `useEffectEvent` にし (呼ぶのは EventSource の effect の中のタイマーだけ)、EventSource の effect の依存を `apiBasePath` と `photoEventQuery` だけにした | `components/Photos/PhotoExplorer.tsx` |

### 確認

- eslint (0 errors)・tsc (変えたファイルにエラー無し)・vitest `components/Photos` 57 件。
- 実画面 (CDP で `/api/*` を模擬し、EventSource は偽物に差し替えて開いた数・閉じた数を数える): 検索タブで `asset_deleted` を 1 件流し、その 300 ms のまとめ待ちの間に「c」「a」「t」を打つ。EventSource は開き直されず (打つ前も後も開いた 2・閉じた 1。タイムライン → 検索のタブの切り替えで 1 回開き直すのは購読の範囲が変わるため)、まとめ待ちのイベントは捨てられずに処理された (打鍵の 3 本の検索の後に、イベントによる「cat」の読み直しが 1 本出る)。

## PA-239 (medium): SSE の再取得がタイムライン・検索結果を 1 ページ目だけに置き換え、スクロールで読んだ続きと位置を捨てる

`asset_deleted`・`assets_moved`・`derivatives_invalidated`・`scan_completed` (と、人物で絞っているときの `asset_changed`) を受けると `loadAssets(true)` が 1 ページ目 (200 件) だけを取り、配列を丸ごと置き換えて offset も 1 ページ目に戻した。下まで読んでいた一覧は 200 件に縮み、スクロールの位置が飛んだ。

| 何を変えたか | どこ |
| --- | --- |
| SSE の再取得と重複削除の後の再取得は `reload({ keepLoaded: true, silent: true })`: 読み込み済みの件数に届くまで先頭から取り、1 回で置き換える。`loading` を立てないので、一覧は答えが来るまでそのまま出ている。行は id で描き分けているので DOM はそのまま残り、スクロールの位置も残る。人物・クラスタの詳細の再取得も同じ | `components/Photos/PhotoExplorer.tsx` |

### 確認

- eslint (0 errors)・tsc (変えたファイルにエラー無し)・vitest `components/Photos` 57 件 (keep-loaded の読み直しが 1 回で置き換わり `loading` を立てない検査は共通部品のテスト)。
- 実画面 (CDP で `/api/*` を模擬、SSE は偽物から流す): タイムラインを 600 枚まで読み、6 割の位置 (scrollTop 5821、見えている先頭は 1360 番) までスクロールして `assets_moved` を流すと、offset 0・200・400 の 3 本を取り直し、600 枚のまま scrollTop も見えている先頭も同じ。ずっと下の 1 枚をサーバーで消して `asset_deleted` を流すと、599 枚になってその 1 枚が消え、位置は変わらない。

## PA-241 (medium): 検索欄は 1 打鍵ごと (IME の変換中の途中の文字も) に融合検索を投げ、取り消しもしない

検索欄の onChange が毎回 `filterValues.query` を変え、そのたびに `POST {apiBase}/search` を送った。デバウンスも AbortController も無く、古い応答は捨てるだけだったので、CLIP のエンコードと埋め込みサーバーへの問い合わせは全部走った。

| 何を変えたか | どこ |
| --- | --- |
| 段 16 の共通部品の 2 つ目: `useImeAwareDebouncedInput(value, onCommit)`。入力欄には打った文字をすぐ出し、持ち主には最後の変更から 350 ms 後に渡す。変換中 (compositionstart〜compositionend、`isComposing` の input) は渡さず、変換の確定で予約する。Enter (変換の確定の Enter は `isImeComposing` で除く) ではすぐ渡す。持ち主の値が外から変わったら (条件のクリアなど) それを出し、待っていた編集は捨てる。`commitNow` は候補を選んだときなどに、待ちを捨ててすぐ渡す | `hooks/useImeAwareDebouncedInput.ts` |
| 検索欄とカメラ欄をこのフックにした (カメラ欄も 1 打鍵ごとに同じ検索を送っていた)。カメラの候補は入力中の文字で絞る。カメラ欄の Escape / Enter は、変換中なら候補に使わない。「条件をクリア」は 2 つの欄を `commitNow('')` で空にする (待っていた編集がクリアの後に届かないように) | `components/Photos/PhotoFilterBar.tsx` |
| 前の要求の取り消しは `usePagedPhotoQuery` がする (キーが変わると飛んでいる要求を abort する。PA-240 のコミットで一覧をフックにした) | `components/Photos/utils/usePagedPhotoQuery.ts` |

### 確認

- eslint・tsc (変えたファイルにエラー無し)。
- 実画面 (CDP で `/api/*` を模擬): 検索欄に「c」「a」「t」を 80 ms 間隔で打つと、打った直後は要求 0 本、止まってから「cat」の 1 本。「cat」の応答を 1.5 秒遅らせ、その間に「s」を足すと「cat」の要求は abort され (模擬の側の応答が届かない)、「cats」だけが答える。`Input.imeSetComposition` で「ね」→「ねこ」と変換中にして 0.9 秒待っても要求は出ず (欄には「ねこ」が出ている)、「猫」で確定すると「猫」の 1 本。「x」を打って 50 ms 後に「条件をクリア」を押すと、要求はクリアの空の 1 本だけで、「x」の検索は出ず、欄は空になる。
- vitest は無い (React の描画が要る。フックの形は CDP で見た)。

## PA-279 (low): 人物の詳細から「戻る」と、開く前のタブ (検索結果・アルバム・タイムライン) ではなく人物タブの一覧に落ちる

人物を開くと `setTab('people')` にするが、履歴のエントリは開く前のタブを覚えていなかった。popstate は URL から人物を外すだけで、タブは people のまま残った。

| 何を変えたか | どこ |
| --- | --- |
| 人物のエントリ (`PhotoUiHistoryEntry`) に `returnTab` を足し、`writePhotoUiHistoryEntry` の引数で渡す | `components/Photos/photoUiHistory.ts` |
| 人物を開く 2 か所 (一覧・候補からの pushState と、プレビューの顔からの replaceState) で、そのときのタブを `returnTab` に入れる。popstate で人物のエントリから人物でないエントリへ移ったら、離れたエントリの `returnTab` のタブに戻す (共有ギャラリーの分岐も同じ)。検索の条件は PhotoExplorer が持ち続けているので、検索タブに戻ると同じ結果が出る | `components/Photos/PhotoExplorer.tsx` |

### 確認

- eslint (0 errors)・tsc (変えたファイルにエラー無し)。
- 実画面 (CDP で `/api/*` を模擬): 検索タブで「alice」を検索し、人物の候補 Alice を開くと `?person=1` の人物の詳細になり、`history.back()` で検索タブに戻り、欄は「alice」、結果の 3 枚が出る。人物タブから Alice を開いて戻ると、人物タブのまま。

## PA-280 (low): 場所のギャラリーでプレビューを閉じるたびに、写真一覧が 1 ページ目から取り直される

プレビューを閉じると `history.back()` になり、PlacesView の popstate が history.state から読んだ選択を `setSelection` に渡す。中身は同じでも別のオブジェクトなので、`selection` を依存に持つ取得の effect が走り直し、1 ページ目で一覧を置き換えた。「さらに読み込む」で足した分とスクロールの位置が消えた。

| 何を変えたか | どこ |
| --- | --- |
| 取得の effect を、選択のオブジェクトではなく、サーバーに渡す絞り込み (場所のラベル / 地図の範囲) の JSON で張る。同じ場所なら取り直さない。`selectionRequestFilter` は依存の無い関数なのでモジュールに出した | `components/Photos/PlacesView.tsx` |

### 確認

- eslint・tsc (変えたファイルにエラー無し)。
- 実画面 (CDP で `/api/*` を模擬): 場所タブで Tokyo (300 枚) を開き、「さらに読み込む」で 300 枚にして scrollTop 4000 までスクロールし、1 枚を開いて (`?photo=3250`) `history.back()` で閉じる。`POST /assets` は 1 本も出ず、300 枚のまま、scrollTop も 4000 のまま。

## PA-283 (low): 人物グループのフォルダから人物を開いて戻ると、フォルダが閉じた状態で描き直され、次の「戻る」が空振りする

人物を開くと PeopleWorkspace は外れ、戻ると描き直される。フォルダを開いているかの state は `useState(null)` から始まるので、履歴のエントリ (`__ragPersonGroup`) はフォルダを開いたままなのに、画面は閉じていた。次の「戻る」はそのエントリから離れるだけで、見た目は何も変わらなかった。

| 何を変えたか | どこ |
| --- | --- |
| フォルダを開いているかは、履歴のエントリから始める (`useState(() => getPersonGroupHistoryId())`)。グループを 1 度読むまでは、知らないグループ id を「消えたグループ」として閉じない (`groupsLoaded`) | `components/Photos/PeopleWorkspace.tsx` |
| 履歴の目印の読み書きを `photoUiHistory.ts` に移し、`clearPersonGroupHistory` を足した。フォルダから開いた人物のエントリは目印を写すので、そこからタブを押したときは目印を消す (人物タブがフォルダを開いた状態で出ないように)。タブを押したら PeopleWorkspace を作り直す (アルバム・場所と同じ `navigationResetToken` の key) | `components/Photos/photoUiHistory.ts`、`components/Photos/PhotoExplorer.tsx` |

### 確認

- eslint (0 errors)・tsc (変えたファイルにエラー無し)。
- 実画面 (CDP で `/api/*` を模擬): 人物タブでフォルダ「Family」を開き、中の Alice を開いて `history.back()` すると、フォルダが開いた状態で出る。もう一度戻るとフォルダが閉じて人物の一覧になる。フォルダから開いた Alice の画面で人物タブを押すと、フォルダは開かずに一覧が出る。

## PA-255 (low): 共有ギャラリーの写真モードが、公開ルートの無い API (person-groups / preview/regenerate) を呼んで 404 を出す

共有リンクの写真モードでも人物タブは `GET {apiBase}/person-groups` を読み、失敗すると「Request failed with status code 404」を出した。プレビューの生成に失敗した写真には再生成のボタンが出て、押すと公開ルートの無い `POST …/preview/regenerate` を送った。

| 何を変えたか | どこ |
| --- | --- |
| PeopleWorkspace に `groupsAvailable` を足した。false ならグループを読まず、グループのタイルもフォルダも出ない (履歴にフォルダの目印があってもすぐ閉じる) | `components/Photos/PeopleWorkspace.tsx` |
| 共有ギャラリーでは `groupsAvailable={false}` を渡す。生成に失敗した写真に再生成のボタンを出さず、`regeneratePreview` も何もしない (サムネイルの代わりの絵は出る) | `components/Photos/PhotoExplorer.tsx` |

### 確認

- eslint (0 errors)・tsc (変えたファイルにエラー無し)。
- 実画面 (CDP で `/api/*` を模擬): `/share/<token>` の写真ページで、生成に失敗した写真 (`derivative_status: 'error'`) にボタンは 0 個。人物タブで Alice・Bob が出て、`person-groups` と `regenerate` への要求は 0 本、エラーの表示も無い。自分の `/photos` では、同じ写真に再生成のボタンが 1 個出て、人物タブは `person-groups` を 1 回読む (変わらない)。
