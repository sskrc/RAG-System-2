# research/open に残っているものの進め方 — 残り (2026-10-05)

> **2026-10-05 に済んだ。** 進捗表は全部 ✅。「行わない / ユーザーの作業」の行の項目は、この計画では行わない (共有の dev ではできない、利用者の判断が要る、分類器が拒否した、sudo が要る)。それぞれ [remaining.md](../../research/open/remaining.md) と [project-audit-fixes-remaining-2026-09-28.md](../open/project-audit-fixes-remaining-2026-09-28.md) に残っている。

元の計画: [research-open-backlog-2026-09-29.md](research-open-backlog-2026-09-29.md) (段 A と段 B の 4 件は済んだので、そちらは done に移した)。
調査: [remaining.md](../../research/open/remaining.md)・[project-audit-2026-09-25.md](../../research/open/project-audit-2026-09-25.md)・[spa-csp-blockers-2026-10-05.md](../../research/done/spa-csp-blockers-2026-10-05.md)。
SPA の CSP の段は [spa-csp-2026-10-05.md](spa-csp-2026-10-05.md) で追う (直し方はこの文書の「決めたこと」で改めた)。

## 今の状態 (2026-10-05 に今のコードと照らし合わせた)

- **監査 (PA-n) の残りは PA-303 の 1 件**。雛形 2 つ (sssd.conf・bootstrap.yaml) を消して参照を直す変更は、自動モードの分類器に 2 回拒否された (前のセッションと、このセッション)。ユーザーの承認が要る。済めば、監査の調査と計画を done に移す。
- **28**: `AIChat.tsx` は 4,092 行 (09-29 の 3,923 行から、さらに増えた)。監査の段 14 で状態の芯 (`turnController.ts`・`useChatSessions.ts`) は出たが、行は減っていない。大きいのは描画だけの関数で、`renderToolTrace` 約 790 行・`renderPresentedFiles` 約 180 行・`renderAttachmentComposer` 約 120 行・`renderAttachments` 約 115 行。ストリームの 1 行を当てる `applyStreamPayload` は約 290 行。
- **W-22**: アイドルの dev で、backend の writer の取得は 120 秒に 340 回 (170 回/分)。同じ時間帯の 60 秒で、metadata.db と system_config.db のどの表も、行数も `updated_at` の最大も変わらなかった。つまりほぼ全部が**何も取れない claim**。空の claim も `BEGIN IMMEDIATE` と UPDATE 3 本を払う (`task_queue_store.rs` の `claim_up_to`)。RAG ワーカーの長ポーリングは、20 秒の間に 5 秒ごとに 2 回ずつ claim する。写真の索引ワーカーは 5 秒ごとに 3 本。
- **W-4**: 監査の段 12 では触れていない。`reqwest::blocking` で、timeout は 120 秒のまま。
- **17**: `pnpm audit --prod` は 67 件 (critical 1 / high 27 / moderate 33 / low 6)。直接依存の dompurify・smol-toml・uuid も入っている。推移は opensheetmusicdisplay (tar・brace-expansion・ip-address・http-cache-semantics)・@excalidraw/excalidraw (nanoid・lodash-es・braces)・webtorrent (ws・ip)・monaco-editor (dompurify)・sucrase (picomatch)。
- **W-21**: 残りの `unwrap()` の数は、監査の PA-28 に任せていた。PA-28 は段 10 で済んだので、W-21 は閉じる。
- **37**: dev の `/tmp` の `<乱数>/ssr` は 243 個 (09-29 は 143 個)。増え続けている。
- **W-19**: このセッションにも sudo が無い (パスワードを求められる)。ユーザーの作業のまま。
- **W-27** (暗号化された ZIP) は 09-29 の後に足された節で、前の計画に無かった。ここで直した。

## 決めたこと (2026-10-05)

ユーザーの指示: 計画や調査に載っていても、合理的でないもの・スマートな実装でないものは行わないか、スマートな方法で実装する。それに沿って、前の計画の直し方を次のように改めた。

| 項目 | 前の計画 | 改めた方法 | 理由 |
| --- | --- | --- | --- |
| W-26 | `overflow: auto` を書いた全部に `.ui-oscroll` と `OverlayScrollbar` を付け、付け忘れをテストで止める | 従来型の 6px のバー (`::-webkit-scrollbar`) を `@media (pointer: fine)` の中だけに置く。指で触る画面では、入れ子のスクロール領域のすべてが、プラットフォームのオーバーレイのバー (幅 0) に戻る | 6px を取り返したいのは狭い画面。入れ子のスクロール領域は 159 か所あり、1 か所ずつ部品を付けると、付け忘れをテストで縛り続けることになる。マウスの画面のモーダルやビューアの中の 6px は普通の見た目。主スクロール領域 6 つの `OverlayScrollbar` (つかめるバー) はそのまま |
| W-22 | モデルの 3 キューも長ポーリングに入れるかを、数字で決める | 空の claim を reader で先に確かめ、取れる行も直す期限切れも無ければ writer を取らない (`claim_up_to`) | 待ち方 (長ポーリング・5 秒ごと) をどう変えても、空の claim が writer を取る限り数は残る。根で止めれば、RAG ワーカー・写真の索引ワーカー・この先のキューの全部に効く。ステージ主導のバッチの意味も変わらない |
| 8 の前半 | 監査の段 18 の検査スクリプトに「既定値が設定表と一致する」を足す | `bootstrap/setup.rs` の既定値を `AppConfig::default()` から取る (モデル名だけでなく、手で写してあった約 30 個の全部)。TS の `types/config.ts` と async-setup.sh の設定表は、`AppConfig::default()` と突き合わせる Rust のテストで固定する | bash のスクリプトからは Rust の既定値が読めない。Rust のテストなら `AppConfig::default()` を serde でそのまま比べられる |
| 8 の後半 | 文書の判定済みクエリを 20 本作り、P@10 を測って閾値を決める | 今は行わない (remaining.md に残す) | 判定 (どの文書が当たりか) は、利用者の文書と探す目的を知らないと作れない。私が作った判定で閾値を決めると、その判定に合わせただけになる。dev の文書の一覧を読むことも分類器が拒否する |
| W-4 | gdrive に触れうるハンドラを `spawn_blocking` に包み、timeout を 30 秒にする | gdrive のクライアントの各メソッドを `tokio::task::block_in_place` の中で走らせる (マルチスレッドのランタイムの上でだけ。FUSE のスレッドとテストの current_thread では今までどおり)。timeout はメタデータの往復を 30 秒にし、中身の転送は大きさから決める | 呼び出し側は 246 か所あり、どれが gdrive に届くかは inode しだい。ブロックする側で印を付ければ、呼び出し側を 1 つも変えずに、詰まった Drive がランタイムのワーカーを占めなくなる。転送まで 30 秒で切ると、大きいファイルが落ちる |
| 28 | 段 14 のターンコントローラと同時に、状態と副作用ごとにフックへ分ける | 描画だけの部分 (ツールの記録・提示されたファイル・添付・入力欄の添付) をコンポーネントに出す。状態はそのまま親に置く | 状態の芯は段 14 で既に出た。残りの行の大半は props だけで描ける描画で、出しても振る舞いが変わらない。状態を割ると、親子の往復が増えるだけになりやすい (PhotoExplorer で分かったこと。remaining.md 28) |
| W-1・W-24 | 規模 L の設計の変更 | 先に測る。数字が小さければ、数字を書いて閉じる | どちらも「問い合わせが多い」という指摘で、困った実測が無い。W-1 の inode のキャッシュは、書き込みの経路のどれかが無効化を漏らすと古い ACL を返す (権限の穴になる) |
| SPA の CSP (spa-csp の計画の決めること) | HTML / TSX のプレビューは、バックエンドが CSP 付きの URL から返す。MIDI の音色は自前で置く。X3D と EPUB は `srcdoc` の中のスクリプトを別ファイルにする | (1) スクリプトを動かすプレビュー (HTML の「スクリプトを実行」・TSX) は、`public/` の静的なページ 1 つを `src` で開き、文書を postMessage で渡す。そのページだけ Caddy が別の CSP (`sandbox` 付き) を付ける。(2) X3D も `public/` の静的なページにする (今の `srcdoc` の中身をファイルにしたもの)。(3) EPUB はリンクの橋渡しのスクリプトだけを別ファイルにする。(4) MIDI の音色は `<script>` で読まず、`fetch` して**データとして**読む (音色のファイルは JS のオブジェクトリテラルで、CORS は `*`) | (1) はバックエンドに文書を預ける API が要らない。開く側と同じオリジンでも、`sandbox` と送り手の確かめ (`event.origin` と `event.source`) で、アプリのクッキーや DOM には届かない。(2) `srcdoc` は親の CSP を受け継ぐので、`'self'` の解決がブラウザごとに違う心配 (調査の「読めなかったこと」) が、ファイルなら無い。(4) 自前で置くと数百 MB の音色を配布に足すことになり、外のスクリプトをアプリのオリジンで走らせること自体も無くなる (サプライチェーンの穴でもあった) |
| E で見つけた STEP (`occt-import-js` が `new Function` を使い、SPA の CSP で止まる) | (なかった。CSP の確認で STEP を開いていなかった) | STEP の読み込み (occt) を専用の Web Worker に移し、Caddy はその worker のスクリプト (`/assets/stepImport.worker-*`) にだけ `'unsafe-eval'` を足した CSP を付ける | worker には、そのスクリプトの応答に付いた CSP が効く (ページの CSP ではない。Chrome で確かめた)。アプリのページは `script-src 'self'` のまま、eval は DOM もクッキーも無い worker の中に閉じる。大きい STEP のメッシュ化がページのスレッドを止めなくなるのも得。ページ全体に `'unsafe-eval'` を足すのは CSP の意味を無くす。occt を `-sDYNAMIC_EXECUTION=0` で作り直すのは、上流のビルド環境が要る |

## 段

### 段 B の残り (小さく独立したもの)

- [x] ✅ **17** (M) フロントの推移依存の脆弱性。直接依存 (dompurify・smol-toml・uuid・monaco-editor) を上げ、推移は `pnpm.overrides` で同じメジャーの直った版に上げる。直った版が無いもの・メジャーを上げないと直らないものは、ブラウザのバンドルに入るかを確かめて理由を書く。Monaco・Excalidraw・楽譜・torrent のビューアを開いて確かめる。CI の `continue-on-error` は 0 件にできたときだけ外す。 **→ 2026-10-05**: 67 件 → 2 件 (high 1 は修正版が無くブラウザに届かない `ip`、low 1 は Monaco 0.57 が固定する npm の dompurify 3.4.15 で、動くのは同梱のコピー)。`ip` だけ `pnpm.auditConfig.ignoreGhsas` で除外し、CI の pnpm audit を失敗扱いにした。Monaco 0.57 は `exports` が変わったので worker の import と y-monaco の別名を直した
- [x] ✅ **W-26** (S) 決めたことのとおり。CDP で、指の画面を真似たとき (`pointer: coarse`) に入れ子のスクロール領域の `offsetWidth - clientWidth` が 0 になり、マウスでは 6 のままであることを測る。 **→ 2026-10-05**: index.css の 6px のバーと viewers.css の `.vw-scroll` (10px) を `@media (pointer: fine)` に入れた。dev の実画面で、マウス: 素の領域 6・`.vw-scroll` 10・`.ui-oscroll` 0 / タッチ: どれも 0

### 段 C (測ってから決めるもの)

- [x] ✅ **W-22** (S) 決めたことのとおり。直す前 (170 回/分) と直した後のアイドルの writer の取得を、dev の `/system/stats` で測って並べる。期限切れの lease を返す処理が reader の確かめで飛ばされないことを単体テストで固定する。 **→ 2026-10-05**: アイドルの dev で 120 秒に 340 回 → 1 回。単体テスト 2 本 (writer を別の手が持ったままでも空の claim はすぐ返る / 別のキューの claim でも期限切れの lease は返る)
- [x] ✅ **8 の前半** (S) 決めたことのとおり。 **→ 2026-10-05**: setup.rs の約 30 個の既定値を `AppConfig::default()` から取り、ワーカーの 2 つの複製 (アイドルの猶予 30 秒・画像の最大画素数) も `common/config.rs` の定数にした。設定表と Web のフォームを突き合わせるテストを足した
- 8 の後半: 行わない (決めたことの理由)。remaining.md 8 は後半だけに縮める。
- 4: 使い捨ての dev が要る (前の計画の E-0 の延期のまま)。重い書き手 (写真の全再索引) を共有の dev では回せない。

### 段 D (設計の変更)

- [x] ✅ **W-4** (M) 決めたことのとおり。偽の Drive (段 12 のテストにある axum の偽物) で、current_thread のランタイムの中から呼んでも落ちないこと、マルチスレッドのランタイムで Drive が詰まっている間も別のタスクが進むことを確かめる。 **→ 2026-10-05**: そのとおり。ワーカー 1 本のランタイムで、Drive が 1.5 秒かかる間も 50 ms のタイマーが間に合う (直す前は、デバッグビルドの reqwest が非同期の文脈の中で panic する)。current_thread・spawn_blocking・ランタイムの外では、その場で走る
- [x] ✅ **28** (M) 決めたことのとおり。3,000 行を下回ることと、チャットの画面 (ツールの記録・提示ファイル・添付) を CDP の台本 (SSE を遅延再生) で撮って前後で同じことを確かめる。 **→ 2026-10-05**: 4,092 → 2,811 行。`ToolTraceView.tsx` (思考・todo も)・`PresentedFiles.tsx`・`MessageAttachments.tsx`・`ComposerAttachments.tsx` に出した。保存済みの会話を /api の模擬で開き、3 つの状態 (閉じた・全部開いた・入力欄に添付 7 件) を 1440px と 390px で撮って、前後の DOM が一致した
- [x] ✅ **W-24** (S) 1 件の `FileCreated` で受け手が払う `get_inode` を測る。小さければ閉じる。 **→ 2026-10-05**: `get_inode` 15.7 µs・`get_path` 6.1 µs (release・10 万 inode)。受け手 7 本で約 0.12 ms なので閉じた
- [x] ✅ **W-1** (S) dev の FUSE で、自分で作って消す一時フォルダ (ファイル数百) の `ls -l` / `stat` を測る。小さければ閉じる。 **→ 2026-10-05**: `lstat` は TTL が切れた後 49〜79 µs、TTL の中 4 µs。キャッシュで削れるのは 3 分の 1 ほどで、認証ありでは非公開の inode が TTL 0 (PA-132) なので、危険と釣り合わない。閉じた (remaining.md の「問題ではないと判断したもの」に数字を残した)

### 段 E (実機での確認)

- [x] ✅ **35 の z-index** 共有の dev の無認証の画面を CDP で見る (読むだけ)。 **→ 2026-10-05**: 3 つとも重なりの順は設計どおり (390×844・タッチ)。モバイルの詳細シートに `.glass` の角丸と枠が残っていて四隅で下が透けていたので、シートでは外した
- [x] ✅ **35 の react-hooks** 同じく CDP で見る。 **→ 2026-10-05**: 24f5fc96 の 37 ファイルを全部、実際に開いて、直した振る舞い (ファイルを替えたときの状態の戻し・開き直したときの初期値・二重の取得や作り直しが無いこと) を動かして確かめた。`PrivateAppShell` ほか 9 ファイルは dev の実画面、残りの 28 ファイルは本番ビルド + /api の模擬 (サンプルは手で作った)。24f5fc96 が起こした不具合は 0 件。途中で別の 4 件 (下の E-1〜E-4) を見つけた
- [x] ✅ **35 の共有リンクの 11 ビューアと `.ipynb`** /api を CDP で模擬して、共有のページで開く (共有を作らない)。 **→ 2026-10-05**: 本番ビルドで全部開いた (dds・sqlite はサーバー側の部分を模擬していないので、共有の URL への問い合わせまで)。16 ビットの PSD が開けない不具合を見つけ、サーバーの画像に切り替えるようにした
- [x] ✅ **7-1 X3D** SPA の CSP の X3D の作り直しと一緒に、同じフォルダのテクスチャが出て、外の URL は出ないことを確かめる。 **→ 2026-10-05**: 本番ビルドで、同じフォルダの `tex.png` は相対パスの API (`files/<uuid>/relative?path=tex.png`) で読まれて埋め込まれ、`http://example.com/ext.png` への要求は 0 件。シーンは描かれた (canvas あり)
- 35 の react-hooks の確認の途中で見つけたもの (どれも 24f5fc96 が起こしたものではない):
  - [x] ✅ **E-1 STEP** `.stp` / `.step` を開くと、本番の CSP の下で「`'unsafe-eval'` が無い」で失敗する (段 H で入った)。上の「決めたこと」の直し方で、occt を worker に移す。本番ビルドを本番と同じヘッダで返して、cone・cube が描かれ、ページに CSP の違反が出ないことを確かめる。 **→ 2026-10-05**: `stepImport.worker.ts` + `stepImport.ts`。本番ビルドで cone (1,012 頂点・1,318 面)・cube (24・12) が CSP 無しのときと同じに描かれ、壊れたファイルはエラーを出す。違反・例外 0。worker は使い終わって 1 分で消え (65 秒後に 0 本)、次のファイルで作り直される。名前と Caddy の規則は `stepImportWorker.test.ts` で結んだ
  - [x] ✅ **E-2 Utaformatix** 詳細の「その他のオプション」から「Utaformatix で変換」を選ぶと、ダイアログを閉じた後もメニューが開いたまま残る (ほかの項目はメニューを閉じてから開く)。同じようにメニューを閉じる。 **→ 2026-10-05**: 閉じた後にメニューの行が無いこと、開き直すと既定の `.vsqx` に戻ることを本番ビルドで確かめた
  - [x] ✅ **E-3 Ammo の読み込み** `initAmmo` は `window.Ammo` があれば済んだとみなすが、スクリプトが実行されてから wasm の初期化が終わるまでの間は工場関数が入っている。その間に次の MMD を開くと `Ammo.btDefaultCollisionConfiguration is not a constructor`、スクリプトの読み込み中なら 2 本目のスクリプトを足す。`DjvuPreview` の `loadDjvu` と同じく、モジュールに 1 つの Promise で読む。 **→ 2026-10-05**: `loadAmmo`。ammo の wasm を 4 秒止めている間に次のモデルへ移ると、wasm が届いた後に物理演算 ON で描かれ、スクリプトは 1 本、例外 0 (実 GPU で)。この間 `window.Ammo` はバインディングだけ揃ったモジュールで、「あるか」では見分けられないことも確かめた
  - [x] ✅ **E-4 ホイール** `GerberViewer`・`DxfPreview`・`GeoMapPreview` は React の `onWheel` の中で `preventDefault()` を呼ぶが、React はホイールを passive で付けるので効かず、1 回ごとにコンソールに「Unable to preventDefault inside passive event listener」が出る (ズーム自体は動く。ページの拡大は App.tsx が別に止めている)。passive でないリスナーにする。 **→ 2026-10-05**: フックは作らず、`NiftiPreview` などと同じ書き方 (`useEffectEvent` + 要素への `{ passive: false }`) にした。3 つともホイールで表示が変わり、警告は 0 (直す前の Gerber は 1 回ごとに出ていた)
- 5-5・5-8・8-4・ミラー同期: デプロイ、Collabora での長い編集、再セットアップ、2 つのプールが要る。共有の dev ではできないので残す (ユーザーの作業か、使い捨ての環境)。

### 段 H (SPA の CSP)

[spa-csp-2026-10-05.md](spa-csp-2026-10-05.md) の段 1〜5 を、上の「決めたこと」の直し方でやる。進捗はそちらで追う。 **→ 2026-10-05**: 段 1〜5 を済ませ、計画と調査を done に移した。本番ビルドを本番と同じヘッダで返して、CSP の違反が出ないこと (HTML のプレビューの文書自身の CSP が外への通信を止めたものだけ。それは意図どおり) を確かめた

### そのほか

- [x] ✅ **W-27** (S) 暗号化された ZIP は一覧ごと失敗する。 **→ 2026-10-05**: 一覧と ROM の判定は `by_index_raw` で中央ディレクトリから読み、暗号化されたエントリには `encrypted: true` を付けて返す (アーカイブのビューアは鍵のアイコンを出す)。暗号化された ROM はエミュレータに渡す候補にしない。取り出しは 422「パスワードが要る」。Gerber の判定と、Office 文書のテキスト抽出の部品名も `file_names()` で読む (前は暗号化された部品を黙って飛ばしていた)。ZipCrypto の ZIP で単体テスト 3 本
- [x] ✅ **W-21** 閉じる (残りを任せていた PA-28 が済んだ)。 **→ 2026-10-05**: remaining.md から消した
- [x] ✅ **37** (S) フロントのテストを 1 回回す前後で `/tmp/*/ssr` を数え、作っているランナーの一時ディレクトリを直す。 **→ 2026-10-05**: vitest 5.0.0 の不具合 (本体の一時ディレクトリを消さない)。5.0.3 で直っていたので上げた (1 回 249 → 250 だったのが、2 回で 249 → 249)。溜まった 249 個は消していない (分類器が拒否した。ユーザーの判断)

### ユーザーの作業が要るもの

- **PA-303**: 分類器が拒否した。承認があれば、`sssd-config/` と `authentik-config/` を消し、README・setup.md・architecture.md の参照を直し、生成する sssd.conf の `ldap_tls_reqcert` を `demand` にする (既定はループバックの平文なので効かないが、TLS の URI に変えたときに証明書を確かめる)。
- **W-19**: `sudo mv apps/backend-rs/branding.__root_backup <作業ツリーの外>`。
- **使い捨ての dev** (4・8-4・ミラー同期): ホストのディスクの空き。

## 検証

前の計画と同じ (Rust は `rag-system-dev` で `cargo test --lib`・clippy・release ビルド・再起動。フロントは eslint・tsc をホスト、vitest をコンテナ。画面は /api/* を CDP で模擬)。共有の dev にはリクエストで書き込まない。

## 進捗

| 項目 | 内容 | 状態 |
| --- | --- | --- |
| W-27 | 暗号化された ZIP | ✅ 2026-10-05 |
| W-21 | 閉じる | ✅ 2026-10-05 |
| W-22 | 空の claim で writer を取らない | ✅ 2026-10-05 |
| 8 前半 | 既定値を 1 か所に | ✅ 2026-10-05 |
| W-4 | gdrive を block_in_place に | ✅ 2026-10-05 |
| 17 | フロントの依存の脆弱性 | ✅ 2026-10-05 |
| W-26 | 入れ子のスクロールバー | ✅ 2026-10-05 |
| 37 | /tmp の ssr | ✅ 2026-10-05 |
| W-24 | 測って閉じた | ✅ 2026-10-05 |
| W-1 | 測って閉じた | ✅ 2026-10-05 |
| 28 | AIChat.tsx の描画を出す | ✅ 2026-10-05 |
| H | SPA の CSP (spa-csp-2026-10-05.md) | ✅ 2026-10-05 |
| E | 35・7-1 の確認 | ✅ 2026-10-05 |
| E-1 | STEP を worker へ (CSP) | ✅ 2026-10-05 |
| E-2 | Utaformatix のメニュー | ✅ 2026-10-05 |
| E-3 | Ammo の読み込みを 1 つに | ✅ 2026-10-05 |
| E-4 | ホイールを passive でなく | ✅ 2026-10-05 |
| 8 後半・4・5-5・5-8・8-4・ミラー・PA-303・W-19 | 行わない / ユーザーの作業 | — |
