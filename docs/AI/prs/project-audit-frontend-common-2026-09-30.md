# 監査 段 15: フロントの共通の約束 (2026-09-30)

方針: [project-audit-fixes-remaining-2026-09-28.md](../plan/open/project-audit-fixes-remaining-2026-09-28.md) の段 15。
調査: [project-audit-2026-09-25.md](../research/open/project-audit-2026-09-25.md) (直した項目は本文から消した)。1 件ずつコミットし、ここに追記する。

## 共通部品

| 何を作ったか | どこ |
| --- | --- |
| `isImeComposing(e)`: IME の変換中のキーか (`isComposing`、または Safari が変換を確定する Enter に付ける keyCode 229)。DOM の KeyboardEvent と React の合成イベント (`nativeEvent` を見る) のどちらも受ける。Enter や Escape で動く処理は先にこれを聞く | `utils/ime.ts` |

## PA-293 (low): IME の変換を取り消す Esc で、プレビューやモーダルが閉じる

ショートカットのディスパッチャ (window の keydown 2 本) は、IME の変換中のキーを除いていなかった。macOS の Chrome・Safari と Firefox は、変換を取り消す Escape を `key: 'Escape'` + `isComposing: true` で送るので、プレビューの AI チャット欄や名前の入力欄で変換を取り消すと、`preview.close` や `modal.close` が先に動いて閉じた。

| 何を変えたか | どこ |
| --- | --- |
| dispatch の先頭で `isImeComposing(event)` なら何もしない (capture・bubble の両方) | `shortcuts/ShortcutProvider.tsx` |

### 確認

- vitest `utils/__tests__/ime.test.ts` 4 件 (isComposing・keyCode 229・React の合成イベントは nativeEvent を読む・ふつうのキーは false)。eslint・tsc (React の KeyboardEvent と DOM の KeyboardEvent の両方を渡せることを型で確かめた) は通る。
- 実画面 (dev の Vite を headless Chrome で開き、/api/* は CDP で全部手元で返す): window に `isComposing: true` の `?` と keyCode 229 の `?` を送ってもショートカット一覧は開かず、ふつうの `?` で開く。開いた一覧は `isComposing: true` の Escape では閉じず、ふつうの Escape で閉じる。

## 共通部品 (API クライアントの束)

| 何を作ったか | どこ |
| --- | --- |
| `errorMessage(e, fallback)`: 失敗を画面に出す文。応答にバックエンドの文があればそれ、無ければ呼び手の訳した `fallback`。axios の英語 ("Request failed with status code 500") や "[object Object]" は出さない。自分のコードが投げた `Error` はその message。`errorStatus` と `isAbortLike` は PA-242 で作ってあった | `lib/api/errors.ts` |
| `ApiError.detail`: 応答の本文から取れたバックエンドの文 (無ければ undefined)。`message` は今までどおり転送層の文に落ちる | `lib/api/errors.ts`、`lib/api/client.ts` |
| `responseType: 'blob'` の要求の失敗は、インターセプタが Blob の本文を読んでから ApiError にする (呼び手が Blob を開けなくてよい) | `lib/api/client.ts` |
| ESLint: catch の中の `.response`、または `e` / `err` / `error` などの名前の `.response` を禁止する (no-restricted-syntax)。`/api/` の直書きの禁止と同じ設定のブロックに置く (同じファイルに 2 つ目の no-restricted-syntax を書くと、前のルールを置き換えてしまう)。HAR と pcap の `response` には当たらない | `eslint.config.js` |

`.response` を読んでいた所をすべて置き換えた: ステータスで分ける 3 か所 (configService.ts・SharedView.tsx の 2 か所。FileUploadProvider.tsx は PA-242 で済み) と、`e.response?.data` をメッセージにしていた 12 か所 (SharedView.tsx 4・DatabasePreview.tsx 2・SetupWizard.tsx・PublishSection.tsx・ImageUpscaleModal.tsx・UnifiedConfigForm.tsx・FileDetailsSidebar.tsx・写真の `readError`)。写真の `readError` は `errorMessage` を呼ぶだけにした (呼び手 7 つはそのまま)。`any` が無くなった 3 ファイルは eslint.any-baseline.json から外した。

## PA-286 (low): セットアップ済みのインスタンスで、ウィザードが「API 停止」に張り付く

checkSetupStatus は ApiError に無い `e.response` を見ていたので、「セットアップ済み」を表す 404 でも `!e.response` が真になり、`apiDown: true` を返した。ウィザードはリロードせずに BackendOffline を出し続けた (無認証モードか、セッションを持ったタブのとき)。

| 何を変えたか | どこ |
| --- | --- |
| `errorStatus` で分ける。404 はセットアップ済み、応答なし (network・timeout) と 5xx (止まったバックエンドの前のプロキシ) は API 停止、それ以外はウィザードを出す。PrivateAppShell の `isApiDownError` と同じ分け方 | `services/configService.ts` |

## PA-288 (low): 共有リンクの 401 の分岐が死んでいて、誤パスワードも解錠の期限切れもエラー扱いになる

SharedView は ApiError に無い `e.response?.status` で 401 を見ていたので、誤ったパスワードは「認証に失敗しました」、解錠の Cookie が切れた後の一覧の取得はパスワード画面に戻らずエラー画面になった。エラー画面の文も `e.response?.data` で、いつも既定の文だった。

| 何を変えたか | どこ |
| --- | --- |
| 401 の判定は `errorStatus(e) === 401` (パスワードの確認と一覧の取得の 2 か所)。改名の 409 も同じ関数にした。表示の文は `errorMessage(e, 既定の文)` (情報・一覧・フォルダ作成・選択項目のダウンロード) | `pages/SharedView.tsx` |

## PA-258 (low): 共有リンクのアップロードが、失敗しても何も言わずに止まる

handleUploadFiles はファイルを順に POST するだけで catch が無かった。同名のファイル (409) や書き込みの拒否で、残りのファイルは送られず、何も表示されず、一覧も更新されなかった。

| 何を変えたか | どこ |
| --- | --- |
| ファイルごとに catch して続け、最後に一覧を取り直す。失敗があれば「N 件のファイルをアップロードできませんでした」と、ファイル名と理由の行を 1 回の alert で出す | `pages/SharedView.tsx`、`locales/{ja,en}/translation.json` |

### 確認

- vitest: `lib/api/__tests__/errors.test.ts` (`errorMessage` の 3 件: バックエンドの文・転送層の文の代わりに fallback・自前の Error と古い形)、`lib/api/__tests__/client.test.ts` (4 件: apiClient の 409 で status と本文の文、本文が空なら fallback、blob の要求の本文を読む、apiFetch の detail)、`services/__tests__/configService.test.ts` (3 件: 404 はセットアップ済み (修正前は apiDown になる)、応答なしと 502 は API 停止、200 はウィザード)。eslint は src 全体で、このルールの違反が 0 件 (他の人が作業中の 1 ファイルの別のルールを除いて 0 件)。tsc は触ったファイルに 0 件。
- 実画面 (dev の Vite を headless Chrome で開き、/api/* は CDP で全部手元で返す): パスワード付きの共有で、誤ったパスワード (401) に「パスワードが正しくありません」が出る。正しいパスワードの後に一覧が 401 を返すと、エラー画面ではなくパスワード画面に戻る。書き込みできる共有に a.txt (409) と b.txt (201) を落とすと、両方が送られ、「1 件のファイルをアップロードできませんでした / a.txt: File already exists」の alert が 1 回だけ出て、一覧を取り直す。

## PA-196 (high)・PA-245 (medium)・PA-285 (low): 転送ウィジェットが失敗を成功と同じに見せ、消えた変換ジョブを問い続け、「すべてキャンセル」が変換を止めない

- PA-196: 見出しは処理中の数だけで決まり、0 になると失敗が混じっていても「✓ すべてのタスクが完了しました」を出して、3 秒後に失敗ごと一覧から消した (各 Provider の clearCompleted は error・Failed・cancelled も捨てる)。アップロードの失敗 (409・507・403・413・回線切れ) を知らせる経路は他に無かった。
- PA-245: 変換ジョブのポーリングは失敗を console.error するだけで、ジョブを Pending のまま残した。再起動でジョブが消えた (404) ときも、変換が無効にされた (403) ときも、1 秒ごとの問い合わせと「処理中」の表示がリロードまで続いた。
- PA-285: 「すべてキャンセル」はアップロードと高解像度化だけを止め、変換ジョブには何もしなかった。

| 何を変えたか | どこ |
| --- | --- |
| ジョブの状態を「処理中・成功・失敗・キャンセル」の 4 つに揃える関数 (アップロードの小文字の状態と、サーバーの `Pending` / `{ Failed }` の両方)。成功分だけを外す `withoutSucceeded` (外すものが無ければ同じ配列を返す) | `contexts/jobOutcome.ts` |
| 3 つの Provider に `clearSucceeded` (成功分だけを消す) を足す | `contexts/FileUploadProvider.tsx`・`ConversionProvider.tsx`・`ImageUpscaleProvider.tsx` と各 Context |
| ウィジェットは失敗の数を数える。1 件でもあれば、処理が終わった後の見出しは警告色の「N 件のタスクが失敗しました」、処理中は見出しの下に同じ行、枠も警告色。3 秒後の片付けは、失敗が無ければ今までどおり全部、あれば成功分だけ (失敗は「すべてクリア」まで残る)。展開した一覧の失敗の行には理由 (アップロードの error、変換・高解像度化の `Failed` の文) を出す | `components/JobMonitoringWidget.tsx`、`widgets.css` |
| 変換のポーリング: 404 と 403 はそのジョブを `Failed` (理由はバックエンドの文、無ければ「サーバーにこの変換ジョブがありません」) にして終わる。それ以外の失敗は、続けて失敗した回数に応じて次に問うまでを 2 秒・4 秒…最大 30 秒に延ばす。応答を待っている間は同じジョブを重ねて問わない | `contexts/ConversionProvider.tsx`、`contexts/jobOutcome.ts` |
| ConversionProvider に `cancelAllJobs` (処理中の変換を全部キャンセル) を足し、「すべてキャンセル」から呼ぶ | `contexts/ConversionProvider.tsx`、`components/JobMonitoringWidget.tsx` |

### 確認

- vitest `contexts/__tests__/jobOutcome.test.ts` 4 件 (アップロードの error とサーバーの `{ Failed }` は失敗、成功分だけを外し無ければ同じ配列、404・403 は終わりで network・502 は続ける、待ち時間は 30 秒で頭打ち)。locales のキーの検査も通る。eslint・tsc は触ったファイルに 0 件。
- 実画面 (dev の Vite を headless Chrome で開き、/api/* は CDP で全部手元で返す):
  - a.txt (507) と b.txt (201) をアップロードすると、見出しは「⚠ 1 件のタスクが失敗しました」になり、5.5 秒後も残る。b.txt は 3 秒後に消え、展開すると a.txt の行に「Not enough space on the storage pool」が出る。
  - サイドバーの「メディア変換」で変換を始め、状態の問い合わせが 404 を返すと、1 回で Failed になり見出しが失敗の表示になる。500 を返し続けると、問い合わせは 1.0 秒・4.0 秒・9.0 秒と間が延びる。
  - 変換の処理中に「すべてキャンセル」を押すと、`DELETE /api/fs/convert/jobs/<id>` が送られ、ジョブはキャンセル済みになる。

## PA-197 (high)・PA-106 (medium)・PA-244 (medium): 非管理者が設定画面を開けず、AI 要約欄が消え、SMB の誤パスワードでログインへ飛ばされる

- PA-197: 設定画面は表示のたびに管理者専用の GET /config を呼び、非管理者の 403 で画面全体を「設定の読み込みに失敗しました」の 1 行に置き換えた。テーマ・言語・隠しファイル・SMB の有効化を変えられる場所はここしかない。
- PA-106: サイドバーの AI 要約は、要約もインデックスも無いファイルで管理者専用の tasks/pending を呼んでいた。その答えは「queued」にするかどうかに使われていたが、どちらの枝も queued にしていた。非管理者には 403 で、catch がセッションの間ずっと要約欄を止めた。
- PA-244: SMB の有効化でパスワードを間違えるとバックエンドが 401 を返し、API クライアントがそれを「セッション切れ」とみなしてページごとログインへ飛ばした (誤りの表示が出ない)。

| 何を変えたか | どこ |
| --- | --- |
| GET /config は管理者のときだけ呼ぶ。非管理者は個人の節 (外観・言語・隠しファイル・WebDAV・SMB・ショートカット・画像設定) をそのまま描く。「画像に対する設定」のボタンは、管理者の読み込んだ設定があればそれ、無ければシェルの設定の `photo_explorer_enabled` で出す。管理者で読み込みに失敗したときも、画面全体ではなく管理者の節だけをエラーにする | `components/Settings/Settings.tsx` |
| tasks/pending の呼び出しを消し、要約の無いファイルはそのまま queued にする (SSE が generating とトークンを受ける)。取得の失敗で要約欄を止めるのは、応答が無いか 5xx のときだけにし、60 秒で再開する。403・404 はそのファイルだけのことなので止めない。一度も true に戻らなかった `aiServiceAvailable` は消した | `components/FileExplorer/utils/useSidebarFileDetails.ts` |
| SMB の誤パスワードは 400 と `error: 'invalid_credentials'` | `api/smb.rs` |
| API クライアントの `skipAuthRedirect` (401/403 でもログインへ飛ばさない。打ち込んだ資格情報を確かめる呼び出し用)。SMB の有効化はこれを付けて送り、400 の invalid_credentials (と、まだ 401 を返す古いバックエンドの 401) を「パスワードが正しくありません」と出す | `lib/api/client.ts`、`components/Settings/EnableSmbModal.tsx` |

### 確認

- vitest `lib/api/__tests__/client.test.ts` に 1 件 (401 で登録したハンドラが呼ばれ、`skipAuthRedirect` を付けると呼ばれない)。eslint・tsc は触ったファイルに 0 件。
- `cargo test --lib` 711 件、`cargo clippy --lib --tests` 0 件 (dev のコンテナ)。SMB の有効化は Authentik への問い合わせを通るので、単体テストは足していない (変えたのは応答のステータスだけ)。dev のバックエンドは再起動していないので、実機の backend はまだ 401 を返す。
- 実画面 (dev の Vite を headless Chrome で開き、/api/* は CDP で全部手元で返す):
  - 非管理者で /settings を開くと、GET /api/fs/config は送られず、外観と言語の節が出る。管理者で /config が 500 のときも外観と言語の節は出て、管理者の節にだけ読み込みのエラーが出る。管理者で /config が返れば設定のフォームと画像設定のボタンが出る。
  - SMB の有効化に誤ったパスワードを送り、smb/enable が 400 invalid_credentials (と 401) を返しても、ページは /settings のままで「パスワードが正しくありません。」が出る。
  - 非管理者でファイルを 3 つ順に選び、1 つ目の ai/summary が 403、残りが要約なしを返すと、3 つとも ai/summary を取りに行き、tasks/pending は一度も呼ばれない。

## PA-262 (low)・PA-261 (low): プレビューの中のポップオーバーの Escape でプレビューが閉じ、漫画ビューアが入力中の ←/→ でページをめくる

- PA-262: 動画の速度・音量のメニューとプレビュー元のメニューは、document の keydown で Escape を取っていた。ディスパッチャの `preview.close` (window の capture) が先に動くので、メニューではなくプレビューごと閉じた。SelectMenu は Escape を React の onKeyDown で取っていたので、ダイアログの中に置くと window の capture の `modal.close` に先を越され、ダイアログごと閉じる形だった (今は設定画面にしか無いので起きない)。
- PA-261: ComicViewer は window の capture で ←/→ を無条件に取り、stopPropagation していた。プレビューの AI チャット欄で入力中でもページがめくれ、キャレットは動かなかった。

| 何を変えたか | どこ |
| --- | --- |
| 開いている間は `<ShortcutModalScope onClose=…>` を描き、Escape はディスパッチャがポップオーバーだけを閉じる (後から開いた方が先に聞かれ、exclusive なので下のプレビュー・ダイアログには届かない)。document の keydown と、SelectMenu の onKeyDown の Escape の枝は消した | `Viewers/Video/VideoPlayer.tsx` (速度・音量)、`Viewers/Common/PreviewSourceMenu.tsx`、`common/SelectMenu.tsx` |
| ←/→ は 2 つ目の `preview` スコープで `preview.prev` / `preview.next` を引き受ける (画像のズームと同じ形。後から mount したので先に聞かれる)。入力欄にフォーカスがあるときはレジストリの `whenFocused: 'controls'` で入力欄に譲る。サイドバー (compact) では登録しない (矢印はファイル一覧のもの) | `Viewers/Specialized/ComicViewer.tsx` |

### 確認

- vitest `shortcuts/__tests__/dispatch.test.ts` に 1 件 (preview の上に dialog と後から開いた list の 3 つの exclusive なスコープがあるとき、入力中の Escape は list だけを閉じ、stopPropagation する)。eslint・tsc は触ったファイルに 0 件。
- 実画面 (dev の Vite を headless Chrome で開き、/api/* は CDP で全部手元で返す):
  - 写真 (派生が ready) のプレビューで「プレビュー」バッジのメニューを開き、Escape を押すとメニューだけが閉じてプレビューは残る。もう一度の Escape でプレビューが閉じる。
  - 4 ページの .cbz をプレビューで開き、← で 1 → 2 ページになる (右綴じ)。プレビューの中の入力欄にフォーカスを置いて ← を押すと、ページは 2 のまま、キャレットが 1 → 0 に動く。
  - 設定画面の SelectMenu を開いて Escape を押すと、一覧が閉じてフォーカスがトリガーに戻る。
  - 動画の速度・音量のメニューは同じ部品の組み方なので、実画面では見ていない。

## PA-41 (high): 移動先モーダルに出るのは、全 inode のうち先頭 100 件の中のフォルダだけ

MoveToModal は GET /files (`files::list_files`) の結果からフォルダを取り出して木を作っていた。list_files は種類を問わず ino の小さい順に 100 件 (`list_inodes(100, 0)`) しか返さないので、ファイルが 100 個を超えると、後から作ったフォルダは候補に出ず、その下のフォルダも木に繋がらなかった。モバイルではこのモーダルが主な移動の手段になる。

| 何を変えたか | どこ |
| --- | --- |
| 木は、開いた階層だけを一覧と同じ children API (`metadata/:ino/children`) で読む。X-Has-More / X-Next-Offset で最後のページまで取り、フォルダだけを名前順に並べる。まだ開いていないフォルダには矢印を出し、開いて子が無ければ消す。読み込み中と失敗 (理由の文) は、その階層の位置に 1 行で出す。隠しフォルダは一覧と同じく「隠しファイルを表示」に従う。閉じると読み込み中の要求は止める | `components/FileExplorer/Modals/MoveToModal.tsx` |
| GET /api/v1/internal/files (`files::list_files`) を消す。呼んでいたのは MoveToModal だけだった (`list_inodes` は各ストアのトレイトのメソッドなので残した) | `api/mod.rs`、`api/files.rs` |

### 確認

- `cargo clippy --lib --tests` 0 件。`cargo test --lib` は 716 件中 715 件が通り、落ちた 1 件 (`only_backend_rs_touches_the_full_internal_token`) は、触っていない索引ワーカーの 9d0767a からのもの。eslint・tsc は触ったファイルに 0 件。
- 実画面 (dev の Vite を headless Chrome で開き、/api/* は CDP で全部手元で返す): ルートにファイル 250 個と、ino の大きいフォルダ 3 つ (Zeta・.hidden・Alpha) を置き、children の模擬は 100 件ずつのページで返す。移動を開くと、3 ページを続けて読み、木は「ルート / ・ Alpha ・ Zeta」(隠しフォルダは出ない)。Zeta を開くと、その時に Zeta の children を読んで「Nested」が出る。

## PA-105 (medium): OS からのファイルをフォルダの行・タイルに落とすと、アップロードが無言で消え、ドロップの表示が残る

フォルダの行 (FileList) とタイル (FileGrid) の onDrop は、ドラッグの種類を見ずに `stopPropagation()` を呼び、そのあと内部の移動の `application/json` しか読まなかった。OS から落としたファイルは何もされず、ページのドロップゾーンにも届かないので、「ここにドロップしてアップロード」の表示が消えずに残った。

| 何を変えたか | どこ |
| --- | --- |
| 行とタイルのドラッグの処理 (ホバーの強調・ばね仕掛けで開く・フォルダへのドロップ・空いた所へのドロップ) を 1 つのフックにした。フォルダが止めるのは、内部の移動と、呼び手がフォルダへのアップロードを受け取るときの OS のファイルだけ。それ以外は親へ流す | `utils/useFolderDropTargets.ts` (新設)、`Components/FileList.tsx`、`Components/FileGrid.tsx` |
| OS から落とされたものの読み取り (DataTransfer の項目は drop の間しか読めないので、最初の await の前に項目を取る関数と、フォルダをたどって相対パスと空のフォルダを集める関数) を FileExplorer から切り出した | `utils/droppedFiles.ts` (新設) |
| フォルダに落とされた OS のファイルは、そのフォルダにアップロードする (`uploadFilesAndReveal` に宛先を渡せるようにした)。ドロップの表示はそこで下ろす | `FileExplorer.tsx` |

### 確認

- vitest `utils/__tests__/droppedFiles.test.ts` 2 件 (フォルダをたどったパスと空のフォルダ、内部のドラッグと OS のファイルの見分け)。eslint・tsc は触ったファイルに 0 件。
- 実画面 (dev の Vite を headless Chrome で開き、/api/* は CDP で全部手元で返す。OS のファイルは `Input.dispatchDragEvent` で落とす):
  - 一覧でも格子でも、フォルダ「Inbox」(ino 5) の行・タイルに a.txt を落とすと、`parent_id=5` でアップロードされ、ドロップの表示が消える。
  - ファイルの行に落とすと、今のフォルダ (`parent_id=1`) にアップロードされる。
  - 内部のドラッグ (ページ内で作った DragEvent。行 6 をフォルダ 5 へ) は、一覧でも格子でも今までどおり `batch-move {inos:[6], destination_parent_ino:5}` になる。

## PA-282 (low): 新しいアルバム名・人物名・グループ名と AI チャットの入力欄で、IME の変換を確定する Enter が保存・作成・送信になる (アルバムは二重に作られる)

これらの入力欄は `key === 'Enter'` だけを見ていた。macOS の Chrome・Safari と Firefox は変換を確定する keydown を `key: 'Enter'` で送り (Safari は `keyCode: 229`)、確定のつもりの Enter で、打ちかけの名前が保存され、チャットは送信された。アルバムの選択モーダルの `createAndAdd` は作成中かを見ていなかったので、応答の前にもう一度 Enter を押すとアルバムが 2 つできた。

| 何を変えたか | どこ |
| --- | --- |
| 新しいアルバム名の Enter は `isImeComposing` なら何もしない。`createAndAdd` は作成中 (ref と `busyId`) なら何もしない | `components/Photos/AlbumsView.tsx` |
| 人物名の Enter は `isImeComposing` なら何もしない。`savePersonName` は保存中 (ref) なら何もしない (顔クラスタに名前を付ける POST が 2 回飛ぶと人物が 2 人できる) | `components/Photos/PhotoExplorer.tsx` |
| グループ名の入力欄は、変換中の Enter / Escape を保存・取り消しに使わない。フォルダを閉じる window の Escape も、変換中なら閉じない | `components/Photos/PeopleWorkspace.tsx` |
| チャットの入力欄の Enter は `isImeComposing` なら送らない (この 1 行だけ。チャットの他の変更は段 14 の側) | `components/AIChat/AIChat.tsx` |

写真の検索のカメラ欄の Enter / Escape (候補の選択) は、段 16 の PA-241 で同じようにした。

### 確認

- eslint (0 errors)・tsc (変えたファイルにエラー無し)・vitest `components/Photos` と `utils/__tests__/ime.test.ts` の 61 件。
- 実画面 (CDP で `/api/*` を模擬し、POST・PATCH は手元で答えるか落とす): 変換の確定の Enter は `keyCode: 229` の keydown で送った (ページには `Enter:229` として届く)。アルバムの選択モーダルに「旅行」と打ってその Enter を送ると要求は 0 本、続けて普通の Enter を 2 回送ると `POST /albums` は 1 本 (作成の応答は 0.6 秒遅らせた)。人物名「アリス」は確定の Enter で 0 本、普通の Enter で `PATCH /people/1` が 1 本。グループ名「家族」は確定の Enter と変換を取り消す Escape (229) で 0 本、名前の欄もフォルダも開いたまま、普通の Enter で `PATCH /person-groups/5`。チャットの入力欄「こんにちは」は確定の Enter で送らず (POST 0 本、欄の文字は残る)、普通の Enter で送信を始める (`POST /ai/chat/sessions`、模擬の側で落とした)。

## PA-108 (medium)・PA-145 (low): サイドバーの共有リンク一覧が前のファイルのまま出て、空のパスワードで鍵付きの共有ができる

- PA-108: ShareSection は file.id が変わると取り直したが、応答がどのファイル宛てかを見ずに setShares し、読み込み中も一覧が空のときしか隠さなかった。ファイルを切り替えると、前のファイルの共有一覧 (コピー・削除のボタン付き) がそのまま出て、遅れた応答が後から上書きもした。
- PA-145: パスワード保護をオンにして空欄のまま作ると `password: ""` を送り、ファイルの共有の API はそれをそのままハッシュにした。共有には鍵の印が付き、パスワード画面も出るのに、空のまま誰でも開けた。欄の placeholder は「空で無効化」と案内している (写真アルバムの共有は、サーバーが空を捨てている)。

| 何を変えたか | どこ |
| --- | --- |
| サイドバーは `<ShareSection key={selectedFile.id}>` にし、ファイルが変わったら作り直す (前のファイルの一覧は残らない) | `FileExplorer/FileDetailsSidebar.tsx` |
| 取り直しに通し番号を持たせ、新しい要求が出た後に届いた応答は捨てる (作成・削除の直後の取り直しが重なったとき) | `Sidebar/ShareSection.tsx` |
| パスワード欄が空なら `password: null` を送る (placeholder のとおり、パスワード無しの共有になる) | `Sidebar/ShareSection.tsx` |

ファイルの共有の API (`api/shares.rs` の作成) は、空のパスワードを今もそのまま保存する。このコミットでは Web の画面だけを直した。

### 確認

- eslint・tsc は触ったファイルに 0 件。
- 実画面 (dev の Vite を headless Chrome で開き、/api/* は CDP で全部手元で返す):
  - a.txt の共有一覧の応答を 1.5 秒遅らせ、a.txt を選んで 0.4 秒後に b.txt (共有なし) を選ぶと、a.txt の応答が届いた後も、b.txt のサイドバーに a.txt の共有は出ない。a.txt を選び直すと出る。
  - 共有の作成でパスワード保護をオンにし、欄を空のまま作ると、送る本文は `{"password":null,...}`。

## PA-146 (low): 続けて「戻る」を押すと、古い URL の復元が新しく表示したフォルダを上書きする

URL からの復元 (`restoreExplorerStateFromUrl`) は、フォルダの解決とパンくずの組み立てを await してから `setCurrentIno` する。見ていたのは effect の `cancelled` (アンマウント) だけだったので、戻るを 2 回続けたり、戻った直後にフォルダをクリックしたりすると、先に始まった復元が後から終わり、新しい表示のフォルダを古い URL のフォルダで上書きした。

| 何を変えたか | どこ |
| --- | --- |
| 復元のたびに世代を 1 つ進め、手でフォルダを移ったとき (`handleNavigate`) も進める。復元は await の後で世代が自分のものか確かめ、違えば何もしない (パンくず・今のフォルダ・URL の書き換え・プレビューのどれも)。ルートへ戻る同期の経路も世代を進めるので、待っている古い復元を止める。「復元中」の印も、最後の復元が終わったときだけ下ろす | `FileExplorer/FileExplorer.tsx` |

### 確認

- eslint・tsc は触ったファイルに 0 件。
- 実画面 (dev の Vite を headless Chrome で開き、/api/* は CDP で全部手元で返す): ルート → Alpha → Beta と開き、Alpha の解決 (`metadata/uuid/…`) だけを 1.5 秒遅らせて、戻るを 0.15 秒あけて 2 回押す。Alpha の解決は 2 回目の戻るの 1.35 秒後に返るが、表示はルート (root.txt) のまま、URL もルートのまま。

## PA-243 (medium): 一覧の静かな再読込で、大きなフォルダが先頭の数件に縮んでから埋まり直し、スクロール位置が飛ぶ

`fetchFiles(ino, silent=true)` (タブに戻ったとき・貼り付けの後) は、画面を消さないために `setFiles([])` と読み込み中の表示を省いていたが、受信の側は最初の読み込みと同じで、SSE で届いた分をフレームごとに `setFiles` していた。大きなフォルダでは一覧が届いた数件に縮んでから埋まり直し、スクロール位置が上に飛んだ。ストリームが途中で切れると、届いた分だけの一覧で置き換えて終わった。

| 何を変えたか | どこ |
| --- | --- |
| 静かな再読込では、途中のフレームで `setFiles` せず、`end` で 1 回だけ置き換える。途中で切れたときは届いた分を使わず JSON の一覧を取り直し、それも失敗したら今の一覧をそのまま残す (最初の読み込みは今までどおり、届いた分から描く) | `hooks/useFileOperations.ts` |

### 確認

- eslint・tsc は触ったファイルに 0 件。
- 実画面 (dev の Vite を headless Chrome で開き、/api/* は CDP で全部手元で返す。SSE は text/event-stream の本文で返す): 120 件のフォルダで `pageshow` による静かな再読込を起こし、毎フレームの行の数を数える。
  - 新しい 120 件が `end` まで届く場合: どのフレームでも 120 行、最後は新しい一覧。
  - 5 件だけ送って `end` 無しで切れる場合: どのフレームでも 120 行、最後は JSON で取り直した 120 件 (修正前は 5 件の一覧で終わる)。

## PA-147 (low): 公開ページの削除の確認を連打すると、成功の後に失敗の alert が出る

ConfirmDialog は onConfirm を呼ぶだけで、非同期の処理が終わるまでボタンを押せた。公開ページの削除の確認を続けて押すと DELETE が 2 回送られ、1 回目で消えた後の 2 回目が 404 になって「削除に失敗しました」の alert が出た (非管理者のとき。管理者の経路は 404 を返さない)。

| 何を変えたか | どこ |
| --- | --- |
| onConfirm が Promise を返したら、それが決着するまで両方のボタンを無効にし (確認のボタンは `aria-busy`)、背景のクリックでも閉じない。開き直すたびに待ちの状態から始める | `common/ConfirmDialog.tsx` |
| 削除の確認の 3 つの包み (ファイル・共有・公開ページ) は、onConfirm の型に Promise を許す。呼び手はもともと async の関数を渡していたので、そのまま待ちの対象になる | `FileExplorer/Modals/DeleteConfirmModal.tsx`・`ShareDeleteConfirmModal.tsx`・`PublishDeleteConfirmModal.tsx` |

### 確認

- eslint・tsc は触ったファイルに 0 件。
- 実画面 (dev の Vite を headless Chrome で開き、/api/* は CDP で全部手元で返す): サイドバーの公開ページの削除で、DELETE の応答を 1 秒遅らせ (2 回目は 404)、確認のボタンを 80 ms おきに 3 回押す。押している間ボタンは無効で、DELETE は 1 回だけ、alert は出ず、ダイアログは閉じる。

## 共通部品 (クリップボード)

| 何を作ったか | どこ |
| --- | --- |
| クリップボードの入口は `copyTextToClipboard` (と画像の `copyBlobToClipboard`) だけにする。どちらも前からあり、navigator.clipboard が無ければ execCommand に落として、コピーできたかを返す。ESLint の `no-restricted-properties` で `.clipboard` を禁じ、utils/clipboard.ts だけを外す。直に呼んでいた 7 か所 (下の 5 か所と、写真のアルバムの共有・Vensim の CSV のコピー) を置き換えた | `utils/clipboard.ts` (既存)、`eslint.config.js` |

## PA-259 (low)・PA-260 (low): 公開ページの slug が URL に生のまま入り、「コピー」が平文 HTTP で何もコピーしない

- PA-259: 公開ページの slug は `#` `?` `%` などを許すのに、フロントはそれをエンコードせずにリンクと DELETE のパスへ埋め込んでいた。そのページは開けず取り消しもできず、`a#b` の DELETE は `a` に届いて別のページを消せた。
- PA-260: 公開ページ・共有リンクの「コピー」のボタン (ダッシュボードの 2 つ・公開の欄・共有の欄・サイドバーの公開ページ) は navigator.clipboard を直に呼んでいた。平文 HTTP (dev や LAN の運用) では navigator.clipboard が無いので、何もコピーせずにチェックの印だけを出した (サイドバーのものは何も起きなかった)。

| 何を変えたか | どこ |
| --- | --- |
| 新しい slug は `[A-Za-z0-9._-]` の 1〜128 文字だけ (`.` と `..` は除く)。それ以外は 400 | `api/pages.rs` |
| 公開ページのリンクは `publishedPagePath` / `publishedPageUrl`、取り消しの API は `api.page(slug)` で作り、どれも slug を encodeURIComponent する (前からある変わった slug のページも開け、消せる)。サーバーと同じ検査の `isValidPageSlug` で、公開の前に知らせる | `lib/api/paths.ts`、`FileExplorer/Sidebar/PublishSection.tsx`、`FileExplorer/FileDetailsSidebar.tsx`、`Dashboard/Dashboard.tsx`、`locales/{ja,en}/translation.json` |
| コピーは `copyTextToClipboard` にし、false なら「クリップボードにコピーできませんでした」を出してチェックの印を出さない | `Dashboard/Dashboard.tsx`、`FileExplorer/Sidebar/PublishSection.tsx`、`FileExplorer/Sidebar/ShareSection.tsx`、`FileExplorer/FileDetailsSidebar.tsx`、`Photos/AlbumShareModal.tsx`、`Viewers/Specialized/VensimPreview.tsx` |

### 確認

- `cargo test --lib` 741 件 (足したもの 1 件: `a#b`・`a?b`・`50%`・空白・`/`・前の空白・`..`・`.`・空は 400、`My_page-1.0` は 200)、`cargo clippy --lib --tests` 0 件。
- vitest `lib/api/__tests__/paths.test.ts` に 2 件 (リンクと DELETE のパスのエンコード、`isValidPageSlug` がサーバーと同じものを通す)。eslint は src 全体でこのルールの違反 0 件 (ルールが `navigator.clipboard` を捕まえることは標準入力の断片で確かめた)。tsc は触ったファイルに 0 件。
- 実画面 (dev の Vite を headless Chrome で開き、/api/* は CDP で全部手元で返す。dev は平文 HTTP で `isSecureContext` は false、navigator.clipboard は undefined):
  - サイドバーの公開ページ `old#slug` のリンクは `/pages/old%23slug`、取り消しは `DELETE /api/fs/pages/old%23slug`。
  - 公開の欄で slug を `a#b` にすると「slug に使えるのは英数字と . _ - だけです」が出て、POST は送らない。`page-1` なら送る。
  - 共有の欄とサイドバーの公開ページのコピーは、execCommand に落ちてコピーでき、共有の欄にはチェックの印が出る。`document.execCommand` を false にすると、両方とも「クリップボードにコピーできませんでした」が出る。

## PA-289 (low): 設定画面のショートカット一覧が、プレイヤーの ←/→ を「5 秒戻る / 進む」と案内している

設定画面の「キーボードショートカット」は、`?` で開く一覧 (ショートカットのレジストリから作る) とは別の、手で書いた一覧 (ShortcutsDialog) を出していた。←/→ がプレイヤーでもファイル送りになった (2026-09-07) 後も、こちらは「5 秒戻る / 進む」のままだった。

| 何を変えたか | どこ |
| --- | --- |
| 設定画面のボタンは、`?` と同じ、レジストリから作る一覧を開く。手書きの ShortcutsDialog と、その専用の CSS (`.shortcuts-body` ほか) と訳 (`settings.shortcuts.title` / `description` / `groups` / `actions`) を消した | `components/Settings/Settings.tsx`、`Settings/ShortcutsDialog.tsx` (削除)、`index.css`、`locales/{ja,en}/translation.json` |
| 手書きの一覧にだけあった「漫画のビューアの ←/→ はページ送り」は、←/→ の行の文に足した (漫画のビューアは同じ `preview.prev` / `preview.next` を引き受けるので、別の行にすると重複の検査に当たる) | `shortcuts/registry.ts`、`locales/{ja,en}/translation.json` |

### 確認

- vitest: theme・locales・shortcuts の 16 ファイル 170 件 (レジストリの重複の検査、訳のキーの検査を含む)。eslint・tsc は触ったファイルに 0 件。
- 実画面 (dev の Vite を headless Chrome で開き、/api/* は CDP で全部手元で返す): 非管理者で設定画面の「キーボードショートカット」を押すと、レジストリから作った一覧が開く。「5 秒」の行は無く、←/→ の行に漫画のページ送りの注記があり、プレイヤーの j / l (10 秒) の行がある。

## 共通部品 (SSE の再接続)

| 何を作ったか | どこ |
| --- | --- |
| `useReconnectingEventSource({ url, onMessage, onOpen, onDisconnect, enabled, retryMs, maxRetryMs })`: 切れたら閉じて、待ってからつなぎ直す EventSource。URL は接続のたびに作り直す (監査ログの `since_id` のようなカーソルを載せられる)。待ちは 1.5 秒から倍々で最大 30 秒、つながったら戻す。監査ログのビューアにあった再接続の実装を切り出した | `hooks/useReconnectingEventSource.ts` |

## PA-290 (low): ダッシュボードのタスクの SSE が 1 回のエラーで閉じたまま、キューの表示が止まる

ダッシュボードの `tasks/events` は onerror で close するだけで、つなぎ直さなかった。バックエンドの再起動やプロキシの一瞬の切断の後、キューの監視はリロードするまで古い内容のままだった。

| 何を変えたか | どこ |
| --- | --- |
| タスクの SSE は `useReconnectingEventSource` にする。切れている間は今までどおり「SSE Disconnected」を出す | `components/Dashboard/Dashboard.tsx` |
| 監査ログのビューアも同じフックにする (最初のページを読んでから、`since_id` 付きでつなぐ) | `components/LogViewer/LogViewer.tsx` |

### 確認

- vitest `hooks/__tests__/useReconnectingEventSource.test.ts` 1 件 (待ち時間が倍々で増えて 30 秒で止まる)。eslint・tsc は触ったファイルに 0 件。
- 実画面 (dev の Vite を headless Chrome で開き、/api/* は CDP で全部手元で返す): ダッシュボードで `tasks/events` を 2 回 503 にすると、0.9 秒・2.4 秒・5.4 秒とつなぎ直し、3 回目で受け取る (その後の切断は、つながった後なので 1.5 秒で戻る)。監査ログで `logs/events` を 1 回 502 にすると、`since_id=5` でつなぎ直し、新しい行 (id 6) が出て、次の接続は `since_id=6` になる。

## PA-291 (low): 外部サービスの設定の入力欄が 1 打鍵ごとに前後の空白を削り、語の区切りの空白を打てない

外部サービスの節は、設定の JSON を `normalizeExternalServices` で読み直して欄に出していた。これは各欄を trim するので、末尾に打った空白は次の描画で消え、地図の帰属表示などで語と語の間に空白を入れられなかった (「Tiles」の後の空白が消え、続けて打つと「Tilesby」になる)。

| 何を変えたか | どこ |
| --- | --- |
| `normalizeExternalServices(raw, { trim: false })` で、打っている途中の値をそのまま持てるようにした (既定は今までどおり trim する。ビューアが使うときは trim した値) | `config/externalServices.ts`、`components/Config/ExternalServicesSection.tsx` |
| 保存 (設定画面の PATCH とセットアップの POST) のときに 1 回だけ各欄を trim する `externalServicesForSave`。空の設定は空のまま送る | `config/externalServices.ts`、`services/configService.ts` |

### 確認

- vitest `config/__tests__/externalServices.test.ts` に 2 件 (`trim: false` は末尾の空白を残し、既定と保存用は削る。空の設定は空のまま)。eslint・tsc は触ったファイルに 0 件。
- 実画面 (dev の Vite を headless Chrome で開き、/api/* は CDP で全部手元で返す): 管理者の設定画面で地図の帰属表示の欄に 1 文字ずつ「Tiles by me and you」と打つと、欄の値はそのまま。末尾に空白を足して保存すると、PATCH の `external_services` の `mapTileAttribution` は "Tiles by me and you"。

## PA-150 (low)・PA-151 (low): プレビューが同じ rich metadata を 2 回取り、どこにも繋がっていない rAF のループが毎フレーム回る

- PA-150: FullPreviewOverlay には同じ `metadata/rich` を取る effect が 2 本あり、プレビューを開くたびに同じ要求を 2 回送っていた。
- PA-151: 全画面の再生時間と進み具合を書き込む rAF のループが、プレビューを開いている間ずっと毎フレーム回っていた。書き込み先の 3 つの ref (`fullscreenTimerRef` ほか) はどの要素にも付いておらず、ループは何もしていなかった。

| 何を変えたか | どこ |
| --- | --- |
| 2 本目の取得の effect を消した (1 本目は共有リンクでも取る) | `FileExplorer/FullPreviewOverlay.tsx` |
| rAF のループと、どこにも付いていない ref 5 つ (`fullscreenTimerRef`・`fullscreenProgressBarRef`・`fullscreenThumbRef`・`fullscreenTimeRAF`・`seekDragging`) を消した | 同上 |

### 確認

- eslint・tsc は触ったファイルに 0 件。
- 実画面 (dev の Vite を headless Chrome で開き、/api/* は CDP で全部手元で返す): 写真のプレビューを開くと `metadata/rich` の要求は 1 回。開いて 3 秒後からの 2 秒間、ページ全体の requestAnimationFrame の呼び出しは 0 回。

## PA-109 (medium): ズーム中の画像のパンで preventDefault が効かず、外のページまでスクロールする

ホイールとタッチによるパン・ピンチは、React の onWheelCapture / onTouchStart / onTouchMove の中で `preventDefault()` を呼んでいた。React 19 はルートに wheel・touchstart・touchmove を passive で登録するので、この preventDefault は無視され、拡大した画像をホイールやタッチで動かすと後ろのページも動き、Ctrl+ホイールはページ全体を拡大した。

| 何を変えたか | どこ |
| --- | --- |
| wheel (capture)・touchstart・touchmove は、要素に `passive: false` で addEventListener する (useGalleryZoom.ts と同じ形)。登録は 1 回で、ハンドラは useEffectEvent で毎回新しいものを読む。touchend は React のまま | `FileExplorer/ZoomablePreviewImage.tsx` |
| 拡大していない 1 本指の touchstart (OCR の長押し) の preventDefault は外した。今までは効いていなかった呼び出しで、効くようになるとタップの click まで消える | 同上 |

### 確認

- eslint・tsc は触ったファイルに 0 件。
- 実画面 (dev の Vite を headless Chrome で開き、/api/* は CDP で全部手元で返す): 1600×1200 の画像のプレビューを + で拡大し、ホイール (修飾なし) と Ctrl+ホイールと 2 本指のピンチを送ると、document で見た wheel 2 回と touchmove はどれも `defaultPrevented: true` (修正前の passive の登録では false)。

## PA-148 (low)・PA-149 (low): 写真の詳細が取り直されると「向き」に回転が二重に足され、ピンチの回転は進行中の回転と重なる

- PA-148: 情報欄の「向き」は、手元で回した角度 (`sessionRotationDegrees`) を、今表示している詳細の向きに足していた。写真ライブラリのプレビューは SSE の asset_changed で詳細を取り直すので、サーバーが向きを書き換えた後は、回転が二重に足された。
- PA-149: 回転中に押せなくするガード (`isRotating`) はボタンと r / Shift+R の前にしか無く、ピンチの回転はそれを通らずに 2 本目の要求を送った。サーバーは EXIF の向きを読んで足して書くので、同じファイルの回転が同時に来ると、どちらも古い向きを読んで片方が消えた (同時の exiftool の書き込みが 500 になることもあった)。

| 何を変えたか | どこ |
| --- | --- |
| ガードを `rotateBy` に移した (ボタン・キー・ピンチのどれもここを通る)。進行中なら断って false を返し、ピンチはその場で 0 度に戻る。進行中の要求はファイルを切り替えたら手放し、遅れて失敗しても新しいファイルの角度を戻さない | `FileExplorer/FullPreviewOverlay.tsx` (後述)、`FileExplorer/ZoomablePreviewImage.tsx` (`onRotateCommit` が false なら戻す) |
| このセッションの最初の回転の時点の向きを控え、情報欄は手元の回転をその向きに足す (取り直した詳細の向きには足さない)。向きの計算は `utils/photoOrientation.ts` に切り出した | `FileExplorer/FullPreviewOverlay.tsx` (後述)、`FileExplorer/MediaInfoSheet.tsx`、`FileExplorer/utils/photoOrientation.ts` (新設) |
| サーバーの回転は、ファイル (uuid) ごとに順番を取ってから、EXIF の向きを読んで足して書く (保存した向きの更新まで) | `api/files.rs` |

FullPreviewOverlay.tsx の変更 (`rotateBy` のガードと、向きの控え) は、別の作業 (PA-319、b311558) のコミットにファイルごと入ってしまった。このコミットはその残り (受け手の 3 ファイルとサーバー) で、b311558 だけでは MediaInfoSheet に無い prop を渡している。

### 確認

- `cargo test --lib` 748 件 (足したもの 1 件: 本物の JPEG に +90 度の回転を 3 つ同時に送ると、3 つとも 200 で、EXIF の向きは 8 (270 度)。順番を取る部分を外すと、200・500・500 で落ちることを確かめた)、`cargo clippy --lib --tests` 0 件。
- vitest `utils/__tests__/photoOrientation.test.ts` 2 件 (取り直した詳細が回転済みでも、手元の回転は元の向きに足す / 回していなければ今の向き)。eslint・tsc は触ったファイルに 0 件。
- 実画面 (dev の Vite を headless Chrome で開き、/api/* は CDP で全部手元で返す): 写真のプレビューで回転の応答を 1.5 秒遅らせ、r を 2 回続けて押し、さらに 2 本指で 90 度ひねる。回転の要求は 1 回だけで、画像に残る回転は 1 回分 (ピンチの分は戻る)。終わってから r を押すと 2 回目が送られ、情報欄の向きは「Rotate 180」。

## PA-327 (low): 共有の選択の削除が 1 件の失敗で黙って止まる / PA-145 のサーバー側

- PA-327: 書き込みのできる共有で選んだファイルを消すとき、1 件が断られると例外のまま止まり、残りは消さず、何も知らせず、一覧も読み直さなかった (PA-258 のアップロードと同じ型。段 15 のエージェントが見つけた)。
- PA-145 の残り: 画面は空のパスワードを送らなくなった (63cfd1e) が、ファイルの共有の作成 (`create_share`) は空のパスワードをそのまま (空の文字列のハッシュとして) 保存していた。アルバムの共有と公開ページは前から捨てている。

| 何を変えたか | どこ |
| --- | --- |
| 選択の削除は 1 件ずつ catch し、全部を試してから一覧を読み直し、失敗があれば件数と名前を 1 回だけ知らせる (アップロードと同じ形) | `pages/SharedView.tsx`、`locales/{ja,en}/translation.json` |
| ファイルの共有の作成でも、空のパスワードはパスワード無しとして扱う | `api/shares.rs` |

### 確認

- `cargo test --lib` の共有のテスト 16 件 (足したもの 1 件: 空のパスワードで作った共有は `password_hash` を持たない)。clippy 0 件。
- eslint・tsc 0 件 (SharedView.tsx の前からの `any` の警告 5 件はそのまま)。削除の失敗の画面は見ていない (アップロードの同じ形は段 15 で画面を確かめている)。
