# 利用者の操作が要るもの (2026-11-24)

open の調査と方針をすべて `done/` に移したとき (`open-docs-cleanup-2026-11-24.md`)、**利用者にしかできない操作**
(実機・人の目と耳・秘密・ほかの機械・利用者の判断で待っているもの) だけをここに集めた。ほかはすべて済んだか、
行わないと決めた。各行の出どころは右の文書 (`done/`)。済んだら ✅ を付け、全部済んだら `done/` へ移す。

## dev の実画面と本物のモデル (dev はログインが要る)

| # | 操作 | 出どころ | 状態 |
| --- | --- | --- | --- |
| U1 | 索引済みのファイルについて質問を 1 つ送る。答えに出典が出て、押すとそのファイルが開くか。送ったら、DB の `ai_chat_messages.sources` を数える (Claude が読み取りでできる) | `chat-answer-sources-remaining-2026-11-24.md` | |
| U2 | テキストを 1 つ保存し直し、PDF と短い録画を 1 つずつ同じ名前で置き直してから、それに当たる質問をする。出典に「行目」「ページ」「時刻」が出て、その位置で開くか | 同じ | |
| U3 | 会話の共有の通し: `/chat/<id>` の再読み込み・戻る/進む・ログアウト中に開く。共有リンクをログインしていない窓で開く (パスワード・期限) | `chat-share-link-remaining-2026-11-22.md` | |
| U4 | 問いのカード: Anthropic の行で、問い → カードで答える → 続きのターンが 400 で落ちないか。音声会話で、問いで終わったターンが問いを読み上げ、次の発話が答えになるか | `chat-ask-user-remaining-2026-10-29.md` | |
| U5 | デザインの残り: コメントと版・デザインシステム・印刷を本物のモデルで | `chat-design-memory-schedule-2026-11-23.md` | |
| U6 | チャットの実機: 録音や画像の添付・Web 検索・MCP のカード・設定画面・画像と音楽の生成。iOS・タッチ・Firefox・Safari での表示 | `ai-router-remaining-2026-11-02.md`・`ai-chat-leftovers-2026-11-20.md` (LC-1・LC-9) | |
| U7 | 解体前との見た目の比べ (`ConfirmDialog` の幅・`ErrorBoundary`) を人の目で | `cleanup-and-dev-redeploy-leftovers-2026-11-15.md` (C1) | |
| U14 | チャットの会話のファイルのうち、楽譜 (`.abc`) とジョブの出力 (画像・音声) が RAG のビューアで開くか (生成が要る。添付・`run_code` の出力・共有リンクは 11-24 に dev で確かめた) | `chat-attachment-viewer-2026-11-24.md` | |
| U18 | 定期実行の作成・編集のダイアログを iPhone の Chrome で開き、時刻・日時の欄がはみ出さないか (WebKit の描き方は e2e で再現できない) | `schedule-edit-model-phone-2026-11-29.md` (6) | |
| U19 | 定期実行の予定を 1 つ流す: 読む・検索はカードなしで進み、許可したフォルダの外への書き込みはカードで止まり、一覧の前回の行に「確認待ちの操作が N 件」と出るか | `schedule-unattended-access-2026-11-28.md` (6) | |
| U20 | 答えが終わったあと、入力欄に次の入力の候補が薄く出て、Tab (指の画面はチップ) で入るか | `chat-input-suggestion-2026-11-28.md` (7) | |
| U21 | `yt_dlp_download` で 256 MiB を超える動画を頼み、会話に出て再生できるか (前は 291 MB の動画が会話に入らなかった) | `chat-large-tool-files-2026-11-25.md` (7) | |
| U22 | .glb を dev の画面で開く: チャットで 3D を作った `generated-1.glb` を会話の中で開く、エクスプローラの `AK-47.glb`・`p230.glb` を開く。どちらも 3D で見えるか (会話のファイルの形は 12-01 に実物の Chromium で確かめた) | `glb-detached-asset-url-2026-12-01.md` (G4) | |
| U23 | dev のチャットで Qwen にデザインを作らせ・直させる (dev の backend を 12-01 の版にしてから): `design_create`・`design_update` の結果に絵が付き、モデルが `browser_preview_html` を呼ばずに直すか。会話のブラウザの欄が置き換わらないか。`chat:<id>` の画像を使うデザインで、絵に画像が入っているか (実物の Chromium と dev の画面での描画は 12-01 に試験で確かめた) | `design-capture-for-model-2026-12-01.md` (D7) | |
| U24 | dev か demo のチャットで画像を 1 枚添付し「背景を消して」と頼む: モデルが `image_remove_background` を呼び、背景が透明な PNG (`<名前>-nobg.png`) が会話に出て、透明な所が抜けて見えるか。`output: mask` も 1 度 | `chat-background-removal-2026-12-01.md` (C7) | |
| U25 | 新しいコンテナ `rag-system-lan` (`http://192.168.1.62:28100`) にログインできるようにする方法を決めて、整える。**事実** (12-02 00:55、このホストから): 192.168.1.62 は 80 (404)・443 (400) には答えるが、28100・29100 は connection refused (転送がまだ無いか、内側からの折り返しが無い)。コンテナ自身は 192.168.5.3:28100 (200)・:29100 (302) で動いている。バックエンドは OIDC の発見を公開の URL `http://192.168.1.62:29100` で行うので、内側から届かないと `/api/auth/login` が 500。**候補**: (a) ルーターで 28100・29100 を 192.168.5.3 の同じポートへ転送し、このホストの内側からも届くようにする (ヘアピン NAT)。コードも設定も変えない。(b) バックエンドに、発見とトークンの交換だけを内向きの URL で行う設定を足す (製品の変更。Authentik の答える issuer と合わせる工夫が要る)。(c) コンテナの中で 192.168.1.62:29100 を Authentik へ DNAT する (回避。Claude は当てない)。整ったら、ブラウザで開いて `akadmin` (パスワードは `rag-lan.secrets.env` の `AUTHENTIK_BOOTSTRAP_PASSWORD`) で入れるか | `chat-background-removal-2026-12-01.md` (C6) | |
| U26 | 写真の背景を消すジョブ (#30): dev の backend を 12-04 の版にしてから、エクスプローラーで写真を選び、詳細の ⋮ の「背景を削除」と、写真のビューアの消しゴムのボタンを 1 度ずつ押す。ジョブの欄に進み具合が出て、元の隣に `<名前>-nobg.png` ができ、透明な所が抜けて見えるか | `github-issues-ai-router-2026-12-04.md` (prs) | |
| U27 | 画像生成の入力画像 (#25): (a) ai-router-dev を v0.11.0 以降にする (b) 別の機械の画像のエンジン (`image-gen` の行) を、約束の `image_input: true` と multipart の `generate` (`options`・`image`・`strength`) に対応させる (エンジンは運用する人のもの。AI-Router の `img2img-2026-12-04.md`) (c) チャットに画像を添付し「この画像を水彩画風に」と頼んで、`generate_image` に `image` が渡り、元の画像に沿った絵ができるか。対応する前は、道具が「画像を元に作れない」と答え、モデルがそれを利用者に伝えるか | `github-issues-ai-router-2026-12-04.md` (prs)・Issue #25 |(a) ✅ 2026-12-05 ai-router-dev を v0.11.0 にした (利用者「処理の状態に関わらず最新にしていい」)。(b)(c) が残る |
| U28 | 会話ごとの場所 (#28): dev・demo の DB の `ai_chat_sessions` を組み直し (列 `writable_places` が増えた。Claude ができる)、backend を 12-04 の版にしてから、dev の実画面で会話を 1 つ開き、入力欄の「場所」のチップから場所を 1 つ選ぶ。許可を求めるモードのまま、その場所の中へのファイルの作成がカードなしで進み (`auto_approved=places`)、場所の外への書き込みと MCP・Web 検索などはカードで止まるか。管理者の設定「AI-Router のモデルの読み取りを確認する」(#24-1) を切ると、読み取りのカードが出なくなるか | `github-issues-chat-access-2026-12-04.md` (prs)・Issue #28 |2026-12-05 dev の DB の組み直しと backend の更新は済んだ (`ai_chat_sessions` 372 行のまま)。dev の実画面の確かめが残る。demo はまだ |
| U29 | エクスプローラーのサイズの食い違い (#19): 12-04 の版の画面で `/Samples/Media` を開き、サイズの列が Image.jpg 7.0 MB・Video.mp4 7.49 MB・Music.mp3 2.58 MB か。違う値が出たら、URL とサイズの列が写った画面の写しを Issue #19 に貼る (demo の DB の値は正しく、コードからは再現できなかった)。正しければ #19 を閉じる | `github-issues-19-30-2026-12-04.md` (1)・Issue #19 | |
| U30 | Collabora のようこそ画面 (#24-5) をどうするか決める。この CODE の版には `welcome` の設定が無い。消せるのは `home_mode.enable=true` だけで、同時の接続が 20・開ける文書が 10 までになる。(a) 今のまま (1 つの版につきブラウザで 1 度出る) (b) `home_mode` を付ける。ツールバーの見出しの名前の重なりは Collabora の表示 | `github-issues-19-30-2026-12-04.md` (10)・`github-issues-chat-display-2026-12-04.md` (prs) | ✅ 2026-12-04 利用者「今のままでいい」。(a) に決めた。`home_mode` は付けない |
| U31 | チャットの共有の窓 (#26): dev の実画面で会話のヘッダーの「共有」を押し、窓が崩れていないか (「リンクを作成」のボタンが縮まない・期限の選択が並ぶ)。狭い幅でボタンの文字が隠れるか | `github-issues-19-30-2026-12-04.md` (16)・`github-issues-chat-tools-2026-12-04.md` (prs) | |
| U32 | 表計算を AI と編集する (ClaudeSheet): dev の実画面で xlsx を 1 つ Office で開き、横のチャットで「A 列の合計を最後の行に式で入れて、見出しを太字に」などと頼む。カードが出て、許すと開いている画面にその場で入るか。編集者の一覧に「AI (自分の名前)」が出るか。保存したファイルを開き直しても残るか。画面の「元に戻す」では AI の直しが戻らないこと (戻すのは写し) を受け入れられるか | `claude-sheet-collabora-2026-12-05.md` (prs)・`claude-sheet-collabora-2026-12-04.md` (plan) | |
| U33 | 新しいプレビュー (12-05 の 21 束、約 70 のビューア) を dev の画面で人の目で見る (エラーにならず描けるかの機械の確かめは `preview-format-candidates-remaining-2026-12-05.md` の R7 で Claude がする)。特に描画の見た目を確かめていないもの: Gaussian Splatting のシェーダ・WMF/EMF・XPS・Graphviz の図 (Nuke・SBML・SPICE)・3D (MQO ほか・ロボット・線維束・ボクセル・BSP)・譜面の canvas・家系図とダイヤグラム・盤上のゲーム。ライトとダークの両方で読めるか、大きいファイルで固まらないか | `preview-format-candidates-2026-12-05.md` (plan の表) | |
| U34 | 自作の見本でしか確かめていない形式を、本物のファイルで開く。一覧は plan の表の「見本」の欄 (自作のみ・見本なし)。主なもの: ISHNE・MAG/MAKI/Pi・KIF・SGF・GIB・ARFF・MessagePack・SCF・HGT・UBX・JaCoCo・TRX・TAP・ACO・.ctb・ANSEL の GEDCOM・VP3・SAZ・Premiere・Ableton のクリップ・Excellon・UF2・DTB・.kar・.cdg・.spz・XMind・XPS・Wwise・HCA・ディスクイメージ・VPK・NBT 12-07 の分 (各 prs の「確かめていないもの」): 本物の HCA・圧縮の `.gig`・hus/vip/goo・CTB の暗号・ksplat・Rigol DS1000D と DS1054Z (縦のオフセットは近似。CSV と比べる)・CHD・大きな ESD・SVGA 1.x・画像入りの dotLottie・NDPI・NWB/Imaris・`.eap`・パスワード付きの Access・MFF・RocksDB・LevelDB・OpenFOAM・MIRAX・odex/vdex・Perfetto・perf.data・uasset ほか Q14 のゲームの形式 | 同じ・`preview-format-candidates-r3-2026-12-05.md` (plan、12-07 の prs 5 つ) | |
| U35 | PKCS#12 (.p12/.pfx) を HTTPS の環境 (demo か本番) でパスワードを入れて開き、中の証明書が出るか (`crypto.subtle` が要るので平文 HTTP の dev では復号できない) | 同じ (P17) | |
| U36 | ACE (`.ace` `.cba`) をどうするか決める: (a) 純 Rust の `unarc-rs` (MIT/Apache、30 形式を束ね、依存が約 20 で lock の版と食い違う) をパーサの子の中だけに入れる (b) その ACE の部分 (MIT/Apache) を出典つきで写す (~1700 行) (c) 行わない。今の `ace` は archive の kind にあるのにサーバーに読み手が無く「未対応」と出る | `preview-format-candidates-remaining-2026-12-05.md` (R10)・prs `preview-format-candidates-r10-2026-12-05.md` | |
| U38 | 12-07 のプレビューのうちサーバーが要るものを dev の実画面で (12-07 に dev・demo・lan を `dd5429ff` にした。demo の `Samples/形式の見本/` に見本がある): (a) カメラ RAW 15 種 (`.pef` `.srw` `.rwl` `.3fr` `.fff` `.iiq` `.mrw` `.erf` `.kdc` `.dcr` `.mef` `.mos` `.nrw` `.sr2` `.srf`) のサムネイルと写真の派生。**既存の RAW (`.cr2` `.nef` `.arw` `.dng` ほか) も**: ImageMagick 7.1.2-18 が RAW を `/dev/fd/N` から読めず、全部を作業場所の写しで読む形に変えた (b) WPS Office (`.wps` `.et` `.dps` ほか) と Works の `.wps` が Collabora で開くか (c) アーカイブの一覧: Q15 の形式 (shar・hqx・arc・zoo・arj・sit・msi・pkg・pst ほか)・StuffIt の方式 3/13 と SIT5・ANSI の PST・ディスクイメージ (SquashFS・ext・FAT・UDF・CHD・DMG・APFS・NTFS・WIM ほか)。一覧が出て、中のファイルを押すとプレビューが開くか (d) フォルダの形式 (UFO・File Geodatabase・Agilent の `.d`・dSYM・sparsebundle・OpenFOAM の `.foam`・MIRAX・Olympus の `.oif`) をエクスプローラで開くと、中に入らずに専用のビューアが開き、「フォルダとして開く」で戻れるか。`.d` や `.gdb` の**ファイル**は今までどおりテキストで開くか | `preview-format-candidates-v1b-v2a-w1-2026-12-07.md`・`preview-format-candidates-s1-2026-12-07.md`・`preview-format-candidates-folders-2026-12-07.md`・`preview-format-candidates-q15-2026-12-05.md` (prs)・`preview-format-candidates-r3-2026-12-05.md` (plan の Q15・S1) | |
| U39 | PostScript (`.ps` `.eps`) をどうするか決める。ImageMagick は Ghostscript を動かして読むので、SR-29 でその coder を閉じている (フォルダに置いたファイルで backend が Ghostscript を動かすため)。(a) 今のまま (未対応。テキストで開く) (b) Ghostscript (AGPL) を変換用の利用者の中だけで動かす (SR-29 の判断を変える) (c) 別の道を調べる | `preview-format-candidates-r3-2026-12-05.md` (plan の S1)・`security-review-2026-10-06.md` (SR-29) | |
| U40 | 条件の付くライセンスの依存と、実現できない見立ての行 (記号 X) を行うか決める。依存: verovio (LGPL-3.0、MEI)・openscad-wasm (GPL-2.0)・webmscore (GPL、MuseScore)・Spine (Spine Runtimes License)・bpmn-js/dmn-js/cmmn-js (ロゴを残す条件)・pikchr-wasm (ライセンスの記載なし)・SID/YM ほかのレトロ音源 (GPL が多い)・LibreDWG (GPL)・LilyPond (GPL、サーバーで)・flif/bpg の復号器。X の行は research `preview-format-candidates-r3-triage-2026-12-05.md` の表。12-07 の数え直しで、一覧の 1246 の拡張子のうち専用のビューアがあるのは 1007、汎用の経路だけ 96、無し 143 | `preview-format-candidates-remaining-2026-12-05.md` (R1・R3)・`preview-format-candidates-r3-2026-12-05.md` (plan) | |
| U42 | プレビューの残りの 2 つを決める: (a) LEGO の部品の形を描くか。LDraw の部品の図書館 (CC BY 2.0、表示の条件つき、展開して数百 MB) を Release の資産にして同梱すれば、今の色付きの箱を本物の部品の形にできる。入れなければ今のまま (部品の表・段・置き場所の箱) (b) 天体の動画 ADV (`.adv`、IOTA) をやるか。公開の文書と見本が見つからず Tangra の C++ の実装しか無いので、見本を渡してもらえるなら書く。無ければ行わない | `preview-format-candidates-ser-lego-2026-12-07.md` (prs)・`preview-format-candidates-remaining-2026-12-07.md` (plan) | |
| U43 | 本番の形のインストール (demo・lan) で、画面のビルド中に `lxc exec` が切れる件の直し方を決める。ホストの空きが約 1 GB まで落ちると切れる (research `lxd-exec-drop-under-memory-pressure-2026-12-07.md`)。候補: (a) ホストのスワップを増やす (sudo が要る) (b) 使っていないコンテナ・プロセスを止める (`llama-server`・`engine`・別のセッションの Chrome などはこちらのものではない) (c) インストーラが画面と Rust のビルドを同時に走らせない、または画面のヒープの上限 (6 GiB) を下げる (インストーラの変更) (d) ホストのメモリを増やす。12-07 はもう一方のコンテナを止めて空きを作って通した | `dev-demo-lan-update-2026-12-07.md` (prs) | |
| U44 | デザインが開いたときから動くことを、ログインした dev のチャットで目で: モデルに動きのある作品 (タブ・スライド送り) を作らせ、右のデザイン領域で動いているか・幅の切り替え・わざとエラーを入れた版でエラーの帯と「AI に直してもらう」・「スクリプトを止める」で写しになりコメントと直接の編集ができるか。モデルの結果に「スクリプトを動かして撮った絵」とコンソールが付くか、`design_run_script` を呼ぶか。作品が利用者のブラウザから WebRTC で外へ出しうること (RS-28) は受け入れ済み | `design-scripts-run-2026-12-09.md` (prs・plan) | |
| U45 | ログインした dev のチャットで、P40 の遅い行に大きなデザインかファイルの書き出しを頼み、10 分を超える段が `upstream_error` で切れずに終わるか (AI-Router `v0.11.1` は流れる呼び出しを黙っている時間で区切る) | `chat-upstream-errors-2026-12-09.md` (prs・plan・research) | |
| U46 | 同じく dev で、待っている間の言葉を目で: 答えの途中で回線を切って戻すと「接続が切れました。つなぎ直しています (n/10)」が出て、答えが続きから描かれるか。行が一時的に失敗したときに「AI の応答が途切れました。やり直しています (n/10)」が出て、書きかけが重ならずに答えが出るか | `chat-upstream-errors-2026-12-09.md` (prs・plan・research) | |
| U47 | P40 (`100.123.138.72`) と V100 (`100.119.12.1`) の機械の、行の前の proxy のログを見られるようにする (このホストからは入れなかった: 前者は host key の確認、後者は鍵での入室を断られる)。7 日で `proxy error: Could not establish connection` 9 件・`failed to process mtmd chunk` 7 件・`decode() failed: speculative batch` 4 件があり、原因はその機械の側 | `chat-upstream-errors-2026-12-09.md` (prs・plan・research) | |
| U48 | 約 6.5 時間おきに 4 件ずつ `gemma4-e4b`・`gemma-4-e4b` へ届く `HTTP 400 Failed to load image or audio file` の呼び手が誰か教えてほしい。dev・demo・lan のチャットには対応する答えが無く、RAG-System のチャットではない | `chat-upstream-errors-2026-12-09.md` (prs・plan・research) | |
| U49 | V100 の機械の SyncStrata (`:8088`) が、絵を含む要求 (デザインの結果の絵の次の段) で `HTTP 400 the request is malformed (AttributeError: 'NoneType' object has no attribute 'stdin')` を返す件。中の例外なので、ログ (`~/.config/SyncStrata/run/server.out`) を見て直す必要がある。入るにはパスワードが要る。チャットはこれもやり直すようにしたが、毎回同じに落ちるなら 10 回やり直しても通らない | `chat-retry-not-triggered-2026-12-09.md` (research)・`chat-retry-all-errors-2026-12-09.md` (plan・prs) | |
| U50 | (次に dev の backend を入れたあと) dev のチャットでデザインを作らせ、`design_create` の呼び出しが書き終わる前から「デザインを作る… 呼び出しを書いています… N 行」と出て行数が増えるか。`read_file` などの短い呼び出しも一瞬カードが出てから実行のカードに替わるか (Issue #32) | `chat-tool-drafts-all-2026-12-11.md` (plan・prs) | |
| U51 | (Issue #33) dev のチャットで: (a) 広い窓でデザインを開くと ≡ のボタンが無く、見出しの左の切り替えで会話の一覧の列が出し入れできる (b) 1024px 以下では ≡ でアプリのサイドバーが開く (c) 768px 以下では題名の札で一覧の引き出しが開く (d) 横向きの電話 (844×390 ほど) では札が出ず一覧は列のまま (e) 会話とデザインの場の間の隙間 (縦に積む 768px 以下も) の見た目 | `chat-sidebar-with-workspace-2026-12-11.md` (plan・prs) | |
| U52 | (Issue #34) dev で: 前の会話のシミュレーションが、開いたときはスクリプトの無い写しで、「動かす」を押してから動くか。`design_create` に動く図 (物理・アルゴリズム・グラフ) を作らせて動くか | `chat-simulation-tool-removed-2026-12-11.md` (plan・prs) | |
| U53 | (Issue #36) dev をインストーラで入れ直したあと (Caddy の段が要る: 枠の方針はヘッダーとページの meta の両方): CDN のライブラリ (Chart.js など) を読む HTML が、デザインの場・エクスプローラーの HTML のプレビュー・モデルが見るデザインの絵・`browser_preview_html` で動くか。あわせて、この既定を切る設定が要るか決める (今は無い。受け入れた危うさは prs に書いた) | `html-external-scripts-2026-12-11.md` (plan・prs) | |
| U54 | (Issue #35) dev で: xlsx を会話に添付し、`sheet_read` にその `chat:<id>` を渡して値と式が返るか。`sheet_edit` で新しい `chat:<id>` が会話に出て、元のファイルは変わらないか。同じターンで新しい id をもう一度読み・直せるか | `sheet-tools-chat-files-2026-12-11.md` (plan・prs) | |
| U55 | (Issue #37) dev で 1 万〜10 万項目のフォルダを一覧と格子の両方で開き: 行がフォルダの大きさより先に出て、大きさが後から埋まるか。スクロールと矢印のキーが滑らかか。検索が打つのに付いてくるか。タブに戻ったときに「…」がちらつかないか | `explorer-huge-folders-2026-12-11.md` (plan・prs) | |
| U56 | (Issue #39) dev で: `Kaldi.pptx` などを会話に添付し「デザインで開く」を押して、どの頁にも背景が出て文字を直せるか・PPTX と PDF の書き出しが通り、PPTX が背景の絵の上の文字の枠になるか。チャットで「この PPTX の 3 枚目の題を変えて」と頼み、`design_import` → `design_update` と進むか。頁番号・日付のフィールドが絵と HTML で 2 重に出ないか | `pptx-into-design-2026-12-11.md` (plan・prs) | |
| U57 | (Issue #38) dev のチャットで Gemma4-E4B と Qwen の行それぞれに: SPA のメニューを開いて項目を押す・フォームを埋めて送る (`browser_fill_form` は `tool_search` で読む行だけ)・confirm のダイアログを出させ `browser_handoff` を頼まれる・ファイルの入力に会話のファイルを渡す (毎回カードが出て「常に許可」が無い)。カードに要素の役と名前が出るか | `browser-tools-vs-playwright-mcp-2026-12-11.md` (plan・prs) | |

## 声・音楽 (マイク・耳・ほかの機械)

| # | 操作 | 出どころ | 状態 |
| --- | --- | --- | --- |
| U8 | 通話: AI-Router の `--mock` の haru-server で、順番待ち → 通話 → 終了 → 会話に答えが残るか。マイクの許可・echoCancellation (Chrome・Firefox)・スマホ。本物の haru-server で、無音 15 秒の終わり・長さの上限・`busy` の言葉 | `voice-call-dialogue-remaining-2026-11-21.md` (7b・7c) | |
| U9 | 曲の長さ: ai-router-dev を v0.7.1 に (向こうの作業ツリーの別のセッションの作業がコミットされてから)・YuE2-V100 に `dcfac3e4` を入れる・長い歌詞で 30 秒ほどを頼んで長さを測る | `music-duration-cap-remaining-2026-11-22.md` (3〜5)・`yue2-music-backends-2026-10-29.md` (B0・B11) | |
| U10 | FM 音源を耳で聴く (F13)。決めてほしいもの: 画面の細部とキーの離し (M3)・MGSDRV の版 (M5)。実物の `.syx` を渡してもらう (M9) | `fm-music-viewer-remaining-2026-11-15.md` | |
| U17 | TRELLIS.2 (`generate_3d_hq`): ai-router-dev は 11-30 に v0.9.0 の後の HEAD になった。V100 の機械の TRELLIS.2 のエンジンを `trellis2` の行として足す (向こうの #22 の T7 のあと)。会話で画像 1 枚から `generate_3d_hq` を頼み、進み具合に段と割合が出て、テクスチャ付きの glb が会話のファイルにできるか。`generate_3d` (TripoSR) が `triposr` の行へ行くか | `github-issues-12-18-2026-11-30.md` (B7)・Issue #18 | |
| U41 | 12-07 の音のプレビューを耳で: HCA (本物の `.hca`、ACB/AWB の中も。自作の合成でしか確かめていない)・Wwise の `.wem` (組み直した Ogg Vorbis)・`.gig` の再生と鍵盤 (ベロシティで音が変わるか、ループが押している間伸びるか)。おかしければ見本を渡してもらう | `preview-format-candidates-v1b-v2a-w1-2026-12-07.md` (prs)・`preview-format-candidates-r3-2026-12-05.md` (plan の V1) | |

## GitHub と秘密

| # | 操作 | 出どころ | 状態 |
| --- | --- | --- | --- |
| U11 | Actions の秘密 `AI_ROUTER_ASSETS_TOKEN` (`sskrc/ai-router` の Contents: Read-only) を置き、課金を戻して CI を一度通す | `ai-router-switch-remaining-2026-11-07.md` (5b-4) | |
| U12 | 使わなくなった秘密 `UI_KIT_ASSETS_TOKEN` を消す | `cleanup-and-dev-redeploy-leftovers-2026-11-15.md`・`ai-chat-leftovers-2026-11-20.md` | |

## 頼まれたときに回すもの

| # | 操作 | 出どころ | 状態 |
| --- | --- | --- | --- |
| U13 | 安全の最終再点検 (V1)。利用者が頼むまで自動で起こさない決まり。観点は MCP の閉じ込め・確認のカードの経路・承認なしに GPU を動かせないこと | `ai-chat-leftovers-2026-11-20.md` (LC-11)・`security-leftovers-remaining-2026-10-31.md` (42 の「最後の点検」) | |

## 作業ツリーの掃除

| # | 操作 | 出どころ | 状態 |
| --- | --- | --- | --- |
| U14 | 使われていないディレクトリを消す (git の管理外・どこからも参照されない。自動モードでは止められた): `rm -rf vendor/ui-kit vendor/ai-chat-packages vendor/ai-chat-crates vendor/ai-chat-crates.stale-root-2026-11-15 vendor/ai-router-crates.stale-root-2026-11-21 apps/ui-kit` (リポジトリの直下で)。消したら Issue #1 を閉じる | `ui-kit-ai-chat-leftovers-2026-11-24.md` (prs)・Issue #1 | ✅ 2026-11-24 利用者が消し、ホストの利用者で消せなかった 3 つ (持ち主がホストの root とコンテナの画面の利用者) は dev コンテナの root で消した。`vendor/` には `ai-router-crates`・`ai-router-packages` だけが残る |
| U15 | 使われていない手元の残骸を消す (どれも git の管理外で、どこからも参照されない。自分が追跡していない物は消さない決まりなので残した): `rm -rf apps/ai-worker apps/e2e-kit apps/ai-types native-stack .web-assets-dist scripts/setup/__pycache__ .pytest_cache` (リポジトリの直下で。`native-stack/` は 6.5GB、11-07 に manifest を消した native の束の写し)。`deploy/support-services/searxng/core-config/` は持ち主がホストに無い uid なので dev コンテナの root で消す。`apps/ai-worker/*` の `.gitignore` の行は、消したあとで要らなくなる | `github-issues-2-13-2026-11-24.md` (A30)・Issue #12 | |
| U16 | Issue #2〜#11 の直しを dev の実画面で: (a) ファイルを読ませた会話で `browser_navigate` と `browser_preview_html` が確認のカードを出し、URL・HTML の名前が見えるか。プレビューの後のページが外の画像を読まず、次の navigate で普通に開くか (b) Office の文書が開いて編集・保存できるか (枠の `allow` を絞った) (c) v86 の円盤のプレビューが起動するか (d) ログの画面に新しい行が流れてくるか (e) チャットの画像・音声・動画の添付が吹き出しで見え・鳴るか、公開の会話の共有でも同じか | `github-issues-2-13-2026-11-24.md` (prs) | |
| U37 | **DuckDB と Typst のプレビューの付きものを配るか決める**: `apps/frontend-web/public/libs/duckdb/` (34MB) と `public/libs/typst/` (37MB) は git に入れず `.gitignore` にした。配るなら `scripts/assets-dist.py pack web-assets.manifest.json --tag <tag>` → `upload` → manifest をコミット (GitHub の Release に上げる。Claude がしてよいなら一言)。配らないなら、新しく取り出した木では両方のビューアが「部品が入っていません」と出す。あわせて、入れた依存のライセンスで条件の付くもの: h5wasm (NIST/HDF5 の BSD 型の独自の文面)・Typst のフォントの New Computer Modern (GUST Font License)・D2 の図の WASM の中の elk-go (EPL-2.0)・alphaTab の SoundFont (Sonivox) | `preview-format-candidates-d1-2026-12-05.md` (prs) | 未 |
