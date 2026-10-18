# 設計の監査の残り (2026-10-19)

[architecture-review-2026-10-10.md](../done/architecture-review-2026-10-10.md) の監査のうち、方針 [architecture-review-2026-10-16.md](../../plan/done/architecture-review-2026-10-16.md) の段が全部済んだ後 (2026-10-19) に残った項目。
方針はこの項目を直す段を持たなかったか、段の中で一部だけを直した (各項目の「過去の決定」に、直した部分と残した理由がある)。
ID (`AR-n`) は元の監査のまま。直したら本文から消し、要約はコミットメッセージに残す。この文書は調査なので、直し方は書いていない。

## 全体の構造

### AR-8 ストアの失敗が、型の付いたものも `Box<dyn Error>` に包まれて返る

- 分類: 一時しのぎ / 重さ: 低 / 確度: 確認済み
- 根拠: `Box<dyn Error + Send + Sync>` は 275 か所 (2026-10-18)。ストアとバックエンドは、型の付いた失敗 (`FsError` など) も包んで返し、受け手は downcast で見分ける (2 か所)。
- 影響: 受け手が型で分けられるのは、downcast を書いた所だけ。包まれた型を知らない受け手は、文言しか見られない。
- 過去の決定: 文言で分岐していた所は全部型にした。2026-10-17 に FUSE の EEXIST・写真の「消えた」・7z の見出し・HTTP の失敗の答え (`api::error::AppError`)・写真の子タスクの失敗の種類 (prs `architecture-review-foundation-2026-10-17.md`・`architecture-review-stage-results-2026-10-17.md`)、2026-10-18 にチャットのツールの失敗の「再試行しても無駄か」と保存先フォルダの言い換え (prs `architecture-review-tool-spec-2026-10-18.md`)。残るのは包み方だけで、方針の表に段は無い。

## HTTP API と認証

### AR-27 中継の表が Caddy と Vite の 2 つあり、検査は経路の先頭しか比べない

- 分類: 複数経路 / 重さ: 低 / 確度: 確認済み
- 根拠:
  - 中継の表が、Caddy の `CADDY_PROXY_ROUTES` (async-setup.sh) と Vite の `server.proxy` (vite.config.ts) の 2 つある。
  - `scripts/check-proxy-routes.sh` が比べるのは、2 つの表の先頭部分の集合だけ。本文の上限・ヘッダの剥がし・ブロックするパスは比べない。
  - Vite の既定のバックエンドは 3000 で、`FS_API_PORT` に従わない (vite.config.ts)。
- 影響: 経路を 1 つ足すと 2 つの表を直し、Vite の側の挙動の違いは検査をすり抜ける。
- 過去の決定: PA-163。2026-10-17 に、`/api/fs` を `/api/v1/internal` に書き換える知識 (Caddy・Vite の rewrite、モバイルとフロントの注記、バックエンドが応答に埋める書き換え前のパス) は無くなった。バックエンドが `/api/fs` をそのまま受ける (prs `architecture-review-routers-2026-10-17.md`)。

### AR-28 dev の `/share` は Vite が答え、バックエンドが作る共有のページを通らない

- 分類: 一時しのぎ / 重さ: 低 / 確度: 確認済み
- 根拠: DEV_MODE の Caddy は `/share` を Vite へ送る。バックエンドが作る共有のページ (OGP の meta と CSP のヘッダ) は、ビルドしたフロントの index.html を読むので、ビルドの無い dev では通らない。
- 影響: 共有のページの HTML は本番の構成でしか確かめられない。
- 過去の決定: 2026-10-17 に、index.html の場所はセットアップが `FS_FRONTEND_SITE_DIR` で渡す形にし (相対パスを含む 5 つの候補と、`dist` のシンボリックリンクを消した)、CSP の正本を `deploy/content-security-policies.env` の 1 つにした (prs `architecture-review-share-page-2026-10-17.md`)。dev の Vite のページはインラインのスクリプトを要るので、アプリの CSP の下では動かない。

## 設定

### AR-37 設定の既定値が、AI ワーカー (Python) にも重ねて書かれている

- 分類: 破綻・複数経路 / 重さ: 中 / 確度: 確認済み
- 根拠:
  - Python の `os.getenv(名前, 既定)` のうち 17 件が、設定の表と同じ名前を読む。
  - `PHOTO_IMAGE_EMBEDDING_MODEL` は Python の 4 か所 (`ai_worker_common.py:64`、`face_worker.py:512,908` など) と Rust (`common/photo_embedding.rs`) で読む。
  - AI ワーカーは、バックエンドの worker-config の 5 つの値を、自分の `DEFAULT_REMOTE_CONFIG` の既定に重ねる。
- 影響: 既定値を変えるには Python の写しを探す必要がある。
- 過去の決定: 2026-10-17 に、バックエンドの読み方は `SettingsStore::current` の 1 つになり (読み手ごとの `unwrap_or` は無い)、Rust では 1 つの env を読むファイルは 1 つだけになった (番人 `each_variable_is_read_in_one_file`)。`FS_THUMBNAIL_FFMPEG_HWACCEL` の `auto` は `RAG_FFMPEG_HWACCEL` と同じ意味になった (prs `architecture-review-settings-2026-10-17.md`)。worker-config と AI ワーカーの設定の取り口は段 C7 で消す。

### AR-39 Qdrant の接続先を、いくつものモジュールがそれぞれ読む

- 分類: 複数経路 / 重さ: 低 / 確度: 確認済み
- 根拠: Qdrant の接続先 (`QDRANT_URL`・`QDRANT_API_KEY`・`RAG_COLLECTION_NAME`) を 4 か所が読み、末尾の `/` の扱いと既定値の持ち方が違う (`common/qdrant.rs`、`rag_index_worker/config.rs`、`status_payload.rs`・`service_health.rs`)。
- 影響: 読み方を 1 か所で直しても、ほかの読み手は古いまま残る。
- 過去の決定: 2026-10-17 に、ほかの env は読むファイルが 1 つになった (`common::deployment` ほか。番人 `each_variable_is_read_in_one_file` の名簿で、Qdrant の 3 つだけが段 L11 を待つ。prs `architecture-review-settings-2026-10-17.md`)。

## ジョブ基盤とワーカー

### AR-48 ダッシュボードの内部のキューの一覧に、rag_repath が無い

- 分類: 一時しのぎ / 重さ: 低 / 確度: 確認済み
- 根拠: ダッシュボードの内部のキューの一覧 (`Dashboard.tsx` の `INTERNAL_QUEUES`) に `rag_repath` が無く、モデルの段として「GPU 待ち」と出うる。
- 影響: キューの種類を 1 つ足すと、ダッシュボードの一覧を手で直す必要がある。
- 過去の決定: 2026-10-17 に、タスクの種類 (`TaskKind`)・段 (`Stage`)・キューの名前・payload を型にし、子タスクの結果も型 (`StageReport`、段ごとの `StageOutput`・`PhotoStageOutput`) にした。キューが自分で決めた失敗も、どの段のなぜの失敗かを持つ (prs `architecture-review-stage-results-2026-10-17.md`)。ダッシュボードは死活の方針の後に直す。

## AI・LLM

### AR-55 埋め込みのモデルの状態の表示が、別の決め方と DB の設定を残している

- 分類: 破綻・複数経路 / 重さ: 中 / 確度: 確認済み
- 根拠:
  - インデックス・検索・ベンチマークは、2026-10-16 から `common/embedding_native.rs` の `EmbeddingSettings::from_env` の 1 つで、モデルと llama.cpp の数値を決める (env `AI_EMBEDDING_NATIVE_MODEL` → 既定値)。
  - `/ai/status` (`ai_chat/status_payload.rs`) だけは、ローカルの GGUF → env → DB の `ai_embedding_model` → 既定値の自前の決め方と、既定値の文字列の写しを持つ。DB の `ai_embedding_model` (既定 `"BAAI/bge-m3"`) と env `AI_EMBEDDING_MODEL` は、これのためだけに残っている。
  - 「ローカルのファイルか HF の参照か」を決める判断がセットアップ (async-setup.sh) と `embedding_native.rs` (`-m` と `-hf` の選び分け) にある。
- 影響: 状態の画面に出るモデルの名前が、実際に使うものと違いうる。モデルを替えるとき (embeddinggemma2-vs-bge-m3-2026-10-08.md) に、状態の表示とセットアップを別に直す必要がある。
- 過去の決定: status_payload.rs は ai-liveness-polling-2026-10-16.md が作り直している最中なので、その後に `EmbeddingSettings` へ寄せ、DB の設定を消す (方針の段 Z12b)。

## フロントエンド

### AR-80 ビューアの選び方に、呼び手の状態が残っている

- 分類: 複数経路 / 重さ: 低 / 確度: 確認済み
- 根拠: 詳細の欄の「エミュレータで開く」が `forceEmulatorActive` をオーバーレイに渡し、ROM かもしれないファイルと zip をエミュレータで開かせる (`FileDetailsSidebar.tsx`)。ほかの判定 (登録表の `test`・`sniff`、メディアのページ、`.ts`、本文を読むか、振り分けの部品) は、段 W4 で登録表と `planPreviewBody` の 2 つにまとめた (prs `architecture-review-viewer-sniff-2026-10-18.md`)。
- 影響: エミュレータで開くかは、ファイルでなく開いた経路で決まる (AR-81 と同じ形)。
- 過去の決定: なし。

### AR-81 プレビューでできることが、ファイルではなく「開いた呼び手」の渡す props で決まる

- 分類: 複数経路・拡張性 / 重さ: 中 / 確度: 確認済み
- 根拠: `FullPreviewOverlayProps` は 33 個で、呼び手ごとの機能の和集合になっている (`FullPreviewOverlay.tsx:67-97`)。テキストの保存は呼び手の `onSave` (`useFullPreview.ts` の PUT) で、渡すのは FileExplorer だけ。AIChat や PhotoExplorer から同じテキストを開くと読み取り専用になる。顔の操作・MIDI の位置の受け渡し・エミュレータの強制なども、渡す呼び手でだけ動く。
- 影響: 同じファイルでも、どこから開いたかで編集できるかが変わる。呼び手を足すたびに、どの props を渡すかを手で選ぶ。
- 過去の決定: 保存そのものは登録 1 本にした (`usePreviewText` の `registerSaveHandler`。テキストの編集画面も呼び手の保存を登録する)。残るのは、テキストの保存を呼び手が持っていること。

### AR-82 ファイル形式の対応表が `FILE_KIND_EXTENSIONS` の外に 8 系統あり、バックエンドが公開する表も使っていない

- 分類: 拡張性・複数経路 / 重さ: 高 / 確度: 確認済み
- 根拠:
  1. (2026-10-18 に直した: アイコンは `fileIconRules.ts` の規則の表で、全部の種別に規則があることを試験が確かめる。prs `architecture-review-file-icons-2026-10-18.md`)
  2. (2026-10-16 に直した: Utaformatix の対応判定は `services/utaformatixFormats.ts` の入力の表 1 つになり、メニューとサービスが共有する)
  3. (2026-10-18 に直した: Utaformatix の形式の絵は `utaformatixIcon` の 1 つ)
  4. テキストエディタ: Monaco の言語の表 (`TextEditor.tsx` の `language`)。横のプレビューは段 W5 で表 (`editorPreviews.tsx`) にし、字幕は種別で引くようにした
  5. 動画: `isBrowserPlayableVideo` の MIME の表 (`fileUtils.ts:56-81`) と、`Registry.tsx:767` の 'video-native' の直書きの一覧
  6. 名指しの特例: `FullPreviewOverlay.tsx:680` (.mid)、`:698,1514` (.drawio)、`:877` (heic)、`:1114` (.zip)、`:1931,1935` (.dat)、`FileDetailsSidebar.tsx:239,327` (.zip)
  7. サムネイルを出すか: `FileGrid.tsx:113,120`、`FileList.tsx:197`
  8. (2026-10-18 に直した: 変換と高解像度化の可否は `jobs/capabilities` の答え 1 つで決める)
  - バックエンドの拡張子の表 (`common/media_types.rs`) とフロントの表は、`fileExtensions.ts` の「keep in sync」のコメントと、Rust のソースを読む試験 (`serverThumbnailExtensions.test.ts`) で合わせている。
- 影響: バイナリの形式のビューアを 1 つ足すとき、触る場所は最低でも 10 か所ある。FileIcon を忘れても汎用のアイコンになるだけで、テストは落ちない。
  1. 表の行
  2. `isXxxFile`
  3. Registry の import と行 (kind を extensions と test に 2 回書く)
  4. FileIcon
  5. `ROM_SYSTEMS` との衝突の確認
  6. `needsPreviewText` との整合
  7. スナップショット
  8. en/ja の翻訳
  9. docs
  10. palette の許可の一覧
- 過去の決定: `fileExtensions.ts:1-20`「何のファイルかの唯一の出所」。新しい形式を足す手順 (preview-extension-conflicts の 3 段) より、実際の配線は 3 倍ある。「`ROM_SYSTEMS` も grep する」という手順の補足は、表の外にあることを手順で補っている。

### AR-84 FileExplorer と SharedView が、一覧の操作を別々に実装している

- 分類: 複数経路 / 重さ: 中 / 確度: 確認済み
- 根拠:
  - `fe/pages/SharedView.tsx` (1,293 行) が自前で持つ: ソートと絞り込み (`:586-611`)、アップロード (352)、ドラッグ&ドロップ、新規フォルダ (383)、名前の変更 (415)、削除 (446)、選択分の ZIP のダウンロード (`:315-345`)。
  - ソートは、FileExplorer が W-21 で 1 回のソートに直した (`FileExplorer.tsx:1803-1838`) 前の版のままだった (2026-10-18 に、検索・並べ替え・隠しファイルはエクスプローラの `useExplorerView` を使うようにし、行の id はパスの文字列をやめて番号にした。prs `shared-view-explorer-rules-2026-10-18.md`)。タッチの複数選択とスワイプ (`useTouchMultiSelect`・`useRowSwipeActions`) が無い。共有のアップロードは 1 回の multipart の送信で、FileUploadProvider の分割・進捗・取り消しを使わなかった (2026-10-18 に、共有の分割の送信の経路を作り、共有のページも FileUploadProvider のジョブで送るようにした。prs `shared-upload-chunks-2026-10-18.md`)。新規フォルダの入力欄は `setTimeout(..., 50)` で選択する (`:223`)。
  - キーボードと選択の状態機械は 2026-10-15 に `useFileNavigatorSelection` の 1 つにした (両方が使う)。残るのは上の一覧の操作である。
- 影響: 一覧の挙動の修正が、片方にしか入らない。認証した側と共有の側で、並び順・表示の対象・アップロードの扱いが違う。
- 過去の決定: W-21 の修正は FileExplorer だけを対象にした。remaining.md 28 は FileExplorer.tsx の分割の候補に選択を挙げていない。

### AR-86 zip の特別扱いが 4 経路ある

- 分類: 複数経路 / 重さ: 低 / 確度: 確認済み
- 根拠: コミックは拡張子、埋め込みのプレビューは拡張子と自前の一覧、Gerber はバックエンドの archive_type をオーバーレイが自前のタブの状態で描き、ROM の zip はオーバーレイが `rom/detect` を叩く。中身で決める仕組み (登録表の `sniff` と先頭の 1 回の読み取り) と複合拡張子は、段 W3・W4 で直した (prs `architecture-review-viewer-extensions-2026-10-18.md`・`architecture-review-viewer-sniff-2026-10-18.md`)。
- 影響: zip の中身で決まる形式を足すとき、どの経路に載せるかの基準が無い。
- 過去の決定: preview-extension-conflicts で衝突ごとに個別に判断してきた (個々の判断は妥当)。

### AR-89 画像の描画の部品が 4 つに分かれ、3D と 2D のキャンバスの土台も各ビューアが手で書いている

- 分類: 複数経路・拡張性 / 重さ: 中 / 確度: 確認済み
- 根拠:
  - 画像:
    1. `ZoomablePreviewImage.tsx` (写真の画面、独自のホイール・タッチ・ポインタ・マウスの処理)。段 W7 で、ページのスクロールと送りへ譲る決まりがこの画面だけのものなので、共通の土台に入れないと決めた (prs `architecture-review-stage-hooks-2026-10-18.md`)
    2. `LayeredImageShell.tsx` と `useStagePanZoom` (PSD・XCF)
    3. (2026-10-18 に直した: XPM・XBM・Netpbm・DDS・TGA は共通の `ImageStage` に載る。prs `architecture-review-stage-hooks-2026-10-18.md`)
  - 3D: (2026-10-18 に直した: three.js のビューアは全部 `createThreeHost` に載る。CAD の仮の部品は段 W5 で消した)
  - 2D: (2026-10-18 に直した: 入力は `canvasGestures` の 1 つ、世界の座標の表示は `useCanvasViewport`。NIfTI は選ぶ・濃淡の窓・断面の送りで、パンとズームでないので自前のまま) 自前で ResizeObserver を作るファイルが 23、`useElementSize` を使うのが 16 なのは残り。
- 影響: ピクセルの画像の形式を足すと、どの部品に載せるかで、ズーム・情報のシート・回転・OCR の有無が変わる。「全部の 3D のビューアにコンテキストロスの対策を入れる」には 9 ファイルを直す必要がある。
- 過去の決定: `useStagePanZoom.ts:13-16` は 2 系統を認めている。ic-vensim の「3D は OrbitControls に統一」は操作系の統一にとどまり、土台は対象外だった。

## セットアップ・運用・他のアプリ

### AR-105 AI サービスの約束事を、Python と Rust の 2 か所で実装している

- 分類: 複数経路 / 重さ: 低 / 確度: 確認済み
- 根拠: `/api/ai/status`・load・unload の約束事は、`apps/ai-worker/main.py` と rag-core の `whisper_service` で別々に実装している。
- 影響: 約束事を変えると、2 つの言語を直す必要がある。
- 過去の決定: 2026-10-17 に、管理画面の AI の設定がリモートのノードに効かなかった件は直った。機能のスイッチはバックエンドだけが持ち、OCR のデバイスは要求ごとに送る (prs `architecture-review-ai-node-settings-2026-10-17.md`)。2026-10-19 に、AI ノードはバックエンドのクレート全体ではなく rag-core だけを組むようになった (空の target から 47 秒)。whisper サービスのバイナリを配ることは行わないと決めた (Rust の toolchain は要る。prs `architecture-review-workspace-2026-10-19.md`)。

### AR-107 CI が見ていないものがある

- 分類: 破綻 / 重さ: 中 / 確度: 確認済み
- 根拠: ci.yml:29-130 のジョブは backend・frontend・registry・audit の 4 つ。見ていないもの (2026-10-18 に、ai-worker の試験・Python の依存の監査・shellcheck を足し、経路の対応は段 W12 の契約の試験が見るようになった。prs `architecture-review-ci-2026-10-18.md`。2026-10-19 にロックの整合 (prs `architecture-review-uv-lock-2026-10-19.md`) とモバイルの試験 (prs `architecture-review-mobile-2026-10-19.md`) も足した。残りは vite build・pub の死蔵):
  - `apps/ai-worker/tests` の 9 ファイル (1,777 行)
  - `apps/mobile-app/test` の 10 ファイル (844 行)
  - ロックの一覧と入力の整合
  - Python の依存の監査 (`scripts/audit-deps.sh` も cargo と pnpm だけ)
  - shellcheck
  - vite build (ci.yml:3-5)
  - pub の死蔵 (`scripts/dead-pub-scan.sh` はあるが、CI では回していない)
  - フロントとバックエンドのルートの対応 (AR-83)
- 何が起きているか: ai-worker のテストは全部の venv (数 GB) が要る作りで、dev のコンテナでしか回らない。Flutter には実行環境が無い。
- 影響: ai-worker の退行 (2026-10-18 までのモードの分離の漏れなど)・ロックのずれ・モバイルの退行は、どれも CI では見つからない。
- 過去の決定: ci.yml の冒頭のコメント「最小の CI」。

### AR-110 yomitoku の内部の 3 か所にモンキーパッチを当てている

- 分類: 一時しのぎ / 重さ: 低 / 確度: 確認済み
- 根拠: `apps/ai-worker/ocr_worker.py:255-268` (`_cfg.data.num_workers`)、`:278-343` (`detector.preprocess` の差し替え)、`:359-404` (`model.forward` を fp16 で包む)、`:424-429`。yomitoku は 0.4.1 (2026-10-19 から `apps/ai-worker/pyproject.toml` で固定し、理由にこの差し替えを書いた)。
- 何が起きているか: 私的な属性に依存するが、実測と、出力が 1 ビットも変わらないことを確かめるテストが付いている。属性が無くなれば元の処理に戻る。
- 影響: yomitoku の版を上げるときは、差し替えを確かめ直す必要がある (Python 3.14 による上限 (AR-101) は、2026-10-19 に venv の Python をプロジェクトが決めるようにして無くなった。prs `architecture-review-support-table-2026-10-19.md`)。
- 過去の決定: yomitoku-ocr-speedup-remaining-2026-09-28.md、yomitoku-ocr-slow-2026-09-21.md。判断は妥当で、記録としての指摘。

## 使われていないコード

### AR-116 フロントの、ファイルの中でしか使われない export

- 分類: 未使用 / 重さ: 低 / 確度: 確認済み
- 根拠: 関数と定数の export のうち、ほかのファイルから参照されないものが約 300 ある。ほとんどはそのファイルの中では使われていて、`export` が要らないだけ (型と barrel の再 export は数えていない)。テストからだけ参照される export (`sameSubject`・`resetRowDragForTest`・`readEagleBinRecords` など 12 個) は、テストのための口として残している。
- 影響: 読み手が、ほかのモジュールから使われる口だと誤認する。害は小さい。
- 過去の決定: 2026-10-16 に、どこからも参照されないファイル・export・`api` の経路・`useFileUrls` の欄を消した (段 U8)。
