# 設計の監査 (2026-10-10)

このシステムには「ここ 1 か所に寄せた」とコメントに書かれた部品が多い。
設定の表、OpenAI 互換のワイヤ層、可視性の抽出子、API のパスの組み立て、ファイル形式の表、ショートカットのディスパッチャ、Qdrant のクライアントなどがそうだ。
ところが読んでいくと、その多くに 2 か所目、3 か所目がある。
寄せた後から足された入口が、共通部品を通らずに同じ処理を書き直している。
写しが増えてもテストは落ちない。検査の多くは、接頭辞や名前が一致するかしか見ていないからだ。

この文書は、設計の観点だけで main の 0c1ea471 を読んだ記録である。
バグ探し (PA-n・SR-n・SC-n) とセキュリティ (SD-n) の監査はこれまでに何度も行っている。今回はその外側にある、次の 5 種類の問題を探した。

| 分類 | 意味 |
| --- | --- |
| 破綻 | 層の逆転、責務の混在、漏れた抽象、同じ不変条件を複数の場所が別々に守る |
| 一時しのぎ | 特例の if、直書き、恒久化した回避策、文字列の一致による判定 |
| 拡張性 | 種類を 1 つ足すのに N か所を直す必要があり、漏れても検出されない |
| 未使用 | 呼び手の無い関数・ルート・コンポーネント・設定・列 |
| 複数経路 | 同じ機能を別々に実装している、新旧 2 系統が並存している |

依頼に従って、**過去の決定はいったん外して評価した**。
コメントや docs/AI/ に「意図的にこうした」とあっても、それ自体が上の問題を生んでいれば指摘に含めた。
各指摘の「過去の決定」の欄には、その決定の所在と、外して評価した結果を書いた。
決定ごとの評価は「[過去の決定を外して見たもの](#過去の決定を外して見たもの)」の表にもまとめてある。

ID (`AR-n`) は振り直さない。直したら本文から消し、要約はコミットメッセージに残す (PA・SR・SC・SD と同じ規約)。
この文書は調査なので、直し方は書いていない。

## 調べ方

- 対象は main の 0c1ea471 で、追跡されているファイルだけ。`target/`・`node_modules/`・ベンダリング物は除いた。
- 9 つの領域に分け、9 本のエージェントが並列に読んだ: API 層、ストレージ・VFS・ストア、ワーカーとジョブ基盤、AI チャットと LLM、写真、バックエンドの共通基盤と横断、ファイルエクスプローラとビューア、フロントのその他と API 契約、セットアップ・AI ワーカー・モバイル。
- 未使用の判定には、import グラフ・ルート表・pub 項目の参照数をスクリプトで作った。そのうえで、動的 import・文字列でのルーティング・serde・テスト・src/bin・モバイル・ai-worker からの参照を手で確かめた。
- 候補は重複を含めて 181 件あった。根が同じものを 1 件にまとめて 119 件になった。
- 影響の大きい 8 件 (AR-1・AR-2・AR-18・AR-24 の地図・AR-46・AR-81・AR-83 の Settings・AR-115 の SidebarPreview) は、手でもコードを読んで確かめた。それ以外は、各エージェントがコードを読んで確かめた結果で、別のエージェントによる検証の段は設けていない。
- どれも静的に読んだだけで、dev やブラウザで動かしてはいない。

パスの書き方は次のとおり。

- バックエンドは `apps/backend-rs/src/` からの相対で書く (例: `api/files.rs:1942`)。
- フロントは `apps/frontend-web/src/` を `fe/` と略す。
- そのほかはリポジトリ直下からの相対で書く。

## 件数

| 重さ | 件数 | 基準 |
| --- | --- | --- |
| 高 | 29 | 変更のたびに不整合や事故を生む。または、機能を足すことを実質的に妨げる |
| 中 | 69 | 片方だけ直す事故が起きうる、読み手を誤らせる、拡張に手間がかかる |
| 低 | 21 | 局所的。読み手の誤解や保守の手間にとどまる |

| 領域 | AR | 件数 | うち高 |
| --- | --- | --- | --- |
| 全体の構造 | 1〜9 | 9 | 4 |
| 書き込み・権限・ストレージ | 10〜23 | 14 | 3 |
| HTTP API と認証 | 24〜35 | 12 | 3 |
| 設定 | 36〜41 | 6 | 2 |
| ジョブ基盤とワーカー | 42〜52 | 11 | 5 |
| AI・LLM | 53〜66 | 14 | 4 |
| 写真 | 67〜79 | 13 | 4 |
| フロントエンド | 80〜95 | 16 | 4 |
| セットアップ・運用・他のアプリ | 96〜113 | 18 | 0 |
| 使われていないコード | 114〜119 | 6 | 0 |

## まず読むもの

1. **複数のバックエンドを並べる構成は成り立っていない (AR-1〜AR-3)。**
   docs/backends.md は、object・fs・Google Drive を並べてマウントできると説明している。
   しかし実際には、次のものがすべて「先頭のバックエンド」に固定されている。
   - 監査ログ・共有・公開ページ・システムの値・RAG のインデックスの状態の置き場 (`backends[0]`)
   - 写真・メディア・チャット・タスクの DB (最初の object バックエンドの DB)
   - API とワーカーが読むプール (最初の object バックエンドの `Storage`)

   2 つ目のバックエンドを足すと、ino での結合が全部外れる。
   先頭が fs なら、監査ログと共有は黙って捨てられる。
   dev は object バックエンド 1 つだけで動いているので、どれも表に出ていない。
2. **「1 か所に寄せた」部品の多くに、その後から 2 か所目ができている。**
   - 書き込みの副作用 (AR-10): FsEvent・書いた人の記録・監査・可視性を、入口ごとに組み立てている
   - 権限の判定 (AR-15): 4〜5 通りあり、`VisibleInode` への移行が止まっている
   - 設定の既定値 (AR-37): 読み手ごとに既定値が違う
   - Ollama のネイティブ API (AR-54): 持ち主が無く、7 か所に散っている
   - API のパス (AR-83): `paths.ts` の外に 157 件ある
   - ファイル形式の表 (AR-82): 表の外に 8 系統ある

   共通部品はできたが、移行が途中で止まり、写しを見つける検査も無い。
3. **API 層がサービス層を兼ねている (AR-5)。**
   次のものが HTTP ハンドラのファイルに置かれ、ワーカー・AI チャット・VFS・common がそれを呼んでいる。
   - サムネイルの生成
   - ACL の判定
   - 取り込み・所有者の決め方
   - 設定の解決

   `ApiState` (25 フィールド) が実質のサービスコンテナで、ワーカーの起動場所も `main.rs` と `start_api_server` の 2 か所に分かれている (AR-6)。
4. **同じ仕組みの 2 本目が多い。** 次のものが、それぞれ別の規則で 2 本以上ある。
   - GPU と重い処理の順番待ち (AR-42、3 系統)
   - ステージ主導バッチ (AR-43、RAG と写真)
   - タスクキューのクライアント (AR-45、同じプロセス内と HTTP)
   - ユーザーが待つジョブ (AR-50、変換と高解像度化。バックエンドのマネージャ・API・チャット・フロントの全層で 2 本ずつ)
   - 未認証の共有 (AR-24、3 方式)
   - ファイル一覧の操作 (AR-84、FileExplorer と SharedView)
5. **拡張点が表になっていない。** 1 つ足すのに直す場所の数は次のとおり。どれも、漏れても検出されない。

   | 足すもの | 直す場所 | AR |
   | --- | --- | --- |
   | チャットのツール | 10 か所前後 | AR-56 |
   | AI サービス | 4 言語の 18 か所前後 | AR-53 |
   | ビューア | 10 か所 | AR-82 |
   | 設定項目 | 2 言語の 13 ファイル | AR-36 |
   | 写真の絞り込み | 10 か所以上 | AR-68 |
6. **移行の名残が主経路になっている (AR-38)。**
   「旧:」と書かれた LLM の設定 7 個から、新規の導入の既定のチャットモデルが合成されている。
   「稼働系は dev だけなので、移行や互換は書かない」という方針 (2026-09-20) と食い違う。
7. **使われていないコードが大きい (AR-114〜AR-119)。**
   - 呼び手の無いバックエンドのルート: 約 30 本
   - SidebarPreview (282 行): 最初のコミットから一度も描かれていない。38 ビューアの `compact` 分岐 184 か所もその前提で書かれている
   - PeopleWorkspace.tsx の 867 行 (34%)
   - Dashboard の約 250 行

   過去のスタイルの監査は、SidebarPreview が生きている前提で判断している。

## 実害として出ているもの

設計の重なりから、すでに挙動として表に出ているものがある。
本来はバグの監査の範囲だが、見つけたのでここに挙げる。
「手」は手でもコードを読んで確かめたもの、「静的」はエージェントがコードで確かめたもの、「推測」は経路の一部を推したものを表す。

| 何が起きるか | AR | 確度 |
| --- | --- | --- |
| エクスプローラで Office 文書を開いて編集する。閉じるときに「保存して閉じる」を選ぶと、FileExplorer の `handleSave` が `PUT files/:uuid {content: ""}` を送り、文書を空にする筋がある (本文を読まないビューアなので `editContent` が `""`。Collabora が自分で保存するので、どちらが後に書くかで結果が変わる) | AR-81 | 手 (静的)。実機で未確認。**最優先で確かめる** |
| 音声ファイル (.mp3 など) を改名するか、FsEvent が溢れて見回りが走ると、メディアのメタデータのワーカーが RAG の保存した文字起こしを消す | AR-46 | 手 |
| 起動時にオフラインだったプールは、ベンチマークがプールの一覧から外す。後で戻っても一覧に戻らない (`storage/mod.rs:717,857`) | AR-18 | 手 |
| 共有ギャラリーの地図のボタンが、公開側に無い `photos/places` を GET して 404 になる。catch が握りつぶす | AR-24 | 手 |
| 設定画面でルートの ACL を保存した後の再読込 `files/1/metadata` が、`files/:uuid/:filename` に誤って当たる | AR-83 | 手 |
| Web から上書きアップロードすると inode が作り直され、公開ページが消える。WebDAV・PUT・WOPI での上書きでは消えない | AR-11 | 静的 (共有リンク・アルバム・共同編集が切れるのは推測) |
| 子タスクが試行回数を使い切った動画のキャプションを、コーディネーターが GPU のスロットも試行回数の上限も無しに、その場でもう一度走らせる | AR-44 | 静的 |
| 共有のリンクから削除すると、監査ログには作成者の操作 (uid は作成者、gid は 1000) として残る | AR-24 | 静的 |
| `ai_processing_enabled` が DB に無いと、RAG と写真の起動時の走査は「無効」、写真のアップロードと写真のインデックスワーカーは「有効」と判断する | AR-37 | 静的 (キーが無い構成がどれだけあるかは推測) |
| 設定の表にある `AI_PHOTO_INDEX_QUEUE` を変えると、写真のタスクを誰も取らなくなる | AR-48 | 静的 |
| `FS_PHYSICAL_STORAGE_ACL_BYPASS` を true にしても何も変わらない (数字だけの uuid を作るバックエンドが無い) | AR-22 | 静的 |
| 画像付きのチャットで、1 枚目の画像を 2 回説明させる (クラウドの API なら 2 回課金) | AR-64 | 静的 |
| チャットのメディアツールの GPU 優先権には、SR-68 の連続上限が掛からない。`AI_CHAT_GPU_PRIORITY=off` も効かない | AR-43 | 静的 |
| claim の中で park された rag_index には failed の印が付かず、見回りが 30 分ごとに積み直す | AR-47 | 静的 (頻度は推測) |
| `GPU_LAYERS=0` が、チャットの検索側では 0、インデックス側では既定の 999 になる | AR-39 | 静的 |
| ローカルの GGUF も埋め込みサーバーも無い構成では、検索語と文書を別のモデルで埋め込む | AR-55 | 静的 (その構成があるかは推測) |
| `ensure_loaded=true` の状態取得 (起動時のベンチマーク) で、OCR のプロセスが InsightFace を、顔のプロセスが YomiToku を読み込む | AR-104 | 静的 (VRAM は測っていない) |
| 英語の画面でも、チャットに「日本語で最終回答」の指示と日本語の催促が入る | AR-35 | 静的 |
| `.csv` と `.mhtml` は、本文を最大 8 MiB 読み終えるまで「読み込み中」を出し、読み終えた後で Collabora や MHTML のビューアが読み直す | AR-80 | 静的 |
| `.musicxml` は保存の処理を登録しているのに、保存ボタンも Ctrl+S も出ない | AR-81 | 静的 |
| `.mxl` には変換のメニューが出ない (サービスは扱える) | AR-82 | 静的 |
| 一覧の更新 (fs/events) と写真の更新 (photos/events) は、HTTP エラーで切れると再読込まで止まる (PA-290 と同じ型) | AR-91 | 推測 |
| AI ノードの Python のサービスには、管理画面の OCR のデバイスや顔検出の on/off が届かない | AR-105 | 静的 |
| 設定を `.env` 形式で書く経路は、存在しない雛形 `rag-deploy.env.example` を参照して止まる | AR-113 | 静的 |
| `INSTALL_NVIDIA_CUDA_TOOLKIT` を書いても何も起きない | AR-118 | 静的 |

## 過去の決定を外して見たもの

| 決定 | 所在 | 外して評価すると | AR |
| --- | --- | --- | --- |
| ブラウザの `/api/fs/*` を内部 API に書き換え、ワーカー専用の判定はハンドラで行う | `api/util.rs:496-499`、`api/tasks.rs:16-22`、async-setup.sh:3906 | 層 (公開・利用者・管理者・ワーカー) がルーターに現れず、ハンドラの 1 行を忘れると全利用者に開く。書き換えの知識が 5 か所に散る | AR-26・AR-27 |
| 共有の公開 API を、所有者側と同じ形にして 1 つの PhotoExplorer で使う | `api/shares.rs:1777-1778` | クライアントは 1 つになったが、手で写すルート表と、403 を返すだけのハンドラ 11 本を抱えた。どのルートが共有で呼べるかを宣言する場所が無い | AR-24 |
| `VisibleInode`・`AuthUid` で認可を 1 か所に (remaining.md 13) | `api/util.rs:22-31,83-90` | 使うのは media_meta と ai_chat だけで、移行が止まっている。抽出子が 4 系統に増えた | AR-15・AR-25 |
| DDL は 0001_init.sql を直接書き換える | db-redesign の方針、`0001_init.sql:5-6` | 実際には 0002〜0006 の番号付きもあり、変更ごとに 2 つの方式が混ざる。本当のスキーマは両方を読まないと分からない | AR-20 |
| 稼働系は dev だけなので、移行や互換は書かない | db-redesign (2026-09-20) | 設定には適用されていない。旧 LLM 設定 7 個が既定のモデルの出どころとして現役 | AR-38 |
| 設定の追加は表に 1 行 | config-registry の方針 | env の名前については正しいが、UI で変えられる設定は 2 言語の 13 ファイルを通る | AR-36 |
| 監視の追加は config.rs のレジストリだけで UI に反映 | `api/service_health.rs:1-8` | /system/services には当てはまる。/ai/status・ベンチマーク・ダッシュボードの手書きの監視は残っていて、AI サービスを足すには 6 か所以上を直す | AR-53・AR-60 |
| ファイルの副作用は FsEvent 駆動のワーカーで | fsevent-driven の方針 | 受け手の側の方針で、送る側を 1 か所に置く決まりが無い。FsEvent を作る場所が 22 か所あり、受け手の骨組みも 7 回書かれている | AR-10・AR-49 |
| OpenAI 互換のワイヤ層は `common/openai_compat.rs` の 1 か所 | `openai_compat.rs:4-6` | Ollama のネイティブ経路を残すと決めたのに、持ち主を作らなかった。そのため 7 か所に散り、挙動がずれている | AR-54 |
| インデックスワーカーを別のプロセスに分ける (権限を分ける) | SR-38・SC-18 | 分けたこと自体は妥当。問題はプロトコルを手で写したことで、キュー側の改善 (claim_many・通知) が届かずポーリングで補っている | AR-45 |
| 子タスクを作れなければその場で処理する | `rag_index_worker/mod.rs:426` | その場の経路は第 2 のパイプラインで、子の経路の守り (スロット・試行回数) を持たない | AR-44 |
| media_jobs の門を 1 つにまとめる (PA-203) | media-job-gate-shared-2026-09-30.md | 借りに来るのはインデックスワーカーだけ。whisper サービスと高解像度化は外にある | AR-42 |
| グループ単位のスケジューリング (RAG だけが対象) | index-group-aware-scheduling-2026-09-21.md | 同じスロット表を写真のワーカーも使うのに、共通の土台が無い | AR-43 |
| API のパスは `paths.ts` で組み立てる (ESLint) | `fe/lib/api/paths.ts:1-12` | ESLint が禁じるのは `/api/` の接頭辞だけ。名前付きの関数を通るのは 28 件で、外に 157 件ある | AR-83 |
| `fileExtensions.ts` が形式の唯一の出所 | `fe/utils/fileExtensions.ts:1-20` | 表の外に 8 系統の拡張子の一覧がある。バックエンドが公開する形式の表 (`/media/capabilities`) は誰も読まない | AR-82 |
| 新しい形式を足す手順は 3 段 | preview-extension-conflicts の手順 | 実際の配線は 10 か所。手順が要ること自体が、表になっていないことの表れ | AR-82 |
| キーボードは単一のディスパッチャで | `fe/shortcuts/registry.ts:1-6` | エクスプローラ系にしか適用されていない。'photos'・'chat' のスコープは宣言だけで、定義は 0 行 | AR-92 |
| SidebarPreview が渡す `compact` は配置の variant | style-responsive-single-mechanism-2026-09-19.md:256、style-system-audit-2026-09-18.md:201、remaining.md の「固定色のまま残すもの」 | SidebarPreview は一度も描かれていないので、前提が誤り | AR-115 |
| 写真の検索は融合の 1 本、人名で自動の AND はしない | image-search-unified-2026-09-20.md の 4-A | 公開共有の検索は人名で AND する。古い `search_assets` も残る | AR-67 |
| remaining.md の番号は振り直さず、直した節は削除する | CLAUDE.md、remaining.md の「番号の規約」 | 2 つの規則を組み合わせると、コードからの参照先が必ず消える。参照 131 件のうち 120 件が消えた節を指す | AR-9 |
| clippy `-D warnings` を 0 件に保つ | W-21、ci.yml | lib クレートで全部が `pub mod` なので、pub の死蔵は検出されない | AR-117 |
| `tasks/pending` は FileExplorer が使うので旧い形で残す | task-queue の方針 | PA-106 で呼び手が無くなり、残す理由が消えている | AR-114 |
| 静的な管理者の指定は無効にする | `main.rs:649-650` | 無効にした後も、常に空の `admin_uids` が型と引数として全層に残る | AR-6 |
| 旧い JSON の画像の受け渡しを受け続ける | `apps/ai-worker/main.py:162-166` | 「いつまで」の基準が無い。415 からの戻り方を、クライアントごとに別に持っている | AR-108 |

## 文書・コメントと食い違うもの

コードと食い違っていて、読み手を誤らせる記述。

| 記述 | 実際 | AR |
| --- | --- | --- |
| docs/backends.md:18「API・WebDAV・AI ツールすべてが同じ抽象化を通る」 | API とワーカーは、最初の object バックエンドのプールを直接読む | AR-3 |
| docs/frontend-preview.md:32「サイドバーにも縮小版のプレビューが出る」 | SidebarPreview は一度も描かれない | AR-115 |
| docs/frontend-preview.md:56「dds tga はブラウザでデコード」 | DDS はサーバーのサムネイルを `<img>` で出すだけ | AR-89 |
| `stores/db.rs:30-35`「0001 しか無い」、`0001_init.sql:5-6`「0002 を足さない」 | 0002〜0006 がある | AR-20 |
| `workers/rebuild_worker.rs:3-10` (truncate が全プールに書く、FUSE は単一スレッド) | どちらも今は違う | AR-17 |
| `0001_init.sql:286-288`「別のバックエンドの DB にある資産だけ path が空」 | バックエンドが 2 つ以上なら全部の資産が空 | AR-2 |
| `fe/hooks/useReconnectingEventSource.ts:24-33`「Both use this now」 | 使うのは 2 画面だけ | AR-91 |
| `fe/components/FileExplorer/Viewers/Registry.tsx:59`「サイドバーから全画面へ運ぶ」 | 運ぶ元のサイドバーが無い | AR-115 |
| `api/upload.rs:866-877`「チャット自身の書き込みも含め、アップロードの入口は全部ここを通る」 | run_code の保存は通らない | AR-10 |
| `api/files.rs:1489`「same ETag」 | ETag を付けるのは WebDAV だけ | AR-29 |
| docs/setup.md:272「onnxruntime-openvino を選べる」 | インストーラは CUDA 版か CPU 版しか入れない | AR-100 |
| `apps/ai-worker/requirements-torch-pypi.txt:2-4` | 使われ方の説明が古い | AR-102 |
| `photo_store/mod.rs:126-128`「ローカルに持つと速い」 | `PhotoAssetUpsert` の 29 欄のうち保存されるのは 7 欄 | AR-117 |

---

## 全体の構造

### AR-1 全体で 1 つであるべきデータが、バックエンドごとのストアに載っている。先頭が fs か Google Drive だと黙って捨てられる

- 分類: 破綻・複数経路 / 重さ: 高 / 確度: 確認済み (手でも確認)
- 根拠:
  - `common/metadata.rs:191-761` の `MetadataStore` トレイトに、木と関係の無い共有・公開ページ・監査・system_kv・rag_index_state が入っている。
  - `storage/routing_metadata_store.rs` の振り分けは 3 通りある。
    - `backends[0]` に固定: list_blob_ids (904)、rag_index_state の記録・消去・取得 (914・921・929)、system_param (1023・1031)、監査 (1038・1048)、list_inodes (1058)、statfs (1281)
    - inode の持ち主へ: ファイルの共有 (1116-1136)
    - 全バックエンドへ広げる: list_rag_stale_inos (1000-1017)
  - `storage/local_fs_backend.rs:633-770` と `storage/google_drive_backend.rs:855-920` は、create_share・upsert_page・log_audit・set_system_param で何もせずに `Ok(())` を返す。`api/shares.rs:164-176` はその Ok を受けて token を返す。
  - `main.rs:438` のコメントは「backend 0's file」と書くが、実際に開くのは最初の **object** バックエンドの DB (`main.rs:607`)。2 つの「最初」が一致しない。
- 何が起きているか: 木以外の全体データの置き場所が、`FS_BACKENDS` の並び順で決まる。並び順に制約は無く、並べ替えも検査も無い。
- 影響: `[fs "/mnt/nas", object "/"]` の順に書くと、次のことが起きる。
  - 監査ログ、rebuild とサムネイルの見回りのカーソル、起動時のベンチマークの保存、RAG のインデックスの状態が 1 件も残らない。
  - fs のファイルに作った共有は 200 で token を返すが、その token は存在しない。
  - FUSE の df は fs の固定値 (総量 1 GiB・空き 512 MiB、`local_fs_backend.rs:825-833`) を返す。
  - object を 2 つにすると、2 つ目のファイルのインデックスの記録は自分の DB に無い。そのため見回りが毎回それを古いと判断する。
- 過去の決定: `metadata.rs:528-536` は「fs/gdrive では見回りが効かない」とだけ書いている。docs/backends.md は複数マウントを機能として説明していて、この制限は書いていない。セキュリティの面は SD-25・SD-29。

### AR-2 写真・メディア・チャット・タスクの DB が最初の object バックエンドの DB に同居し、その inodes とグローバルな ino で結合している

- 分類: 破綻 / 重さ: 高 / 確度: 確認済み (手でも確認)
- 根拠:
  - `main.rs:607-640` (実行時の DB は `db_paths.first()`)。
  - `storage/routing_metadata_store.rs:143-145,172-184`: バックエンドが 2 つ以上なら、グローバルな ino は `(idx+1)·2^48 + ローカルの ino`。backend 0 自身のファイルにもこの変換が掛かる。
  - ino で結合している所:
    - `stores/migrations/0001_init.sql:349-372` (`photo_asset_view` の `i.ino = a.ino` と inode_paths)
    - `stores/photo_store/assets.rs:1103-1131` (可視性の SQL)
    - `stores/media_metadata.rs:180-186,296-306,784-806,1318`
    - `stores/photo_store/settings.rs:27,216`
    - `0006_face_cluster_owner.sql`
    - `0004` (`share_upload_usage` から、バックエンドごとの DB にある `shares(token)` への FK)
  - 合わない行を Rust で救う経路: `api/photos/visibility.rs:37-58`、`photo_store/assets.rs:1039-1060` (visible_foreign)。
- 何が起きているか: バックエンドが 1 つのときは、グローバルな ino とローカルな ino が同じなので結合が当たる。2 つ目を足した途端に全部外れる。
- 影響:
  - 写真の virtual_path と filename が空になり、フォルダで絞る写真の検索・メディアの検索・インデックスのフォルダの規則が何も返さなくなる。
  - 可視性の SQL は全件「foreign」になり、写真 1 枚ごとに get_inode に落ちる。
  - `FS_BACKENDS` の順を入れ替えると、写真・チャット・セッション・タスクキューの DB が別のファイルに移り、データが消えたように見える。
- 過去の決定: `0001_init.sql:286-288` は「別のバックエンドの DB にある資産だけ path が空になる」と書くが、実際は全部が空になる。

### AR-3 API とワーカーが読むプールは、最初の object バックエンドの `Storage` 1 つで、`StorageBackend` を通らずに直接読む

- 分類: 破綻・複数経路 / 重さ: 高 / 確度: 確認済み
- 根拠:
  - `main.rs:510` (storage_opt は最初のものだけ)。
  - `get_read_path` を storage の外から直接呼ぶ所が 21 か所ある: `api/files.rs:2353,2934,4215`、`api/pages.rs:487,562`、`workers/thumbnail_worker.rs:158`、`photo_index_worker.rs` の 5 か所、`api/photos/preview.rs` の 4 か所。
  - `storage/local_read.rs:58-99` は、この storage を見て、無ければ `open_local` に落ちる。object の `open_local` は既定のままで、`metadata_store_sqlite.rs:1707` の get_local_path は常に None。
  - rebuild_worker も storage を 1 つだけ受け取る (`main.rs:858`)。
- 何が起きているか: プールのパス・uuid の名前の blob・派生物のディレクトリという object バックエンドの中身を、API とワーカーが直接知っている。ファイルの開き方も 2 通りある (local_read と get_read_path)。
- 影響:
  - 2 つ目の object バックエンドのファイルは、FUSE では見えるのに、Web ではダウンロードもサムネイルもインデックスもできない。そのプールの `.mirror-pending` は同期されない。
  - fs バックエンドのファイルは、中身とアーカイブの一覧は読める。しかし、アーカイブの取り出し・一括 ZIP・公開ページは 404 になるか、そのファイルが抜ける。
- 過去の決定: なし。docs/backends.md:18 と食い違う。

### AR-4 `MetadataStore` は 64 メソッドのトレイトで、転送の層が 2 段あり、既定実装が転送の漏れを黙って吸う

- 分類: 破綻・拡張性 / 重さ: 中 / 確度: 確認済み
- 根拠:
  - 64 メソッドのうち 34 が既定実装を持つ (`common/metadata.rs:191-761`)。
  - ObjectStorageBackend の転送は約 330 行 (`object_storage_backend.rs:23-355`)、Routing の転送は約 1,000 行。
  - `get_backend_index` の同じ match が 25 回ある。仮想ディレクトリの判定は、`is_pure_virtual` を使わない写しが 5 回ある (`routing_metadata_store.rs:745,782,813,837,865`)。
  - 転送の漏れ:
    - Routing は `get_inodes` を上書きしていない。`api/files.rs:2736-2741` は 512 件ずつまとめて読むつもりのコードだが、実際は 1 件ずつの get_inode になる。
    - `list_shares_for_photo_album` の索引つきの実装は sqlite にしか無く、object と Routing を経由すると全共有を取ってから絞る。
  - データ操作 (import_file など 6 つ) が `MetadataStore` と `StorageBackend` の両方にあり、`<Self as StorageBackend>::remove_inode_data` で曖昧さを解いている。
  - Routing は `StorageBackend` を実装しない。そのため VFS は具体型の `Arc<RoutingMetadataStore>` (`vfs/def.rs:137`)、API は `Arc<dyn MetadataStore>` (`api/mod.rs:45`) を持ち、別のインターフェースを見ている。
  - 作成の手順が 2 通りある。FUSE は ino を先に取り (`next_inode_for_parent` → new_inode → create_linked_inode)、API は名前で作る。
    - fs の `next_inode` はエラーを返すので、FUSE で作ると EIO になる (`local_fs_backend.rs:613-615`)。
    - Google Drive は仮の ino を振る。
    - fs の ino とパスの対応は上限の無い HashMap で、コメントは「for now this works」(`local_fs_backend.rs:41-44`)。
- 影響: メソッドを 1 つ足すと、object と Routing の 2 か所への転送と、振り分けの判断が要る。忘れると、no-op・遅い経路・エラー文字列のどれかに黙って落ちる。バックエンドを 1 種類足すときは、2 つの作成の手順と 2 段の削除のそれぞれに意味を当てはめる必要がある。
- 過去の決定: なし。`save_metadata` は JSON のストアの時代の名残 (AR-117)。

### AR-5 API 層がサービス層を兼ねていて、ワーカー・AI チャット・VFS・common から呼ばれる (層の逆転)

- 分類: 破綻 / 重さ: 高 / 確度: 確認済み
- 根拠:
  - サムネイルの生成が `api/files.rs:302-530,2031-2311` にある。API のハンドラからは呼ばれず、呼ぶのは `workers/thumbnail_worker.rs:168,182,546` と `photo_index_worker.rs:887` だけ。
  - ACL の関数 (`api/util.rs` の check_visible・check_writable・authorize_unlink など) を ai_chat が 27 行で使う。ffmpeg_worker にはクロージャで差し込む (`api/mod.rs:310-317`)。
  - ai_chat が呼ぶ API 層の関数: `api::upload::import_uploaded_file`・`resolve_owner`、`api::files::delete_and_announce`、`api::config::resolve_app_config` (8 か所)、`api::media_meta::folder_visible` など、合わせて 30 余り。
  - そのほかの逆向きの依存:
    - common → workers: `media_jobs::acquire` (`common/process.rs:12,187`)、`MediaJobClass` (converter・imagemagick・media_probe・transcription・subtitles)
    - common → api: `common/photo_embedding.rs:29,56,109` が `Arc<ApiState>` を受け取る
    - stores → workers: `stores/task_queue_store.rs:15`
    - vfs → api: `vfs/xattr.rs:216` が `api::webdav::xattr_name_allowed` を呼ぶ
    - workers → api: `photo_preview_worker.rs` (16 か所)、`image_upscale_worker.rs:1`、`photo_search_index_worker.rs:18`
  - 逆に、API は FUSE のアダプタの `vfs::def::propagate_visibility_and_notify` を 9 か所、`VirtualFS::get_direct_visible_users` を 5 か所で呼ぶ。
- 何が起きているか: 権限・取り込み・派生物の生成・設定の解決が、HTTP ハンドラのモジュールに置かれている。`ApiState` (25 フィールド) が実質のサービスコンテナで、ワーカーの多くはこれを丸ごと受け取る。
- 影響:
  - `api/files.rs` のサムネイルの部分を直すと、ワーカーの出力が変わる。API 側の ACL の規則を変えると、AI チャットの振る舞いも変わる。
  - ワーカーを単体で試験したり別のプロセスに分けたりするには、`ApiState` を丸ごと作る必要がある。
  - 別のバイナリ (rag_index_worker・whisper_service) が common を使うと、api の型も一緒にリンクされる。
  - 関数の写し (AR-119) の多くは、この依存を避けるために作られている。
- 過去の決定: `api/mod.rs:330-332,343-345`「ApiState が要るのでここで起動する」。ApiState をサービスコンテナとして使う前提の判断で、逆転そのものは解消していない。media-job-queue-2026-09-16.md で生成を要求のときからワーカーに移したとき、コードの置き場所は `api/files.rs` に残った。

### AR-6 起動の組み立てが `main.rs` と `start_api_server` の 2 か所に分かれ、ワーカーは監督されず、死んだ配線が残る

- 分類: 破綻・未使用 / 重さ: 中 / 確度: 確認済み
- 根拠:
  - `main.rs:689-747` に `let x = y.clone()` が 58 行ある。そのあと 749-862 で、ワーカー 10 本を位置引数で起動する。
  - `api/mod.rs:262-396` が、類似・検索のインデックス・起動時の走査・地名の埋め戻し・共同編集の監視・掃除 3 本など 11 種を起動する。
  - 監督するのは API サーバーだけ (`main.rs:749-755`、PA-253)。JoinHandle は捨てられる。`photo_index_worker.rs:1884-1891` は、初期化に失敗すると return する。
  - 作業用ディレクトリの起動時の掃除が 7 か所に散らばっている (`ffmpeg_worker.rs:117`、`image_upscale_worker.rs:503`、`rag_index_worker/mod.rs:838`、`photo_index_worker.rs:1896`、`whisper_service.rs:270`、`api/mod.rs:393`、`main.rs:764-774`)。
  - 常に空の `admin_uids` が全層を通る: `main.rs:649-651` → ApiState → `common/inode.rs:164,193-262` の引数。VFS は同じ引数に空の HashSet を直書きして渡す (`vfs/def.rs:814`)。
  - 値が固定の `db_type = "sqlite"` (`main.rs:409`) と、`root_mount_count` の重複 (`main.rs:103`・`api/config.rs:425`) がある。
- 影響:
  - ワーカーが 1 つ落ちても、プロセスは「API だけ生きている」状態で動き続ける。/system/services が見るのは外部のサービスだけ。
  - ワーカーを足すたびに、どちらに置くか (基準は「ApiState が要るか」で、責務ではない)、何を clone して渡すかを手で決める。
- 過去の決定: PA-253 で監督したのは API だけ。静的な管理者の指定は意図的に無効にしたが (`main.rs:649-650`)、型と引数は残っている。

### AR-7 テストの外にある static が 99 個あり、ApiState と並ぶもう 1 つの状態の置き場になっている

- 分類: 破綻 / 重さ: 中 / 確度: 確認済み
- 根拠:
  - 内訳は OnceLock 80・Atomic 4・Mutex 3・Once 3・その他 9。うち 46 個は書き換わる登録簿やキャッシュ (チャットの実行中のターン・読み取りの記録・アップロード、`google_oauth.rs:61`、`auth.rs:58`、`places.rs:59-64` など)。
  - env をさらに OnceLock でキャッシュする所がある (`smb.rs:27`、`api/util.rs:187,469`、`util.rs:20,72`)。
  - 管理者の判定は 3 系統: `OidcAdminGrants` は Arc、`admin_groups::RESOLVER` と `no_auth::AUTH_DISABLED` は static。`no_auth` の値は、認証のミドルウェアが要求のたびに static へ書き戻す (`api/mod.rs:1514-1539`)。
  - `is_admin_uid` が ApiState (`api/mod.rs:104-118`) と VirtualFS (`vfs/def.rs:674-684`) の 2 か所にある。
  - テストのための差し替えを、`cfg(test)` で本番のコードに埋めた所が 12 か所ある。
- 影響: `auth_enabled` を変えても、次の HTTP 要求が来るまで FUSE には届かない。管理者の判定を変えるときは 2 か所を揃える必要がある。
- 過去の決定: `no_auth.rs:21-27` (要求ごとに更新する設計)。

### AR-8 エラーが文字列で、制御の分岐が文言の部分一致に頼っている。HTTP の応答の形も揃っていない

- 分類: 破綻・一時しのぎ / 重さ: 中 / 確度: 確認済み
- 根拠:
  - 型の内訳: `Box<dyn Error + Send + Sync>` 396、`Result<_, String>` 352、`io::Result` 127、`Result<_, Response>` 24。独自のエラー型は 4 つで、同じ型の別名が 7 つある (`BoxError` 3、`StoreResult` 3、`BackendResult`)。downcast は 1 か所だけ。
  - 文言で分岐する所:
    - FUSE の EEXIST: `vfs/dir.rs:204`、`vfs/file.rs:137,280`、`vfs/link.rs:105` が `e.to_string().contains("already exists")` で判定する。その文言を作るのは別の 10 か所の `format!`。
    - `photo_index_worker.rs:1962-1963` は、"photo asset not found" を含むエラーなら成功として完了にする。
    - `rag_index_worker/qdrant.rs:152` は、自分で作った "HTTP 404" の文言で別の経路に切り替える。
  - HTTP の応答は、型で数えると `impl IntoResponse` 101・`Result<_, (StatusCode, String)>` 51・`Response` 27。大半は平文で、smb だけが `{"error":"<code>"}`、tasks は `{"error": 文言}` を返す。フロントの `fe/lib/api/errors.ts:120-127` は「bare string / { error } / { detail }」の 3 通りを吸収している。
- 影響: 文言を直したり訳したりすると、FUSE が EEXIST でなく EIO を返す、タスクの扱いが変わる、といったことが黙って起きる。フロントは、状態コードか文言でしか分岐できない。
- 過去の決定: なし。

### AR-9 コードのコメントにある設計の理由の多くが外部の文書の番号で、remaining.md への参照の 92% は消えた節を指す

- 分類: 破綻・一時しのぎ / 重さ: 中 / 確度: 確認済み
- 根拠:
  - バックエンドのコメント 15,291 行のうち、1,634 行が外部の文書を参照している。
  - remaining.md への参照は 131 件 (番号は 38 種)。今の本文にある節 (4・8) を指すのは 11 件で、残りの 120 件は直して本文から消えた番号を指す (W-3 が 14 件、5 が 13 件、12 が 12 件など)。
  - PA・SR・SC への参照は 1,343 件ある。これらは done/ の文書に残っている。
  - apps・scripts・async-setup.sh 全体では、remaining.md への参照は 165 件 (規約に書かれた 148 件から増えた)。消えた文書 "AI.md" を指す所もある (`rag_index_worker/units.rs:355`)。
  - `scripts/check-doc-links.py` は Markdown のリンクしか見ず、コードからの参照は検査しない。
- 何が起きているか: 「番号を振り直さない」と「直したら節を削除し、要約はコミットメッセージに残す」の 2 つの規則を組み合わせると、コードが指す先は必ず消える。
- 影響: コードの理由を知るには git の履歴を掘る必要がある。たとえば `config_store.rs` の `system_config_db_path` の理由は W-19 だが、その節はもう無い。
- 過去の決定: CLAUDE.md と remaining.md の「番号の規約」。外して評価すると、理由をコードの外に置く設計そのものが、理由を追えなくしている。

---

## 書き込み・権限・ストレージ

### AR-10 書き込みの副作用 (FsEvent・書いた人の記録・監査・可視性) を、入口ごとに組み立てている

- 分類: 破綻・複数経路 / 重さ: 高 / 確度: 確認済み
- 根拠:
  - `FsEvent::FileCreated` を作る所は 9 ファイル 13 か所: `ai_chat/run_code.rs:342`、`ai_chat/operations.rs:1016,1180`、`api/upload.rs:757,1122`、`vfs/file.rs:148,301`、`api/webdav.rs:2222`、`image_upscale_worker.rs:1117`、`vfs/link.rs:114,222`、`ffmpeg_worker.rs:575`、`api/files.rs:3892`。
  - `FileModified` は 7 ファイル 9 か所: `api/files.rs:2024,2505`、`api/wopi.rs:552`、`api/editor_collab.rs:1603`、`ai_chat/operations.rs:31`、`api/webdav.rs:1556`、`vfs/file.rs:683,793`、`vfs/attr.rs:347`。
  - `note_content_writer` は、各入口が自分で呼ぶ前提をトレイトのコメントで列挙している (`common/metadata.rs:393-407`)。run_code の保存 (`ai_chat/run_code.rs:280-350`) は `state.metadata.import_file` を直接呼び、書いた人を記録しない。
  - 監査の有無が入口で違う。
    - FUSE は書き込みを全部記録する (`vfs/def.rs:280`)。Web は Mkdir・Delete・Rename・Batch だけ、WebDAV は MKCOL と MOVE だけ。
    - PUT `/files`・WOPI の PutFile・共同編集の保存・AI チャットの編集・WebDAV の PUT は、log_audit を呼ばない。
  - 可視性の更新を呼ぶ所は本番に約 30 (10 ファイル)。`propagate_visibility` の private な写しが `api/upload.rs:1141` と `api/webdav.rs:2312` にある。`api/files.rs:3610-3614` には、WebDAV の DELETE が可視性の更新を漏らした前例 (PA-112) が書かれている。
- 何が起きているか: ストアは行を書くだけで、イベント・書いた人・監査・ghost の可視性の 3〜5 手順は、呼ぶ側が揃える。
- 影響: 入口を 1 つ足すたびに手順を写す必要がある。1 つ漏れると、インデックスやサムネイルが古いまま残る、監査が欠ける、`/relative` の作者が違う、ghost traversal が古いまま、のどれかになる。
- 過去の決定: 「ファイルの副作用は原則 FsEvent 駆動のワーカーで」は受け手の側の方針で、送る側を 1 か所に置く決まりは無い。削除だけは PA-112 で `delete_and_announce` に寄せた。

### AR-11 「中身を置き換える」の意味が経路で違う。Web の上書きアップロードだけが inode を作り直す

- 分類: 複数経路・破綻 / 重さ: 高 / 確度: 経路の違いは確認済み。共有リンク・アルバム・共同編集が切れるのは推測
- 根拠:
  - 作り直す側: `api/upload.rs:929-1008`。plan_upload_target で別名に取り込み、commit_upload_target で delete_name と rename を行う。対象は通常・チャンク・共有のアップロードの overwrite=true。
  - uuid を保つ側: PUT (`api/files.rs:1942-2030`)、WOPI (`api/wopi.rs:470-560`)、WebDAV の PUT (`api/webdav.rs:1517-1561`)、共同編集の保存 (`api/editor_collab.rs:1579-1609`)、AI の編集 (`ai_chat/operations.rs:4-45`)。どれも replace_file_contents を使う。webdav.rs のコメントは「the uuid stays, so shares and links keep working」。
  - Content-Length の事前の確認は、同じ 8 行が `api/files.rs:1977-1984` と `api/wopi.rs:506-513` にある。
- 影響:
  - ブラウザで上書きアップロードすると、公開ページが消える (delete_name が `delete_pages_for_inode` を呼ぶ、`api/files.rs:3685`)。共有リンク・アルバム・開いている共同編集も切れる見込み。
  - WebDAV で上書きすると、これらは切れない。
- 過去の決定: `api/upload.rs:904-910` (PA-44)「旧ファイルは新ファイルが入り切ってから消す」。同じ原子性は `replace_file_contents_from_file` でも得られているので、作り直しが必要な理由にはならない。

### AR-12 削除と置き換えの実装が FUSE と API で 2 本あり、「開いているハンドルの下では消さない」は FUSE にしか無い

- 分類: 複数経路・破綻 / 重さ: 中 / 確度: コードは確認済み。実害の筋は推測
- 根拠:
  - FUSE: `vfs/def.rs:420-463` (orphans・removing・fuse-removals のスレッド)、`vfs/file.rs:806-875` (unlink)、`:983-1030` (rename での置き換え)。
  - API: `api/files.rs:3656-3708` の delete_name が `remove_inode_data` を直接呼ぶ。使うのは Web の削除、WebDAV の DELETE と上書き (`webdav.rs:1763,1963,1971`)、アップロードの上書き (`upload.rs:992`)、AI チャット (`operations.rs:434`)。
  - API は VirtualFS の open_files を見られない。
- 影響: SMB で開いているファイルを Web から消すと、ハンドルの下で blob が消える。API の削除は要求の中で blob を消す (既知: remaining.md 4)。
- 過去の決定: `api/files.rs:3651-3655`「The rule is FUSE's unlink」。規則は写したが、実装は共有していない。

### AR-13 フォルダの作成・コピー・移動を、API の中で 2〜3 回ずつ別に実装している

- 分類: 複数経路・拡張性 / 重さ: 中 / 確度: 確認済み
- 根拠:
  - mkdir が 3 本ある。
    - `api/files.rs:3120-3247`: 監査は "Mkdir"、イベントは DirectoryCreated
    - `api/webdav.rs:1644-1720`: 監査は "WebDAV MKCOL"、イベントは DirectoryCreated
    - `api/upload.rs:709-778`: 監査は "Mkdir (Auto)"。ディレクトリなのに FileCreated を送る (757)
  - コピーが 2 本ある: `api/files.rs:3813-3941` と `api/webdav.rs:2144-2283`。
    - WebDAV だけがすること: xattr の複製、ctime の更新、行全体の書き直し、ディレクトリの可視性の更新 (2242)
    - Web だけがすること: 名前の自動変更
  - 移動は `api/files.rs:3943-4110`、`api/webdav.rs:2103-2142`、`ai_chat/operations.rs:382` にある。
  - 同じ関数の写し: `is_descendant_or_same` (`files.rs:3744`・`webdav.rs:2297`)、`source_file` (`files.rs:3804`・`webdav.rs:2091`)。
  - 監査の gid を 1000 に固定している所がある: `api/files.rs:3550,4004,4097,4170`、`api/config.rs:713`、`api/logs.rs:168`。webdav と upload は `resolve_user_default_gid` を使う。
- 影響:
  - Web のコピーはディレクトリの可視性を更新しない。
  - アップロードで途中のフォルダを自動で作ると、ファイル用のワーカー 5 本に FileCreated として届く。
  - コピーの規則 (書いた人の引き継ぎ SR-12 など) を変えるときは、2 か所を揃える必要がある。
- 過去の決定: 削除は PA-112 で一本化したが、作成・コピー・移動には及んでいない。

### AR-14 新しい子の所有者と ACL の継承が約 12 か所にあり、規則がずれている

- 分類: 複数経路・一時しのぎ / 重さ: 中 / 確度: 確認済み
- 根拠:
  - VFS: `vfs/def.rs:611-647` の new_inode と、所有者を決める 4 か所 (`file.rs:105,249`、`dir.rs:169`、`link.rs:78`)。
  - API: `api/files.rs:3176-3195` (mkdir)、`api/files.rs:3770` と `api/webdav.rs:2285` (inherited_child_metadata の 2 つの写し)、`api/upload.rs:1010-1031` (共通の関数)。
  - AI: `ai_chat/fs_helpers.rs:890` (`upload.rs` の inherited_acl の写し)、`ai_chat/operations.rs:994-1001,1164-1172`、`ai_chat/run_code.rs:328-337`。
  - ワーカー: `ffmpeg_worker.rs:505-519` (gid の既定に 1000 を直書き、`:517`・`:586`)。
- 何が起きているか: 規則が入口でずれている。
  - inherit_owner の下で、AI チャットの書き込みは所有者を要求した本人にする。`upload.rs` の resolve_owner はフォルダの所有者にする。
  - FUSE の mkdir は常に inherit=true にする (`vfs/def.rs:644-647`)。Web・WebDAV・AI の mkdir は、親が inherit のときだけ inherit にする。
- 影響: 同じフォルダに作ったものの所有者や ACL が、入口によって変わる。規則を変えるときは 12 か所を見る必要がある。
- 過去の決定: なし。

### AR-15 権限と可視性の評価が 4〜5 通りあり、新旧のヘルパも並存している

- 分類: 複数経路・破綻 / 重さ: 高 / 確度: 確認済み
- 根拠:
  - 評価の実装:
    1. `Inode::check_acl_as` (`common/inode.rs:203-243`、FUSE が使う)
    2. 手書きの `api/util.rs:191-362` (check_visible・check_writable・authorize_unlink)
    3. 写真のストアの SQL の写し (`photo_store/assets.rs:1103-1176`、読み取り版と書き込み版)
    4. sqlite の compute_visibility (inode_visibility)
    5. 写真の Qdrant の payload (`photo_search_index_worker.rs:670-686`)
  - 規則の違い:
    - FUSE は `*` を利用者の uid の範囲にだけ効かせる (`vfs/def.rs:694`)。API は全員に効かせる。
    - FUSE の unlink は親に Write と Execute を求める (`vfs/def.rs:744-776`)。API の `may_take_name_out` は Write だけ (`api/util.rs:287-305`)。
    - コメント自身が FUSE の側を「twin」と呼んでいる。
  - 新旧のヘルパの並存:
    - `VisibleInode` は「解決と認可を 1 か所で」のために作られたが、使うのは `api/media_meta.rs` の 7 か所だけ。`api/files.rs` は get_inode_by_uuid と check_visible を 9 回インラインで書き、`api/ai.rs:1264-1275` と `api/db.rs:49` は独自の関数を持つ。
    - 書き込み権の判定は、見えなければ 404 を返す SR-54 の `write_denial` が 12 か所、check_writable を直接使って 403 を返すのが 14 か所。
    - 管理者限定の判定は、ルートの層の `require_admin` が 5 ルート、ハンドラの中が 6 か所。
  - 一覧は「SQL で絞る → Rust で行ごとに確かめ直す」の 2 段。一致はテスト (`catalog_count_applies_the_same_acl_rules_as_check_visible` など) で守っている。ファイル全般の ACL の SQL が写真のストアにあり、`stores/media_metadata.rs:885` はそれを使う。
- 影響: ACL の意味を 1 つ足す (例: グループの principal) と、Rust・SQL の読み取り・SQL の書き込み・Qdrant・FUSE の 5 表現を直す必要がある。「見えない inode には 404」のような規則を変えると、手書きの 30 か所以上を探すことになる。メディアのメタデータの検索が写真のストアに依存しているので、写真を切り離せない。
- 過去の決定: SR-61 で FUSE だけ `*` を絞った。SR-21・SC-9・W-3 で性能と件数の漏れを防ぐために SQL 版を足した (正しさの理由は妥当だが、二重実装が恒久化した)。`api/util.rs:86-89` (remaining.md 13) は「3 つの実装が食い違う」と認めて抽出子を作ったが、移行が止まっている。

### AR-16 `inode_visibility` の維持が呼び手任せで、全体を作り直す経路が本番に無い

- 分類: 破綻・一時しのぎ / 重さ: 中 / 確度: 確認済み
- 根拠:
  - inode_paths は dir_entries と同じトランザクションで直す (`metadata_store_sqlite.rs:802-818`)。
  - inode_visibility は、別のトランザクションの `refresh_visibility` (`:1088-1119`) でしか直らない。それを呼ぶのは呼び手 (AR-10 の約 30 か所)。
  - `rebuild_visibility` を本番で呼ぶ所は無い。`VirtualFS::rebuild_visibility_cache` (`vfs/def.rs:841`) は呼び手が 0。
- 影響: どれかの入口が更新を漏らすと (Web のコピーが実例、AR-13)、ずれたまま直す手段が無い。
- 過去の決定: remaining.md の「問題ではないと判断したもの」は、マテリアライズ自体を良しとしている。それには同意する。問題は、2 つの表で維持の仕方が非対称なことと、修復の経路が無いこと。

### AR-17 object の blob への書き込みが 5 系統以上あり、ミラー・原子性・指紋の扱いがそれぞれ違う

- 分類: 複数経路・破綻 / 重さ: 中 / 確度: 確認済み
- 根拠:
  - `storage/object_storage_backend.rs:723-766` replace_blob: 全ミラーに staging してから rename し、pending を消す。
  - `:362-440` と `:769-` の MirroredWrite: 1 つのコピーに書き、pending の印を付ける。
  - `:562-583` truncate: 1 つのコピーと pending。
  - `:585-618` materialize: `File::create` で全部の置き場所に書く。原子的でない。
  - `api/files.rs:2322-2500` の EXIF の回転:
    - exiftool で各ミラーをその場で書き換える
    - uuid ごとの独自のロック TURNS を持つ
    - rebuild_worker の mtime による判定を操るために、mtime を手で付け直す
    - キャプションと rag_index_state を手で捨てる
  - rebuild_worker の sync_mirrors。`workers/rebuild_worker.rs:3-10` の説明は古い (truncate が全プールに書く、FUSE は単一スレッド)。
- 影響: ミラーの方針 (複製の種類やチェックサム) を変えると、5 か所以上を直す必要がある。EXIF の回転は rebuild_worker の内部の判定に依存している。
- 過去の決定: `rebuild_worker.rs:12`「Two paths, deliberately」と rotate-touches-mtime-2026-09-21.md。FUSE と API の 2 本が意図的なのは分かるが、EXIF の回転は抽象を素通りしている。

### AR-18 `Storage` 構造体の責務が混ざり、派生物の種類が散らばり、オンラインの判定が半分の関数にしか効いていない

- 分類: 破綻・拡張性 / 重さ: 中 / 確度: 確認済み (プールが戻らない件は手でも確認)
- 根拠:
  - 1 つの構造体 (`storage/mod.rs:713-976`) に、置き場所の決定・pending・プールの識別・派生物のパス 8 種・容量・ベンチマーク (FUSE のマウントのベンチマークも) が入っている。
  - 派生物の名前と拡張子の一覧が 2 か所にある: `storage/mod.rs:396-532` (446 は [webp, webm, mp4])、`api/photos/preview.rs:335,385-399,839-843,886,895`。`delete_physical_file` (`storage/mod.rs:586-611`) は、顔の切り抜きとフォールバックのディレクトリを知らない。
  - PA-98 の `online_pools` を通らずに `self.pools.read()` を直接見る関数が 6 つある (`:427,441,463,477,491,514`)。そのうち 2 つは書き込みに使う。
    - AI チャットの添付は全プールに書く (`ai_chat/persistence.rs:186-208`)。
    - ai-chat-uploads は、オフラインかどうかに関係なく先頭のプールを選ぶ (`ai_chat/uploads.rs:60-67`)。
  - `run_full_benchmarks` は、`self.pools` を `online_pools()` のスナップショット (`:717`) で並べ替えて置き換える (`:857`)。`refresh_pool_health` (`:188`) は `self.pools` だけを回るので、起動時にオフラインだったプールは、プロセスが生きている間ずっと一覧から消える。
- 影響:
  - 派生物の種類を 1 つ足すと、4〜5 か所を直す必要がある。
  - マウントされていないプールのマウントポイント (ルートのファイルシステム) に、添付が書かれる (PA-98 と同じ種類)。
  - プールが戻ってきても、使われない。
- 過去の決定: PA-98 (プールの識別)。

### AR-19 アップロードの受け取りの手順を 4 つの入口がそれぞれ並べ、一時保存の実装も 3 つある

- 分類: 複数経路 / 重さ: 中 / 確度: 確認済み
- 根拠:
  - 入口: multipart (`api/upload.rs:15-225`)、チャンクの finish (`:536-680`)、共有のアップロード (`api/shares.rs:2088-2290`)、WebDAV の PUT (`api/webdav.rs:1567-1642`)。
  - 一時保存: combine_chunks (`upload.rs:1033-1105`)、StagedBody (`:1252-1325`)、共有の受信ループ。
  - 共有のアップロードは upload_file の受信ループ (約 60 行) の写しで、違いは sync_all の代わりに flush であること。
  - WebDAV の新規の PUT は plan と commit を通らない。
  - finalize_uploaded_file の `_is_binary` 引数 (`upload.rs:1116`) は使われていない。それなのに、この値のために 4 か所で先頭のバイトを判定している。
- 影響: ディスクの残量の確認などを変えるとき、3 つの受信の実装を直す必要がある。
- 過去の決定: なし。

### AR-20 スキーマの変え方が 2 通り同居している。設定の DB はマイグレーションの外にある

- 分類: 破綻・一時しのぎ / 重さ: 中 / 確度: 確認済み (dev の今の DB は見ていない)
- 根拠:
  - 書いてあることと実態が違う。`stores/db.rs:30-35` は「0001 しか無い」、`0001_init.sql:5-6` は「0002・0003 を足さない」と書くが、0002〜0006 がある。
  - 0001 と番号付きの重なり方がばらばら。
    - 0003 は 0001 と重複している (CHECK)。
    - 0002・0004・0005・0006 は 0001 に入っていない。
    - 0001 には、0002 が消す `idx_task_queue_claim` (`0001:591`) がまだある。
  - 0003 の後に、0001 だけに入れた変更がある: SR-12 の content_writer_uid、SR-48 の auth_sessions、SR-13 の索引。security-review-fixes-2026-10-06.md:243,397 に「今の dev の DB には無い。手で SQL を流すか作り直す」とある。
  - `stores/config_store.rs:16-47` は、別のファイル・自前の DDL・呼ぶたびに作る接続・起動のたびに走る一回限りのデータ移行を持つ。`stores/db.rs:12`「Stores never carry DDL themselves」と食い違う。
- 影響: 本当のスキーマは、0001 と 0002〜0006 を合わせて読まないと分からない。変更ごとに「新しい DB にだけ効く」か「既存の DB にだけ効く」かを選ぶ運用になる。手で SQL を流し忘れると、書き込みのたびに「列が無い」のエラーが出る。
- 過去の決定: 「DDL は 0001 を直接書き換える (2026-09-20)」と、0004・0005 のコメント「dev の DB にも要るので番号付き」。2 つの方針が変更ごとに混ざっている。

### AR-21 `blobs` 表に、中身の id とディレクトリの URL の id の 2 つの意味が重なっている

- 分類: 破綻・未使用 / 重さ: 低 / 確度: 確認済み
- 根拠:
  - ディレクトリにも file_uuid を振る (`vfs/dir.rs:178-192`、`object_storage_backend.rs:538-560`)。save_inode_in は、uuid があれば必ず blobs に行を作る (`metadata_store_sqlite.rs:586-592`)。
  - ミラーの見回りの list_blob_ids (`:1252-1263`) がディレクトリも 1 つずつ stat する。
  - blobs.size は inodes.size の写しで、2 か所で手で合わせている (`:586-592`・`:765-769`)。読むのは photo_asset_view の COALESCE だけ。blobs.created_at は誰も読まない。
- 影響: blob を列挙する機能は、毎回ディレクトリを除く必要がある。size の更新の経路を足すと、2 か所目を忘れうる。
- 過去の決定: db-redesign の段 3 (blobs の導入) と W-6 (URL の uuid を mkdir で振る)。

### AR-22 「物理ストレージ」を「file_uuid が数字だけ」で判定する規約が、今のどのバックエンドとも合わない

- 分類: 一時しのぎ・未使用・複数経路 / 重さ: 中 / 確度: 確認済み (古いデータに数字だけの uuid が残っているかは見ていない)
- 根拠:
  - 判定する側:
    - バックエンド: `api/util.rs:173-188`、`api/files.rs:2551,2563-2566`、`workers/thumbnail_worker.rs:153,542`、`photo_store/assets.rs:1109-1114,1149-1153` (SQL の GLOB)、`AssetVisibilityFilter.physical_storage_bypass`、`ai_chat/rag_search.rs:1010`、`api/photos/search_unified.rs:208`、`image_upscale_worker.rs:1070`
    - フロント: `FullPreviewOverlay.tsx:274`、`TgaPreview.tsx:19`、`DdsPreview.tsx:16`、`VideoPlayer.tsx:157`、`ThreeDPreview.tsx:74`、`AudioAnalysisPlayer.tsx:166` (`/^\d+$/`)
    - 同じ名前で別の意味: `Thumbnail.tsx:30`、`FileDetailsSidebar.tsx:543` (`storage_mode === 'FileSystem'`)
  - 生成する側: fs は `00000000-0000-0000-0000-<16 進>` (`local_fs_backend.rs:76-78`)、Google Drive は Drive の id、object は UUID v4。数字だけの uuid を作るバックエンドは無い。
  - Inode には `storage_mode` という型付きの事実がある (`common/inode.rs:106`)。
  - 同じことを `photo_event_worker.rs:594-597` は `get_storage_mode_ino` で判定している。
- 影響: セキュリティに関わる切り替え `FS_PHYSICAL_STORAGE_ACL_BYPASS` が実際には何もしない。サムネイルの 501 の分岐にも到達しない。物理ストレージでもサムネイルを作るようになったら、15 か所前後を直す必要がある。
- 過去の決定: `api/util.rs:181-184` (単一テナント向けのオプトイン)。

### AR-23 名前の接頭辞や特別な値で「種類」を表している

- 分類: 一時しのぎ・未使用 / 重さ: 低 / 確度: 確認済み
- 根拠:
  - `.noscan_benchmark` の接頭辞で、裏の処理から外す。作る所は `storage/mod.rs:867` (利用者に見えるマウントの直下に書く)。判定するのは `vfs/file.rs:678-688` (FileModified だけを止める)、`rag_event_worker.rs:249,324,430`、`rag_reconcile_worker.rs:188`。サムネイル・写真・メディア・rebuild のワーカーは判定しないので、FileCreated と FileDeleted は届く。
  - inline_pattern の一般化の痕跡がある。
    - 実際に設定される値は 0 だけ (`vfs/file.rs:130,274`)。0 以外を前提にした分岐 (`vfs/attr.rs:156-163`) と、「For now」の分岐 (`vfs/file.rs:542-560`) が残る。`util::is_uniform` は呼び手が 0。
    - inline のファイルは uuid を持たないので、`/files/{uuid}` で扱えず、RAG も 3 か所で読み飛ばす。FUSE だけの表現が、スキーマ・InodeContent・object の open と materialize・ワーカーにまで漏れている。
- 影響: 除外したい裏の処理を 1 つ足すたびに、文字列の判定を写すことになる。FUSE で `touch` や `truncate -s` をしたファイルは、Web から開けない可能性がある (推測)。
- 過去の決定: PA-323 (`.noscan_benchmark`)、PA-128・PA-131 (inline)。

---

## HTTP API と認証

### AR-24 未認証の共有のモードが 3 つの方式で書かれ、公開ルートは内部のルートを手で写している

- 分類: 破綻・拡張性・複数経路 / 重さ: 高 / 確度: 確認済み (地図の 404 は手でも確認。ブラウザでは見ていない)
- 根拠:
  - バックエンド:
    - `api/shares.rs:1687-1871` の公開ルーターは 45 ルート。所有者側の写真のルート 40 本のうち 24 本を写し、そのうち 11 本 (`:3327-3453`) は 403 を返すだけ。ラッパの群は `:3582-4167`。
    - URL の形が 2 通りある。内部は `/files/:uuid/<sub>`、公開は `/shares/:token/<sub>?uuid=`。path と subpath の使い分けには「Historical split」とコメントがある。
    - 委譲の方式も 2 つある。合成した owner_headers で内部のハンドラを呼ぶ所が 27 か所 (`:1335-1349` の `ScopedShare::mint` が X-User-ID を合成する)。ほかは、権限を確かめた後でサービスの関数を呼ぶ。
    - 共有のフォルダの一覧は、子の型に `PublicShareInfo` (共有そのものの情報の型) を流用し、has_password・expires_at・allow_write などにダミーの値を詰める (`:3616-3641`)。
  - フロント:
    - ビューアは `fe/components/FileExplorer/Viewers/Common/fileUrls.ts` の 12 関数がそれぞれ `if (shareToken)` で分かれ、`FullPreviewOverlay.tsx` にもその場の分岐が 11 か所ある。
    - 写真は `PhotoExplorer.tsx:153` で apiBase を差し替える。`${apiBasePath}/…` が Photos の中に 54 か所あり、共有の判定 (`isSharedGallery` 32、`canEditPeople` 7、PeopleWorkspace の `groupsAvailable`・`canEdit` 37) が散らばっている。
    - ファイル一覧は `fe/pages/SharedView.tsx` が自前で書く (AR-84)。
    - ビューアへの共有トークンの渡し方は 3 経路ある (ShareProvider のコンテキスト、`resolveViewerProps` が自動で混ぜる、propsMapper が明示で渡す。最後のものは 66 行のうち 52 行)。生の URL の組み立て関数を import するファイルが 54、`useFileUrls` を使うファイルが 19。
- 何が起きているか: 写しはすでにずれている。
  - 共有ギャラリーの地図のボタン (`PhotoFilterBar.tsx:426`) は、`MapAreaPicker.tsx:101` で `${apiBasePath}/places` を GET する。公開側に `photos/places` は無いので 404 になり、`:108` の catch が握りつぶす。
  - 所有者側の `GET photos/assets` は W-5 で外したが、公開側の GET (`shares.rs:1773`) は呼び手の無いまま残る。
  - 合成したヘッダで内部の削除を呼ぶので、共有の訪問者の削除が、監査に作成者の操作 (uid は作成者、gid は 1000) として残る (`api/files.rs:3550,3599`)。アップロードは "Upload (Share)" と token を残す。
- 影響: ビューアや写真のエンドポイントを 1 本足すと、内部のルート・公開のルートかダミーのハンドラ・ラッパ・フロントの対応表 2 か所・コンポーネントの共有の判定を直す必要がある。どれか 1 つを忘れると、共有のビューでだけ黙って 404 になる。
- 過去の決定: `shares.rs:1777-1778`「所有者のギャラリーと同じ形にして、1 つの PhotoExplorer が送れるようにする」。`shares.rs:1304-1316` (W-15) の ScopedShare で範囲の確認の漏れはコンパイルエラーになった。ただ、身元をヘッダで渡す方式と URL の二重の構造は残った。

### AR-25 呼び手の身元をリクエストのヘッダ X-User-ID で渡し、取り出し方が 4 系統ある。公開のルーターはミドルウェアの外にある

- 分類: 破綻・複数経路・未使用 / 重さ: 高 / 確度: 確認済み
- 根拠:
  - auth_middleware が、X-User-ID と X-User-Is-Admin をリクエストのヘッダに書く (`api/mod.rs:1562-1571,1638-1649,1679-1684,1722-1731`)。
    - X-User-Is-Admin はどこでも読まれない。管理者かどうかは `is_admin_uid` で 30 か所が引き直す。
    - X-Role はミドルウェアが消すだけ。ai-worker の `backend_headers(admin=)` には admin=True で呼ぶ所が無い。
  - 取り出し方:
    - `extract_uid` (欠けていれば NOBODY_UID): 59 か所
    - `try_extract_uid` (欠けていれば 401): 8 か所
    - `AuthUid` 抽出子: `api/ai_chat.rs` の 10 か所だけ
    - `VisibleInode` 抽出子: `api/media_meta.rs` の 7 か所だけ
  - 公開のルーター (shares・pages・config・branding) は auth_middleware より後に登録され、ミドルウェアの外にある。クライアントが送った X-User-ID は剥がされずに届く。守っているのは「公開のハンドラは extract_uid を呼ばない」という約束と、Caddy の `header_up -X-User-ID` だけ。
  - 公開かどうかを、ルーターの構成とミドルウェアの文字列の前方一致で二重に持つ。`/api/auth/*` と `/api/wopi/*` はミドルウェアの内側に登録したうえで、starts_with で素通しする (`api/mod.rs:995-1018,1696-1700`)。サブルーターの組み方も 3 通りある (直接 158 本、merge、with_state を付けて merge)。
- 影響:
  - 公開のルートに extract_uid を 1 つ足すと、Caddy を通らない経路 (`FS_API_BIND_HOST` を開けた構成、同じホストのプロセス) から任意の uid を名乗れる。
  - `/api/auth/` の下に認証の要るルートを足すと、内側に登録しても素通しになる。
  - 管理者の印が「ヘッダ」と「is_admin_uid」の 2 つに見え、読み手がどちらが正しいかを判断できない。
- 過去の決定: `api/util.rs:22-31` (NOBODY_UID と「New handlers should take AuthUid」、remaining.md 13)。新しい方式は作られたが、移行が止まっている。

### AR-26 ワーカー専用の API とブラウザ用の API が同じ `/api/v1/internal` にあり、「ワーカー専用か」をハンドラごとに別の方法で判定している

- 分類: 破綻・複数経路 / 重さ: 高 / 確度: 確認済み (セキュリティとしての評価は対象外)
- 根拠:
  - Caddy は `/api/v1/internal*` への直接の要求を 404 にする。しかし `/api/fs` からの書き換え (async-setup.sh:3906-3907) で、ワーカー専用のものを含む全ルートにブラウザから届く。
  - ワーカー専用の判定は、ハンドラの冒頭に手で書いた `ensure_internal_request` で 22 か所 (tasks.rs 14、media_jobs.rs 3、logs.rs、system.rs:140、`api/photos/assets.rs:47`、`search_unified.rs:939`)。
  - 同じ「インデックスの結果の書き戻し」でも判定が違う。index-result と caption-frames は内部トークンで、transcription・frame-captions・image-caption の POST (`api/media_meta.rs:226,319,413`) は、そのファイルへの Write を呼び手が持つか (check_writable) で判定する。
  - 内部トークン付きの要求は、X-User-ID を省くと uid 0 として通る (`api/mod.rs:1562-1571`)。
- 影響: ワーカー用のルートを足すときに `ensure_internal_request` を書き忘れると、ログイン済みの全利用者が `/api/fs/...` から呼べる。どのルートがどの層 (公開・利用者・管理者・ワーカー) かは、ルーターを見ても分からず、ハンドラの本文を読むしかない。
- 過去の決定: `api/util.rs:496-499`、`api/tasks.rs:16-22`「ミドルウェアは全ログイン利用者を通すので、ハンドラで確認する」。意図した選択だが、分類をルーターの構成で表していないので、追加のたびに事故の余地が残る。

### AR-27 `/api/fs` を `/api/v1/internal` に書き換える知識が 5 か所にあり、バックエンドが応答の中に書き換え前のパスを埋めている

- 分類: 破綻・拡張性・複数経路 / 重さ: 中 / 確度: 確認済み
- 根拠:
  - 書き換え: `apps/frontend-web/vite.config.ts` の proxy の rewrite と、async-setup.sh:3906-3908 の `uri replace`。中継の表も、Caddy の `CADDY_PROXY_ROUTES` (async-setup.sh:3859-3958) と Vite の `server.proxy` (vite.config.ts:323-410) の 2 つ。
  - `fe/lib/api/paths.ts:16` の `FS_ROOT`、`apps/mobile-app/lib/services/api_client.dart:33-36`。
  - バックエンドが `/api/fs/...` の URL を自分で組み立てて返す所が 11 か所: `api/photos/mod.rs:527-536`、`api/photos/places.rs:274`、`workers/image_upscale_worker.rs:581-583`、`ai_chat/prompt.rs:646-648`。
  - `bootstrap/setup.rs:256` のルート `/api/fs/config` には、書き換えが先に起きるので要求が届かない。
  - `scripts/check-proxy-routes.sh:29-33` が比べるのは、2 つの表の先頭部分の集合だけ。書き換え先・本文の上限・ヘッダの剥がし・ブロックするパスは比べない。Vite の既定のバックエンドは 3000 で、`FS_API_PORT` に従わない (vite.config.ts:246-247)。
- 影響: 公開の接頭辞を変えると、プロキシ 2 か所・フロント・モバイルに加えて、Rust の 4 ファイルも直す必要がある。経路を 1 つ足すと 2 つの表を直し、Vite の側の挙動の違いは検査をすり抜ける。
- 過去の決定: PA-163 (async-setup.sh:3859-3864)。

### AR-28 `/share` のページは、バックエンドがフロントのビルドの成果物を決め打ちのパスで読んで組み立てる。dev と本番で経路が違う

- 分類: 破綻・一時しのぎ / 重さ: 中 / 確度: 確認済み
- 根拠:
  - `api/shares.rs:779-786` の `load_frontend_index_html` は、`../frontend-web/dist/index.html` など、カレントディレクトリからの相対パスを含む 5 つの候補を順に試す。
  - async-setup.sh:3018-3020 が、そのために `dist` のシンボリックリンクを張る。
  - CSP の文字列は 3 か所にある: async-setup.sh の `SPA_CONTENT_SECURITY_POLICY`、vite.config.ts:63、`shares.rs:776`。Rust のテスト (`shares.rs:5135-5160`) と TS のテスト (`fe/__tests__/caddyFrontendPolicy.test.ts`) が、それぞれ片側ずつ突き合わせる。
  - DEV_MODE の Caddy (async-setup.sh:4116-4122) は `/share` を Vite へ送る。
- 影響: フロントのビルドの出力先や index.html の形を変えると、Rust の候補のパスと async-setup.sh のリンクも直す必要がある。dev ではこの経路を通らないので、共有のページの HTML は本番でしか確かめられない。
- 過去の決定: async-setup.sh:3864・3018 のコメントだけで、理由は書かれていない。

### AR-29 ファイルの配信の Range の応答を、5 つの経路がそれぞれ組み立てている

- 分類: 複数経路 / 重さ: 中 / 確度: 確認済み
- 根拠:
  - `api/files.rs:1597-1668`、`api/webdav.rs:1405-1500`、`api/pages.rs:45-86`、`api/ai_chat.rs:245-310`、`api/photos/preview.rs:530-565`。
  - パーサは `common::http::parse_byte_range` に統一済み。ai_chat.rs:251 は `preview.rs:486` の別名を経由して使う。
  - ETag と HEAD を扱うのは WebDAV だけ。`api/files.rs:1489` のコメントは「same ETag」と書くが、本文は ETag を付けない。
- 影響: キャッシュや Range の扱いを変えるには、5 か所を直す必要がある。
- 過去の決定: なし。

### AR-30 公開のリンク (共有と公開ページ) の仕組みが 2 回実装されている。エスケープとエンコードも重複している

- 分類: 複数経路 / 重さ: 中 / 確度: 確認済み
- 根拠:
  - パスワードの確認: `api/shares.rs:3521-3580` と `api/pages.rs:577-640`。レート制限のキー・照合・失敗の記録・署名付きの Cookie・Set-Cookie まで同じ手順。
  - Cookie の確認: `shares.rs:899-925` と `pages.rs:642-671`。
  - HTML のエスケープが 4 つある (`api/util.rs`、`shares.rs:568`、`pages.rs:731`、`pages.rs:522` のクロージャ)。`pages.rs:522` は `'` を逃がさない。パーセントエンコードは、同じ文字集合の実装が 3 つある (`webdav.rs:125`、`util.rs:849`、`webdav.rs:617,2054`)。
- 影響: パスワード付きのリンクの方針 (Cookie の属性、試行の回数) を変えるときは、2 か所を直す必要がある。
- 過去の決定: `api/util.rs:5-10`「期限は 1 実装に」。期限の判定 `is_expired` だけは 1 本になっている。

### AR-31 アルバムの共有を、合成した inode (1<<62 + album_id) で表している

- 分類: 一時しのぎ・破綻 / 重さ: 中 / 確度: 確認済み
- 根拠: `api/shares.rs:983-1115` (ルートの inode の属性を借りて偽の Directory を作る)、`album_share_id` と `photo_album_id` で分岐する所が 24 か所、ZIP のダウンロードのアルバム専用の経路 (`:3757-3774`)。
- 何が起きているか: 「バックエンドは (idx+1)<<48 未満の番号しか使わない」という暗黙の前提に依存している。
- 影響: 共有に機能を足すたびにアルバムの分岐を書く必要がある。owner_headers で内部のハンドラに渡すと、get_inode が None になる。
- 過去の決定: `shares.rs:983-985`。

### AR-32 rich metadata を作るきっかけが 4 種類あり、GET で抽出して保存もする。フロントも取得と解釈を 2 か所で行う

- 分類: 複数経路・一時しのぎ / 重さ: 中 / 確度: 確認済み (別のファイルのメタデータを使う件は推測)
- 根拠:
  - バックエンド:
    - アップロードの 4 経路は同期で抽出する (`api/upload.rs:158,615`、`api/shares.rs:2239`、`api/webdav.rs:1600`)。AI の取り込みは None を渡し、上書きの 5 経路は更新しない。
    - GET `/metadata/rich` (`api/media_meta.rs:451-536`) は、保存値が無いか Gerber の情報が欠けていれば抽出して DB に書く (493-498 に Gerber の特例の if)。写真と動画では、GET の中で `ensure_media_metadata` を呼ぶ。同じ関数を公開の共有からも呼ぶ。
    - ワーカーでも抽出する (media_metadata_event_worker、thumbnail_worker の ZIP)。
  - フロント:
    - サイドバーのフック (`useSidebarFileDetails.ts:291`) が取得し、FileExplorer が prop で渡す。オーバーレイは prop が無いときだけ自分で取得する (`FullPreviewOverlay.tsx:476-495`)。オーバーレイの中の 2 回の `findViewer` は、別の入力 (`:196` と `:821`) を見る。
    - タグの取り出しと FPS・ビットレートの整形を、`FileDetailsSidebar.tsx:383-500` と `MediaInfoSheet.tsx:316-371,1205-1260` で別々に実装していて、キーの一覧もずれている (Lens と LensID など)。
    - 同じペイロードの型が 4 つある。
    - アーカイブの一覧も、FileExplorer (`archive/list`) とオーバーレイ (`archive/contents`) が別々に読む。バックエンドには同じハンドラの別名が 3 つある (`api/mod.rs:466,470,474`)。
- 影響: 値がいつ新しくなるかが、書き込んだ経路で決まる。読み取りの要求が書き込みを起こす。タグのキーを足すと 2 か所を直す必要があり、サイドバーと情報シートで違う値が出うる。
- 過去の決定: media-job-queue-2026-09-16.md「派生物はパイプラインだけで作る」。rich metadata はその対象から外れたまま。負荷の面は SD-8。

### AR-33 API のファイルの中で責務が混ざっている

- 分類: 破綻 / 重さ: 中 / 確度: 確認済み
- 根拠:
  - `api/mod.rs` (本体 1,745 行): ルーター (417-1070)、認証のミドルウェア (1503-1744)、WebDAV の LDAP ログイン・キャッシュ・試行制限 (1182-1477)、ブランディング (1103-1180。`branding.rs` とは別)。OIDC は `auth.rs` にあり、認証が 2 ファイルに分かれている。
  - `api/files.rs` (本体 3,780 行): ハンドラの間に、サムネイルの生成 (3D 用の仮の画像の線描きを含む)、アーカイブの形式の解析 (654-925、2963-3113)、ROM の判定、ZIP のストリーム、ディレクトリのサイズのキャッシュがある。
  - `api/system.rs`: Collabora の cool.html の中継 (276-668) が `wopi.rs` と離れている。
- 影響: ある関心事 (Collabora の連携、認証) を変えるとき、どのファイルを触るかが分からない。
- 過去の決定: なし (既知: remaining.md 28 は巨大なコンポーネントをフロントについてだけ扱う)。

### AR-34 HTTP クライアントの作り方と内部トークンの付け方が、呼ぶ側ごとに違う

- 分類: 複数経路・破綻 / 重さ: 中 / 確度: 確認済み
- 根拠:
  - 本番のクライアントを作る所が 15 か所 (builder 11、`Client::new` 4)。static のクライアントが 4 つ (`auth.rs:29`、`places.rs:59`、`embedding_native.rs:195`、`openai_compat.rs:89`) と `ApiState.ai_client` の 2 系統。リダイレクトを止めているのは `ai_client_builder` と `auth.rs:34` だけ。
  - `common/http.rs:1-8` は「既定のヘッダに載せるので、呼ぶ側での配線は要らない」と書く。それでも `X-Internal-Token` を要求ごとに手で付ける所が 22 あり、多くは既定のヘッダを持つクライアントに二重に付けている。
    - 内訳: startup_benchmarks.rs 8、photo_index_worker.rs 6、status_payload.rs:169、service_health.rs:124、gpu_group.rs:84、photo_embedding.rs:73、transcription.rs:180、media_jobs.rs:499、rag_index_worker の backend.rs:146 と mod.rs:538
  - `gpu_group::unload_service` などは token を引数で受け取り、チャットは `&None` を渡す (`ai_chat/media.rs:777-813`)。
  - 定数 `INTERNAL_TOKEN_HEADER` (`common/http.rs:13`) は使われず、ヘッダの名前は 25 か所の文字列リテラル。
- 影響: 宛先の種類 (AI サービス・自分のバックエンド・第三者) とクライアントの対応が無く、トークン・リダイレクト・タイムアウトを呼ぶ側が毎回決めている。
- 過去の決定: `common/http.rs:1-8`。セキュリティの面は SD-45・SD-72 で、根はここ。

### AR-35 画面と返答の言語を、バックエンドが場所ごとにばらばらに持っている

- 分類: 拡張性・一時しのぎ / 重さ: 低 / 確度: 確認済み
- 根拠:
  - API の文言: `api/ai.rs:429-433,603-651` は日本語に固定、`api/shares.rs:614-631` と `api/pages.rs:740-770` は `is_ja` の三項、`api/pages.rs:519-548` の一覧の HTML とインラインの CSS は英語に固定。
  - チャット: `ai_chat/runtime.rs:1053-1058` は英語の画面でも「日本語で最終回答」と指示する。`runtime.rs:1033-1051` と `loop_guard.rs:187-205` の催促は日本語だけ。画像の説明の指示も日本語に固定 (`attachments.rs:195-199`、`provider.rs:213-217`)。
  - `runtime.rs:1060-1071` の `is_generic_help_reply` は、モデルの出力を決まった文字列で照合して「何かお手伝い…」型の返答を見つける。
- 影響: 英語で使う人に日本語の催促が混ざる。3 つ目の言語を足すには、バックエンドの三項を全部直す必要がある。フロントの locales を通らないので、翻訳の漏れも検査できない。
- 過去の決定: `ai_chat/language.rs:1-11`「切り替えるのは返答の言語の指示だけ」。それを個々のメッセージを作る側に任せたので漏れが出ている。

---

## 設定

### AR-36 設定 1 つが、並行する 5 つの構造体と手書きの写し 6 本を通る。UI で変えられる設定は 2 言語の 13 ファイルに触る

- 分類: 破綻・拡張性・複数経路 / 重さ: 高 / 確度: 確認済み
- 根拠:
  - ほぼ同じ形の構造体が 5 つある: `Config` (50 フィールド、`common/config.rs:668-734`)、`AppConfig` (48、`common/app_config.rs:14-133`)、`PatchConfig` (48、`api/config.rs:346-402`)、`SetupPayload` (47、`bootstrap/setup.rs:115-186`)、`SetupDefaultsResponse` (48)。
  - 手書きの写しは 6 本、合わせて約 1,100 行:
    - `Config::load_from_env` (`config.rs:787-960`)
    - `ConfigStore` の load と save (`config_store.rs:86-358`。キーの名前を文字列で 2 回ずつ書く)
    - `apply_config_to_app` (`api/config.rs:8-149`)
    - `update_config` (`api/config.rs:432-721`、`if let Some(val) = payload.x` が 48 個)
    - `main.rs:239-325`
    - `get_setup_defaults` (`setup.rs:422-581`)
  - 値の正規化も写しごとに繰り返す。動画の CRF の clamp が 6 か所、WebP の品質の clamp が 2 か所、フレームの間隔の検査が 4 か所。
  - フロント:
    - `fe/types/config.ts` (型と既定値)、`UnifiedConfigForm.tsx` (1,261 行、34 欄を手で並べる)、en/ja の翻訳。
    - 値の検査も `fe/services/configService.ts:175-310` の `validateUnifiedConfig` (英語の固定の文言で i18n を通らない) と Rust の 2 か所。CRF は、TS が拒否し、Rust は丸める。
  - 実例: `code_sandbox_enabled` は 13 ファイル約 20 か所、`ai_chat_ytdlp_enabled` のコミット 30f14972 も 13 ファイル。
- 何が起きているか: `Config` は serde を持ち、`overlay` と `overridden_keys` (`config.rs:1021-1050`) は serde_json で汎用に合成している。それでも DB の読み書き・PATCH・既定値の当て込み・セットアップの結果の写しは、フィールドを 1 つずつ手で書いている。
- 影響:
  - `ConfigStore` の save だけ忘れると、UI で変えた値が再起動で消える。`PatchConfig` を忘れると UI から変えられず、`apply_config_to_app` を忘れると GET /config に既定値が出る。
  - `Option` のフィールドの写し忘れは、コンパイラが見つけず、黙って None になる。
  - 公開のシェルの設定に出す項目なら、さらに `ShellConfig` と `PublicShellConfigResponse` (`api/config.rs:321-336`) も直す必要がある。
- 過去の決定:
  - 「設定の追加は表に 1 行」は env の名前については正しいが、UI で変えられる設定には当てはまらない。メモに記録した「9 ファイルのチェーン」はバックエンドだけの数え方。
  - `config.rs:595-597` は、`external_services` を「設定の連鎖をもう一度通さないため」に JSON 1 本にした。`ai_endpoints` と `backends` も JSON の文字列。連鎖の重さを JSON の塊で避けていて、塊の中身は型で検査されない。

### AR-37 同じ設定値でも、読み手ごとに既定値と層の重ね方が違う

- 分類: 破綻・複数経路 / 重さ: 高 / 確度: 確認済み (キーが DB に無い構成がどれだけあるかは推測)
- 根拠:
  - 重ね方が 5 系統ある。
    1. main の起動時 (`main.rs:179-208`)
    2. `resolve_app_config` (DB > env 全部 > `AppConfig::default`、`api/config.rs:191-198`)
    3. 各所の `config_store.load()…unwrap_or(x)`
    4. `resolve_config_bool` 系 (DB > env > 直書きの既定)
    5. rag_index_worker の `RemoteFlags::default` と、キーの名前の文字列で拾う `fetch_remote_flags` (`rag_index_worker/config.rs:84-238`)
  - `ai_processing_enabled` は、キーが DB に無いときの扱いが割れている。
    - false: `ConfigStore::ai_processing_enabled` (`config_store.rs:72-78`)。これを見るのは RAG のイベント・見回り (`rag_event_worker.rs:60,77,122`、`rag_reconcile_worker.rs:55`) と、写真の起動時の走査・再インデックス (`api/photos/assets.rs:630-691`)。
    - true: `photo_index_worker.rs:1645-1648,1674`、`startup_benchmarks.rs:326-329`、`AppConfig` (`app_config.rs:97-98`)、`RemoteFlags`。
    - 写真の photo_index を積むコードは 2 本あり、payload の 10 欄は字面まで同じ。FsEvent の側 (`photo_event_worker.rs:637-686`) は AI 処理の設定を見ずに積む。
  - `photo_explorer_enabled.unwrap_or(true)` を書く読み手が 11 か所ある (`ai_chat/config.rs:50` だけが env も見る)。
  - 同じ関数の写し: `media_conversion_enabled` (`ai_chat/config.rs:41`・`api/convert.rs:19`)、`image_upscale_enabled` (`ai_chat/config.rs:45`・`api/ai.rs:36`)。写真のプレビューの設定 4 項目は、実行時にも env を読み直す (`api/photos/preview.rs:288-300,454-480`)。
  - 既定値の突き合わせのテスト (`app_config.rs:373-448`) は、3〜5 の直書きの既定を見ていない。
  - 既定値は Python・Rust・コンテナ側のスクリプトにも重ねて書かれている。
    - Python の `os.getenv(名前, 既定)` のうち 17 件、Rust で既定値を直書きして env を読む 77 件が、設定の表と同じ名前。
    - `PHOTO_IMAGE_EMBEDDING_MODEL` は 5 か所 (表 402、`ai_worker_common.py:64`、`face_worker.py:512,908`、`photo_embedding.rs:25`)。
    - `FS_COLLABORA_INTERNAL_URL` は Rust では 28080 に固定、表は `APP_SERVICE_PORT` から作る。
    - `FS_THUMBNAIL_FFMPEG_HWACCEL` と `RAG_FFMPEG_HWACCEL` は値の集合が同じなのに、auto の意味が逆 (`api/files.rs:306-324` はソフトウェア、`common/hwaccel.rs:53-80` は実プローブ)。
- 影響:
  - キーが未保存の状態では、起動時の走査は写真を積まない・アップロードは積む・積まれたものは実行される、の 3 通りに分かれる。RAG は止まっているのに、写真の顔検出とベクトル化はアップロードのたびに走る。
  - 写真の解析に条件を 1 つ足す (例: 時間帯の制限) と、3 か所を直す必要がある。既定値を変えるには、11 か所の `unwrap_or` を探す必要がある。
- 過去の決定: メモの「既定値の正は `AppConfig::default()` 1 か所」は、AppConfig を通らない読み手が多いので守られていない。PA-71 (`config_store.rs:68-71`「保存値をその場で読む」) で読むタイミングは揃えたが、判定する関数は 1 つにしていない。

### AR-38 「旧」とした LLM の設定 7 個が、設定の連鎖を全部通ったまま、既定のモデルの行の出どころとして生きている

- 分類: 複数経路・一時しのぎ / 重さ: 中 / 確度: 確認済み
- 根拠:
  - 7 個: `ai_chat_provider`・`ai_caption_provider`・`ollama_chat_model` (既定 "gemma4:e4b"、`app_config.rs:113-115`)・`ollama_vision_model`・`openai_chat_model`・`openai_vision_model`・`openai_temperature`。async-setup.sh:343-344,425-429 の説明はどれも「旧:」。
  - 7 個とも、Config・ConfigStore・AppConfig・PatchConfig・SetupPayload・`main.rs:309-324`・`fe/types/config.ts:144-152,236-242` を全部通る。フロントは保存のたびにこの 7 項目を PATCH する (`configService.ts:139-149`)。
  - 移行のコード (`config.rs:470-556`、`api/config.rs:150-198`) を、`resolve_app_config` が呼ばれるたびに 2 回走らせる。
  - AI サービスの接続先も、`*_SERVICE_URL` (async-setup.sh:432-435) と `AI_ENDPOINTS` の 2 系統がある。インデックスワーカーは `YOMITOKU_SERVICE_URL` で既定の OCR クライアントを作り (`rag_index_worker/config.rs:151`、`mod.rs:860`)、バッチごとに表の URL に差し替える (`scheduler.rs:587-591`)。rag-deploy.toml.example:49-52 は前者を「旧来どおり」の経路として案内する。
  - `api/config.rs:160-163` は「表の読み手は全部 `resolve_app_config` を通る」と書く。しかし生の DB の値を読む所が 3 つある (`status_payload.rs:446-448`、`photo_embedding.rs:29-40`、`photo_index_worker.rs:1919`)。
  - 互換のための処理がほかにもある: `fe/utils/chatHistoryStorage.ts` (チャットを開くたびに呼ぶ)、`fe/components/AIChat/chatPreferences.ts:16-24`、`Dashboard.tsx:453`「Older backends only have `ollama`」、`config_store.rs` が起動と保存のたびに旧キーを 5 つ消す処理。
- 何が起きているか: `AI_ENDPOINTS` の既定は空。そのため、新規の導入では旧い `ollama_chat_model` から行を合成することが、チャットの既定のモデルの決まり方になっている。合成した行は DB に残らない。
- 影響: 「旧」と書いた変数を消すと、既定の構成でモデルの行が空になる。既定のモデルを変えるには旧い欄を直す必要がある。新しい人には、どちらが正の設定か見分けがつかない。上の 3 か所の迂回は、LLM の行を読むように変えた途端に、移行する前の表を読む。
- 過去の決定: llm-model-rows-2026-09-20.md (`config.rs:483-487`「新しい形で保存された時点で何もしなくなる」)。db-redesign の「稼働系は dev だけ。移行や互換は書かない (2026-09-20)」と食い違う。

### AR-39 env の読み方の規則が、ファイル単位の除外と別名で崩れている

- 分類: 破綻・複数経路 / 重さ: 中 / 確度: 確認済み
- 根拠:
  - `common/env.rs:18-19` と `:262-270` のテストは、`src/common/config.rs` を「起動時だけ」としてファイルごと除外している。ところが `Config::load_from_env` は `resolve_app_config` から実行時に呼ばれる (呼び出しは 18 か所)。
    - 1 回の呼び出しで約 50 個の env を読み、`migrate_llm_rows` を 2 回走らせる。
    - `config_env` (`config.rs:985-994`) と `default_ai_endpoints` (`:558-583`) は、キャッシュを通さず `std::env::var` を呼ぶ。
    - bool の綴りを誤った env が 1 つあると、設定を読むたびに同じ warn が出る。
  - env.rs が意味ごとに名前を分けたヘルパを、各モジュールが旧い名前で別名にしている。

    | 別名 | 実体 | 場所 |
    | --- | --- | --- |
    | `env_bool` | `env_opt_in` | `rag_index_worker/config.rs:134-136`、`image_upscale_worker.rs:164` |
    | `env_usize` | `env_positive_usize` (0 を断る) | 同上 |
    | `env_usize` | `env_optional_usize` (Option を返す) | `ai_chat/config.rs:122` |
    | `env_flag_enabled` | `env_opt_out` | `ai_chat/util.rs:31` |
    | `env_string` | `env_optional_string` (env.rs の同じ名前の関数とは別物) | `native_binaries.rs:82` |

    ほかに `config.rs:1001` に、厳密に読む自前の `env_bool` がある。
  - 同じ env を別の解釈で読む所がある。`AI_EMBEDDING_NATIVE_BATCH`・`GPU_LAYERS` などは、`rag_search.rs:946-950` が 0 を受け、`rag_index_worker/qdrant.rs:97-113` が 0 を断る。`WHISPER_CPP_NO_GPU` は `whisper.rs:294` と `native_binaries.rs:1003` で読む。
- 影響: config.rs に実行時の env 読みを新しく書いても、規則のテストは通る。コードを別のモジュールへ移すと、見た目が同じ呼び出しの意味が黙って変わる。`GPU_LAYERS=0` は、チャットの検索側では 0、インデックス側では既定の 999 になる。
- 過去の決定: env.rs の規則 (remaining.md 26)。`rag_index_worker/config.rs:131-133`「別名でこのモジュールの意味を明示する」は、env.rs の狙いを打ち消している。

### AR-40 「入れる」スイッチと「使う」スイッチが別々で、互いを導かない

- 分類: 破綻 / 重さ: 中 / 確度: スイッチが独立していることは確認済み。仕事が溜まり続けるのは推測
- 根拠:
  - 入れる側: `INSTALL_AI_YOMITOKU`・`FACE`・`CLIP`・`WHISPER`・`INSTALL_OLLAMA` (async-setup.sh:194-198)。
  - 使う側: `FS_YOMITOKU_OCR_ENABLED`・`FS_WHISPER_TRANSCRIPTION_ENABLED` (250-251)、`PHOTO_FACE_DETECTION_ENABLED`・`PHOTO_SIMILARITY_DETECTION_ENABLED`・`PHOTO_SEMANTIC_SEARCH_ENABLED` (263・269-270)。
  - 結び付けているのは source_config:894-897 の whisper の 1 件だけ。
  - 入れていないサービスも、既定のエンドポイントの表 (`common/config.rs:557-583`) は 127.0.0.1:860x を指したままで、機能のスイッチも既定で on。
  - `FS_CODE_SANDBOX_ENABLED` は管理画面で切り替えられる (`UnifiedConfigForm.tsx:685`)。しかし像を作るのは、セットアップの時点で TOML が true のときだけ (async-setup.sh:2566-2580)。
- 影響: `INSTALL_AI_FACE=false` の構成でも、顔検出の仕事は存在しないサービスへ向かう。画面で run_code を on にしても、セットアップを流し直すまで動かない。
- 過去の決定: なし。

### AR-41 誰も読まない設定と、それを見逃す設定の表の検査

- 分類: 未使用・一時しのぎ / 重さ: 低 / 確度: 確認済み
- 根拠:
  - `AI_EMBEDDING_PROVIDER` (既定 "flagembedding") と `AI_EMBEDDING_DEVICE` (async-setup.sh:345,347) は、設定の連鎖を全部通る (`config.rs:700,702,829,831`、ConfigStore、`app_config.rs:104,106`、PatchConfig、SetupPayload、`main.rs:311,313`)。しかし読む所が、バックエンド・フロント・ai-worker のどこにも無い。
  - `RAG_NATIVE_BUILD_ROOT` と `RAG_NATIVE_WORK_ROOT` (async-setup.sh:307-308) は 5 つの env ファイルに書かれる。読む関数 (`native_binaries.rs:96,100`) は呼ばれない。
  - `scripts/check-settings-registry.sh` の (b) は、これらを見逃す。
    - `*_ENV`・`ENV_*` という名前の定数があれば「読んでいる」と見なす。
    - `Config::load_from_env` が読む名前は、その値が使われるかを問わず参照と見なす。
    - async-setup.sh のどこかに名前が出れば「消費あり」とする (136-152)。
- 影響: 死んだ設定が、表・TOML のリファレンス・UI の型に残り続ける。
- 過去の決定: config-registry の検査 (b)。

---

## ジョブ基盤とワーカー

### AR-42 仕事を配る仕組みが 8 種類あり、使い分けの基準が無い。GPU と重い処理の順番待ちは 3 系統に分かれ、どれにも乗らない利用者がいる

- 分類: 破綻・複数経路 / 重さ: 高 / 確度: 確認済み (GPU で実際に重なるかは実機で見ていない)
- 根拠:
  - 仕事を配る仕組み:
    1. SQLite の耐久キュー task_queue (claim・lease・ack)
    2. FsEvent のブロードキャストを、受け手が自分の mpsc に中継する方式 (受け手 7 本)
    3. API が直接積むメモリ上の mpsc (photo_similarity・photo_search_index、`api/mod.rs:265-339`)
    4. メモリ上のジョブ表と、ジョブごとの tokio::spawn (ConversionManager・ImageUpscaleManager)
    5. media_jobs の優先度の門 (メモリ上。別のプロセスには HTTP で貸す)
    6. GPU のグループのスロット・チャットの優先・yield (SQLite に置き、HTTP で使う)
    7. 定期の見回り (reconcile) と CatchUp
    8. 起動時の走査
  - 別のプロセスに貸す順番待ちが 2 本ある。
    - media_jobs の lease: メモリ上、TTL 30 秒、10 秒ごとの heartbeat、優先度つき (`workers/media_jobs.rs:361-599`)
    - task_queue のスロット: SQLite、lease 3600 秒、heartbeat 120 秒ごと、優先度は無くチャットの優先は別の表 (`stores/task_queue_store.rs:725-887`、`rag_index_worker/scheduler.rs:607-617`)
  - どちらにも乗らないもの:
    - realesrgan (Vulkan): 自前の Semaphore (`AI_IMAGE_UPSCALE_MAX_WORKERS`) だけで動く (`image_upscale_worker.rs:302-305,490,663`)。
    - 変換の ffmpeg: CUDA・NVENC を使うが (`ffmpeg_worker.rs:656-700`)、GPU のスロットは取らず media_jobs の門だけを取る。
    - whisper サービス (rag-ai) の ffmpeg: そのプロセス自身の門で数えられる (`whisper_service.rs:268-296`)。media-jobs の API は全権の内部トークンを要求し、このサービスは AI トークンしか持たないので、借りようとしても借りられない。
  - `MediaJobGate::snapshot` (`media_jobs.rs:294-311`) に本番の呼び手は無く、門の混み具合はどこにも出ない。
- 影響:
  - gpu1 でキャプションの段がスロットを握っている間も、高解像度化が同じ GPU に載る。gpu_group の規則 (`common/gpu_group.rs:1-7`「同じグループの 2 つは同時に載らない」) が守られない。
  - 変換・サムネイル・インデックスの抽出が詰まっても、管理画面から原因が見えない。
  - GPU を使う処理を足すとき、どの仕組みに乗せるかを決める基準が無い。
- 過去の決定: media-job-gate-shared-2026-09-30.md (PA-203) は門を 1 つにまとめる狙いだったが、借りに来るのはインデックスワーカーだけになった。PA-263 は高解像度化の ImageMagick の部分だけを門に入れた。外して評価すると、「プロセスをまたいで足りない資源を分ける」という同じ問題を、2 つの仕組みが別の規則で解いている。

### AR-43 ステージ主導のバッチと、チャットの GPU 優先権が、それぞれ 2 回実装されている

- 分類: 複数経路・拡張性 / 重さ: 高 / 確度: 確認済み (チャットのモデルが VRAM に残るのは推測)
- 根拠:
  - バッチ:
    - RAG: `rag_index_worker/scheduler.rs:18-46,130-200,419-680`、`ollama.rs:545-575`
    - 写真: `photo_index_worker.rs:1753-1840,1847-1862,1980-2110`
    - `unload_group_neighbors` (`photo_index_worker.rs:1781-1840`) は、`common/gpu_group.rs:92` の `unload_group_endpoints` と同じ処理を、Ollama の `/api/ps` の解析まで自前で書き直している
    - yield の名前 `"yield:{group}"` を組み立てる所が 3 つある (`api/tasks.rs:510`、`photo_index_worker.rs:1765`、`ai_chat/runtime.rs:1317`)
  - チャットの GPU 優先権:
    - `ai_chat/runtime.rs:1159-1237` の `ChatGpuPriorityGuard`: `AI_CHAT_GPU_PRIORITY` のスイッチ、SR-68 の連続上限と休み、余韻を守る。
    - `ai_chat/media.rs:652-714` の `GroupClaim`: 定数を独自に持ち、スイッチも上限も余韻も無い。
    - 待ち方も 2 つある (`runtime.rs:1324-1335`、`media.rs:692-704`)。
- 何が起きているか: 「スロットを取る → 隣のサービスを退避 → 一定間隔で heartbeat → チャットが優先を握ったら譲る → 届かなければ返す」という手順を、2 つのワーカーが別々に書いていて、振る舞いも違う。
  - RAG は混んでいないグループを先に選び、グループが違えば同時に走らせる。写真は空いている最初のグループを取り、face → clip を 1 本ずつ流す。
  - チャットに譲るとき、RAG は譲る前と戻った後の両方でグループ全体を退避し、ホスト型の API では譲らない。写真は自分のクライアントを外すだけで、戻った後は退避しない。
- 影響:
  - スロットの規則を変えると、2 か所を別々に直す必要がある。実際、グループ単位の並行化は RAG にだけ入った。
  - チャットのメディアツール (media_transcript・video_frames) を繰り返し頼むと、SR-68 の「10 分走って 60 秒休む」規則なしにバッチを止め続けられる。`AI_CHAT_GPU_PRIORITY=off` にしても、この優先権は残る。
- 過去の決定: index-group-aware-scheduling-2026-09-21.md は RAG だけを対象にした。`media.rs:652-657` は「チャットのターンと同じ優先権」と書くが、実装は別物。

### AR-44 インデックスワーカーの「その場で処理する」経路が、子タスクの経路を丸ごと複製していて、GPU のスロットも試行回数の上限も通らない

- 分類: 複数経路・一時しのぎ / 重さ: 高 / 確度: 経路は確認済み (実機では見ていない)
- 根拠:
  - `rag_index_worker/mod.rs:348-351` に「Classification must mirror process_ingestion」とあり、`:420-438` で子を作れなければ finalize_inline に落ちる。
  - `ingestion.rs:153-180` は同じ分類をもう一度行う。`:575-680` で画像のキャプションと OCR を、`:1056-1085`・`:1302-1303` で動画のフレームのキャプションを、その場で行う。後者には from_children で止める判定が無い。
  - PA-94 で止めたのは whisper だけ (`ingestion.rs:1173-1177`)。whisper の判断の手順 (保存済みの再利用 → 字幕 → 無効なら止める → whisper) は、子 (`whisper.rs:961-1030`) とその場 (`ingestion.rs:1024-1053,1130-1190`) の 2 か所にある。その場の経路はローカルの whisper-cli を動かす (`:1191-1196`)。
  - 試行回数を使い切った子は `{"error":…}` だけを結果にする (`task_queue_store.rs:27,408-418`)。`mod.rs:122-155` は、frame_units を持たない ollama の結果を画像として扱う。
  - 独立したサービスの whisper_service が、インデックスワーカーの内部の `WhisperRuntime` を pub(crate) で借りている (`whisper_service.rs:24-26`)。
- 影響: 子の経路に入れた修正 (PA-92・93・94・140 の類) を、毎回その場の経路にも入れる必要がある。漏れると、同じ GPU の同じファイルで、守りの無い経路に落ちる。たとえば動画のキャプションの子が試行回数を使い切ると、親に `{"error"}` が届いて画像として読まれ、phase 2 がその動画をスロットなしでもう一度その場で走らせる。ワーカーを 5 回殺した動画を守りなしで再実行することになる。
- 過去の決定: 子を作れないときに「processing inline」(`mod.rs:426`) へ落とすのは意図した設計。外して評価すると、その場の経路は第 2 のパイプラインになっている。関連: SD-63。

### AR-45 タスクキューのクライアントが、同じプロセスの中 (TaskQueue) と HTTP (BackendClient) の 2 系統あり、プロトコルを手で写している

- 分類: 破綻・拡張性・複数経路 / 重さ: 高 / 確度: 確認済み
- 根拠:
  - `rag_index_worker/backend.rs:388-600` (claim・complete・fail・release・heartbeat・slots・spawn-children・complete-child・results・gpu-yield・priority) と、それに対応する `api/mod.rs:758-810` の 17 ルート、`workers/task_queue.rs`。
  - HTTP の側は 1 件ずつ claim する (`scheduler.rs:293-312`)。`task_queue_store.rs:209-226` の claim_many が直した「128 件を 128 トランザクション」が、ここには残る。
  - 待つために claim してすぐ release する (`mod.rs:1111-1148`)。2 秒のポーリング (`scheduler.rs:157-185`、`ollama.rs:560-574`)。
  - 設定の一部を `RemoteFlags` (`rag_index_worker/config.rs:84-238`) に手で写し、既定値も別に持つ。
- 何が起きているか: 写真のインデックスはキューを直接呼び、RAG のインデックスは同じ操作を HTTP で呼ぶ。HTTP の側にはまとめての claim・通知・スロットが空いた合図が無いので、キュー側の改善が届かず、ポーリングで補っている。
- 影響: キューの操作を 1 つ足すと、store・TaskQueue・`api/tasks.rs` のハンドラ・`api/mod.rs` のルート・`backend.rs` の 5 か所を直す必要がある。インデックスワーカーが見る設定を 1 つ足すと、さらに RemoteFlags の項目・既定値・解析を足す (忘れると AR-51 のように片方のワーカーにしか効かない)。
- 過去の決定: プロセスを分けたのは権限を分けるため (SR-38・SC-18、remaining.md 12) で、妥当。W-21 は通知の代わりに長く待つ claim を足した。外して評価すると、問題は分けたことではなく、プロトコルを共通の型にせず手で写したこと。

### AR-46 「メディアかどうか」の判定が 3 通りあり、メディアのメタデータのワーカーが、RAG の保存した音声の文字起こしを消す

- 分類: 破綻・複数経路 / 重さ: 高 / 確度: 確認済み (手でも確認。実機で消えるのは見ていない)
- 根拠:
  - 判定の表:
    - `common/media_types.rs:238-251` の media_kind_for_extension: PHOTO_* の表で、音声が無く、動画は 13 種。
    - `:253-264` の conversion_media_type_for_extension: 音声 57 種・動画 63 種。
    - `rag_index_worker/config.rs:57-65`: RAG だけのテキスト・文書の拡張子の表。
  - RAG は後者で音声と動画を判定し、文字起こしを blob 単位の行に保存する (`rag_index_worker/units.rs:1202-1215,1255-1272`、`ingestion.rs:1255-1260`)。
  - メディアのメタデータのワーカーは、FileCreated・FileModified・Renamed を全部 Upsert として受ける (`media_metadata_event_worker.rs:54-105`)。`media_kind_for_name` が None なら `delete_transcription_by_ino` を呼ぶ (`:217-220`)。
  - 見回りの `describes()` (`stores/media_metadata.rs:625-639`) は、メディアでないファイルに文字起こしの行があれば「古い」と答えるので、見回りが Upsert を積む。
- 影響: .mp3・.flv・.mpg などを改名する (Renamed から Upsert) か、FsEvent のバスが一度でも溢れて見回りが走ると、保存済みの文字起こしが消える。再インデックスで whisper をやり直すことになり、チャットのメディアツールも行を再利用できない。新しい音声・動画の形式を 1 つ足すとき、どの表に足すかでワーカーごとの扱いが変わる。
- 過去の決定: `media_metadata_event_worker.rs:264-266`「ファイル固有のメタデータだけを持つ」。remaining.md の「仕様として確定した制限」は、文字起こしを blob 単位で持って再利用すると定めている。この消去はその方針と矛盾し、原因は判定の表が 2 本あること。

### AR-47 汎用のキューの ack ハンドラに rag_index に固有の状態の遷移が入っていて、キューが自分で終わらせた遷移は漏れる

- 分類: 破綻 / 重さ: 中 / 確度: 確認済み (claim の中の park が実際にどれだけ起きるかは推測)
- 根拠: `api/tasks.rs:125-157` (complete_task)、`:162-179` (rag_task_target が "rag_index" と "rag_delete" を文字列で照合)、`:235-262` (fail_task)、`:387-397` (recover_worker)。`task_queue_store.rs:431-433`「ack ハンドラが rag_index_state をキューに揃える」。キュー自身が終わらせる遷移は `:247-279` (lease が繰り返し切れて failed) と `:339-400` (claim のときの park、解析できない payload で failed)。
- 何が起きているか: rag_index_state (見回りが読む表) をタスクの結末に揃える処理が、HTTP のハンドラ 3 つにある。キュー自身が claim の中で行う遷移は、このハンドラを通らない。同じプロセスの中で動く photo_index には、この仕組み自体が無い。
- 影響: claim の中で park された rag_index には failed の印が付かない。見回りが 30 分ごとに積み直し、enqueue が Revived で復活させるので、SR-35 で防いだ「死ぬファイルを繰り返す」が別の経路で起きうる。種別に結末の記録を足すと、文字列の分岐がまた 1 つ増える。
- 過去の決定: SR-35 は recover_worker と fail_task に手当てを入れた。外して評価すると、不変条件 (タスクの結末とインデックスの状態の一致) を守る場所が、キューの外の HTTP 層にある。

### AR-48 段の名前・タスクの種別・キューの名前・payload が文字列で散らばっている

- 分類: 拡張性・一時しのぎ・複数経路 / 重さ: 中 / 確度: 確認済み
- 根拠:
  - モデルの段 (ollama・yomitoku・whisper) は約 10 か所の文字列の分岐で決まる: `rag_index_worker/mod.rs:122-237,373-401,906`、`scheduler.rs:203-210,236-238,250,436,453,524,590,596,622-640`、`api/tasks.rs:584-589` (既知のキューの一覧に "openai" を除く例外)。写真の側も同じ形 (`photo_index_worker.rs:1980,2087,2124,2221`)。
  - 「キャプションのキュー」は歴史的な事情で "ollama" という名前のまま (openai の行が担当しても)。子の結果は型の無い JSON で、キューが作る `{"error"}` はどの段の結果かを持たない (AR-44 の誤読の原因)。
  - `workers/task_queue.rs:13-17`「Redis の頃の名前を保ち、`AI_PHOTO_INDEX_QUEUE` などの上書きを効かせる」。しかし、上書きの env を読むのは消費者 (`photo_index_worker.rs:20-21,402-404`) だけで、生産者 2 か所とダッシュボードは固定の名前を使う。
  - `"tasks:"` を組み立てる所が 6 か所以上。
  - payload をその場の `json!` で組む所が、rag_index で 2 か所 (`rag_event_worker.rs:436-445`、`rag_reconcile_worker.rs:199-207`)、photo_index で 2 か所 (同じ 10 項目)。
  - 除外の規則も手で写している (`rag_reconcile_worker.rs:175,188`「the same exclusions as the event path」。種類の判定が抜けている)。
- 影響: 設定の表に載っている `AI_PHOTO_INDEX_QUEUE` を変えると、写真のタスクを誰も取らなくなる。段を 1 つ足す (例: 音声のタグ付け) と、8 か所以上を直す必要があり、1 つ漏れるとその段のタスクは誰にも claim されないか、結果が捨てられる。
- 過去の決定: `task_queue.rs:13-14` の Redis 互換のコメント。Redis は廃止済みで、互換を残す理由はもう無い。openai-compatible-chat-provider (キューの名前 tasks:ollama を残す)。

### AR-49 FsEvent の受け手の骨組みが 7 回手書きされ、溢れたときの方針がばらばら

- 分類: 破綻・複数経路 / 重さ: 中 / 確度: 確認済み
- 根拠:
  - `rag_event_worker.rs:68-104` (send を await して押し返す)
  - `media_metadata_event_worker.rs:54-105` (await。取りこぼしの回復は全 inode を走査、`:134-168`)
  - `thumbnail_worker.rs:256-320,382-454` (try_send で落とし、CatchUp に回復を頼む。カーソルを持つ)
  - `rebuild_worker.rs:57,84-106` (Lagged を自前で処理し、try_send で落としても回復を頼まない)
  - `photo_event_worker.rs:85-125,385` (全 inode を走査)
  - `photo_preview_worker.rs:240`
  - `api/mod.rs:351-379` (共同編集。Lagged は continue するだけ)
  - キューの深さは 4096 と 8192 が別々に定数で置かれている。
- 影響: 1 回の溢れで、メディア・写真・サムネイルの 3 つが別々に全 inode を走査する。受け手を 1 つ足すたびに、溢れたときの方針を選び直す。
- 過去の決定: efficiency-fixes-2026-09-19.md の段 4 (mpsc の中継)、PA-64 (CatchUp)、W-24 (受け手ごとの get_inode は測って閉じた)。ここは性能ではなく構造の指摘。

### AR-50 ユーザーが待つジョブ (変換と高解像度化) が、バックエンドのマネージャ・API・チャット・フロントの全層で 2 本ずつ実装されている

- 分類: 複数経路・拡張性 / 重さ: 中 / 確度: 確認済み
- 根拠:
  - マネージャ: `ffmpeg_worker.rs:73-145,320-792` と `image_upscale_worker.rs:155-160,501-567,1040-1140,1338-1390`。両方とも、メモリ上のジョブ表・実行中のタスク表・1 時間ごとの掃除・get_activity (同一) を持つ。違いは次のとおり。

    | 項目 | 変換 | 高解像度化 |
    | --- | --- | --- |
    | 取り消し | トークン方式 (PA-99) | `handle.abort()` (kill_on_drop 頼み) |
    | 進捗の通知 | ポーリング | watch と SSE |
    | ACL の継承 | 自前 | `api::upload` の関数 |
    | gid | 1000 を直書き | resolve_owner |
    | 書き込み権の確認 | API が差し込む write_check | is_physical_storage と can_write |
    | 可視性の伝播 | 呼ばない | 呼ぶ |
    | rich_metadata | None | 抽出する |
  - API: `api/convert.rs:19-307` と `api/ai.rs:36-49,157-427`。start・status・cancel・download・activity・capabilities の同じ形を別々に実装している。cancel は一方が 204、もう一方が JSON を返し、SSE は高解像度化だけ。Content-Disposition は、convert が SR-55 の共通の関数を使い、ai.rs は手で組み立てる。
  - チャット: 承認の後の実行が、API とは別に始める。
    - 高解像度化: `ai_chat/operations.rs:592-712` と `api/ai.rs:175-297`
    - 変換: `ai_chat/operations.rs:490-590` と `api/convert.rs:95-180`。出力の名前が `{stem}_{uuid}.{fmt}` と `{stem}.{fmt}` で違う。
    - 変換先の形式の一覧は、チャット側が直書きしている (`fs_helpers.rs:772-789`)。本体の表は `media_types.rs:40-42,275`。
    - 中身が同じ関数の写しもある: `sanitize_filename_piece` (`ai_chat/tools.rs:3-39`・`api/ai.rs:62-98`)。
  - フロント:
    - service (`fe/services/ConversionService.ts`・`ImageUpscaleService.ts`)、provider (`fe/contexts/ConversionProvider.tsx` 183 行・`ImageUpscaleProvider.tsx` 294 行) が 2 本ずつ。
    - 変換にだけ、ジョブごとの待ち時間の伸長・同時に 1 本の制限・`pollFailureIsFinal` (PA-245) がある。
    - 高解像度化は、ジョブごとの SSE と 1 秒ごとの問い合わせを同時に走らせる。
- 影響: ジョブの種類を 1 つ足す (例: 文字起こしのジョブ) と、マネージャ・API の 6 ルート・チャットの開始・フロントの service と provider・`PrivateAppShell` の入れ子・`hasJobs`・ウィジェットの対応づけを、3 つ目の写しとして作る。片方に入れた修正 (取り消し・権限の確認・可視性・PA-245) が、もう片方には入らない。`media_types.rs` に変換先の形式を足しても、チャットからは受け付けられない。
- 過去の決定: PA-99、SC-37 (write_check)。関連: SD-18・SD-19。

### AR-51 「インデックスの前にアイドルを要求」が写真のインデックスにしか効かない

- 分類: 破綻・複数経路 / 重さ: 低 / 確度: 確認済み
- 根拠: `photo_index_worker.rs:427-453` (ConversionManager の活動を見る)、`main.rs:813` (ConversionManager を写真のインデックスワーカーへ渡す)、`rag_index_worker/config.rs:84-109` (RemoteFlags に項目が無い)、`fe/locales/ja/translation.json:2516`。
- 何が起きているか: 「変換をインデックスより先に」は media_jobs の優先度でも実現されている。それとは別に、`ai_index_require_idle` が写真のインデックスだけを止める。RAG のインデックスは別のプロセスで、ConversionManager を見られず、この設定も受け取らない。
- 影響: 画面の説明はインデックス全般に効くように読めるが、RAG のインデックスは止まらない。
- 過去の決定: なし。

### AR-52 エラーの記録先がワーカーごとに違う

- 分類: 破綻 / 重さ: 低 / 確度: 確認済み
- 根拠: 4 つの記録の手段 (util::log_event / log_structured_error / log_audit / tracing) の使い方。

  | ワーカー | log_event | log_structured_error | log_audit | tracing |
  | --- | --- | --- | --- | --- |
  | ffmpeg_worker | 6 | 6 | 3 | 0 |
  | image_upscale | 7 | 0 | 6 | 0 |
  | thumbnail | 0 | 0 | 0 | 13 |
  | media_metadata | 0 | 0 | 0 | 8 |
  | rebuild | 0 | 2 (ino 0 で記録) | 0 | 7 |
  | rag_event | 3 | 0 | 0 | 11 |

  RAG のインデックスワーカーは、HTTP でバックエンドのログに送る (`backend.rs:621,801`)。`log_structured_error` は「Deprecated alias for transition」のまま最初のコミットから残る (`src/util.rs:170-179`)。
- 影響: アプリのログの画面に出るのは、変換・高解像度化・RAG の失敗だけ。サムネイル・メタデータ・写真の失敗は journal にしか出ず、「サムネイルが出ない」を管理画面から追えない。ワーカーを足すたびに、記録先を選び直す。
- 過去の決定: なし。

---

## AI・LLM

### AR-53 AI サービスの一覧 (yomitoku・face・clip・whisper とポート 8601〜8604) を、4 言語の 18 か所前後に手で書いている

- 分類: 拡張性・複数経路 / 重さ: 高 / 確度: 確認済み
- 根拠:
  - async-setup.sh: 109-125 (`ai_units_enabled`・`_disabled`)、131-144 と 3790-3803 (`ai_gateway_services` の 2 部)、194-197 (`INSTALL_AI_*`)、432-435 (`*_SERVICE_URL`)、3025 (venv が要るか)、4680 (`for ai_service in yomitoku:8601 face:8602 clip:8603`)、4720 (`WHISPER_SERVICE_PORT=8604`)、4871-4875 (enable のループ)、5018・5030 (dev の stop の一覧)、5279・5297-5298 (summary)。
  - Rust: `common/config.rs:557-583` (`default_ai_endpoints`)、`rag_index_worker/config.rs:29`、`whisper_service.rs:291`。AI サービスの名前の文字列リテラルは、本番のコードに 92 個 (19 ファイル)。サービスごとの分岐は `scheduler.rs:235-240,621-645` (知らないサービスは `_ => {}`)、`rag_index_worker/mod.rs:123-188`、`photo_index_worker.rs:1575-2221`。
  - フロント: `fe/types/config.ts:230-233`。ai-worker: `main.py:90-98`、`ai_worker_common.py:306-310`。docs: ai-features.md:19-22、architecture.md:13-15。
  - ポートは設定ではない。ユニットが `AI_WORKER_SERVICE_PORT` で固定し、設定の表の `AI_WORKER_PORT` (295) はユニットがいつも上書きするので効かない。
- 影響: ai-worker にモードを 1 つ足す (例: reranker) と、上の 12 か所前後と、ディスパッチ・スケジューラの表・status_payload・ベンチマーク・フロントの表示名を直す必要がある。ゲートウェイの写し (3790) を忘れると、AI ノード経由では 404 になる。dev の stop の一覧を忘れると、古いプロセスが残る (今でも rag-llama-embedding が stop の一覧に無く、start は再起動する)。
- 過去の決定: async-setup.sh:130・3789「複製がある (両方を更新すること)」。「監視の追加は config.rs のレジストリだけ」は /system/services についてだけ成り立つ。

### AR-54 Ollama のネイティブ API を叩くコードに持ち主が無く、7 か所に分かれていて、挙動がすでにずれている

- 分類: 破綻・複数経路 / 重さ: 高 / 確度: 確認済み (pull が 2 本並ぶのは推測)
- 根拠:
  - `/api/chat` で推論する所が 4 つ: `ai_chat/ollama.rs:282-420` (チャットのストリーム)、`ai_chat/attachments.rs:181-252` (画像の説明)、`rag_index_worker/ollama.rs:384-440` (インデックスのキャプション)、`startup_benchmarks.rs:989-1046`。
  - keep_alive 0 でモデルを降ろす所が 3 つ: `common/gpu_group.rs:45-58`、`startup_benchmarks.rs:1048-1061`、`photo_index_worker.rs:1818-1828`。
  - `/api/show` が 2 つ (`ai_chat/ollama.rs:131-170`、`rag_index_worker/ollama.rs:67-98`)。60 秒のキャッシュも別々の static で 2 つ (`ai_chat/ollama.rs:200-228`、`rag_index_worker/ollama.rs:139-167`)。`ensure_ollama_model_available`・`ollama_show_response_supports_images`・`ollama_values_include_vision` は doc コメントまで同じ写し。
  - `/api/pull` が 2 つ: `ai_chat/model_pull.rs:102` (ストリーム、進捗の表あり) と `rag_index_worker/ollama.rs:100-133` (`stream:false`、最長 1800 秒)。
  - `/api/ps` を読む所が 3 つ (`gpu_group.rs:16-41`、`photo_index_worker.rs:1797-1815`、`ai_chat/runtime.rs:1392-1446`)。
  - `"temperature": 0.2` の直書きが 3 つ (`ai_chat/ollama.rs:293`、`attachments.rs:208`、`rag_index_worker/ollama.rs:406`)。
- 何が起きているか: OpenAI 互換の通信は `common/openai_compat.rs` の 1 か所にまとまっているが、Ollama のネイティブ API にはそれに当たる場所が無い。呼ぶ側ごとに URL を組み、JSON を作り、応答を読む。「モデルが無い」の判定がすでにずれている。チャットは 404 か本文の "not found / pull it" で判定し (`ai_chat/ollama.rs:110-129`)、インデックスは 404 だけで判定する (`rag_index_worker/ollama.rs:89-92`)。
- 影響: Ollama の API の変化 (エラーの文言・`think` の扱い) に追うには、最大 7 か所を直す必要がある。インデックスが始めた pull はチャットの進捗の表に載らないので、その間チャットは「読み込み中」を出し続け、同じモデルの pull が 2 本並ぶこともありうる。
- 過去の決定: `openai_compat.rs:4-6` に「Ollama のクライアントは 2 つあり、ずれた」と書いたまま残っている。openai-compatible-chat-provider-2026-09-19.md の 19 行は「Ollama のネイティブ経路を残す」と決めた。残すこと自体は妥当で、問題は持ち主を作らなかったこと。

### AR-55 埋め込みのモデルの決め方が 4 か所にあり、優先順位が違う。インデックスの側だけ DB の設定を見ない

- 分類: 破綻・複数経路 / 重さ: 高 / 確度: 不一致は確認済み。実害が出る構成は推測
- 根拠:
  - インデックス (`rag_index_worker/qdrant.rs:85-92`): ローカルの GGUF → env `AI_EMBEDDING_NATIVE_MODEL` → 既定値。DB は見ず、`RemoteFlags` にも欄が無い。
  - 検索 (`ai_chat/rag_search.rs:1042-1061`): ローカル → env → DB の `ai_embedding_model` → env `AI_EMBEDDING_MODEL` → 直書き。
  - ほかに `startup_benchmarks.rs:302-311` と `status_payload.rs:430-441`。
  - 既定値の文字列 `"ggml-org/bge-m3-Q8_0-GGUF:Q8_0"` が 4 か所 (`rag_index_worker/config.rs:20`、`startup_benchmarks.rs:22`、`rag_search.rs:1060`、`status_payload.rs:440`)。threads・context・batch・ubatch・gpu_layers の読み方も 3 通り (`rag_index_worker/config.rs:21-25`、`startup_benchmarks.rs:23-27`、`rag_search.rs:946-950` は数字の直書き)。
  - DB の既定値は `"BAAI/bge-m3"` (`common/app_config.rs:105`) で、セットアップが書く (`bootstrap/setup.rs:523-525`、`main.rs:312`)。llama.cpp 用のモデルの指定とも合わない。
  - 「ローカルのファイルか HF の参照か」を決める判断も 6 か所にある。async-setup.sh:908-912 はホストで、コンテナのパス (`/opt/rag-system/...`) を native-stack の取得 (5373) より前に調べる。ユニットはその値を常に `-m` で渡す (4601)。Rust 側の `embedding_native.rs:182-192` は、存在するかで `-m` と `-hf` を選び分ける。
- 何が起きているか: `embed_texts` はまず埋め込みサーバーを使い、モデルの名前を使うのは CLI に落ちたときだけ (`embedding_native.rs:367-398`)。そのため、ふだんは差が表に出ない。
- 影響: ローカルの GGUF も埋め込みサーバーも無い構成では、検索語は DB の `BAAI/bge-m3` で、文書は GGUF の既定値で埋め込まれ、比べられないベクトル同士で検索が黙って劣化する。新しいホストでは、設定に明示しないと埋め込みサーバーが起動しない見込み (llama-server の `-m` が HF の参照を受け付けないことは推測)。モデルを替えるとき (embeddinggemma2-vs-bge-m3-2026-10-08.md) に直す所が 4 つと 3 つあるが、その文書の依存の一覧にこの点は入っていない。
- 過去の決定: `common/qdrant.rs:1-8` は「コレクションの名前の写しが 2 つあるのはずれの元」として 1 か所にまとめた。同じ考えがモデルの名前には適用されていない。

### AR-56 チャットのツールを 1 つ足すには、文字列の名前で書いた表を 10 か所前後直す必要がある。読み取りの分類は漏れても素通りになる

- 分類: 破綻・拡張性・未使用 / 重さ: 高 / 確度: 確認済み
- 根拠:
  - 直す場所:
    - 定義と有効のスイッチ: `ai_chat/schema.rs:33-317`
    - 振り分け: `tools.rs:213-1030` の `dispatch_tool` (有効のスイッチをもう一度見る、例 `728-745`)
    - 承認の後の実行: `operations.rs:1208-1236`
    - 読み取りの一覧が 2 つ (中身は同じ 12 個): `approval.rs:235-248` の `READ_TOOLS` と `subagent.rs:33-46` の `EXPLORE_TOOLS`
    - `runtime.rs:657-674` (`should_merge_sources`・`should_send_sources`)、`runtime.rs:800-890` の表示用の引数の表
    - `prompt.rs:255-290` の固定の案内文、`prompt.rs:299` の `DESTRUCTIVE` 文字列
    - `loop_guard.rs:20,105-122`
    - フロントの `ToolTraceView.tsx:243-282,601,653,922-929` と `chatTypes.ts`
  - `ToolResult` は 40 欄の和集合で、`ok()` で全欄を並べる (`mod.rs:178-268`)。
  - `ToolKind` (`mod.rs:141-169`、27 個) は作られるだけで、`tool_def_schema` (`schema.rs:3-15`) が `_kind` と `_mcp` を捨てる。`_mcp` には常に None が渡される。
  - 実例: create_directory のコミット 2f5a4339 は、mod・operations・prompt・runtime・schema・tools の 6 ファイルを触る。
  - すでにずれている。表示の表の `yt_dlp_download` は、スキーマに無い `output_parent_path` を持ち、`output_path` を持たない。`write_file` の行には、スキーマから外した `filename` が残る。
- 影響: 新しい読み取りのツールを `READ_TOOLS` に足し忘れると、次の 2 つが黙って効かなくなる。提供しているツールと分類の対応を全部確かめるテストは無い (`approval.rs:666-678` は決まった一覧だけを見る)。
  - `confirm_reads` の行での読み取りのカード (SR-25)
  - `has_read` による web 検索のカード (SC-51)
- 過去の決定: なし (`ToolKind` は名残)。関連: SD-67。

### AR-57 Qdrant のクライアントが 2 本あり、接続先とコレクションの既定値も複数の場所にある

- 分類: 複数経路 / 重さ: 中 / 確度: 確認済み
- 根拠:
  - `common/qdrant.rs:1-8`「2 つの写しはまさにずれの元」、`:18-24,279-331`。
  - インデックスワーカーは common::qdrant を使わず、作成・upsert・削除・payload の更新を書き直している (`rag_index_worker/qdrant.rs:19-35,156-286,288,389`)。PA-37 の分割 (UPSERT_BATCH) は、こちらにしか入っていない。
  - `QDRANT_URL` の既定値を別々に持つ所が 3 つ (`service_health.rs:17,212`、`status_payload.rs:7,444`、`rag_index_worker/config.rs:17,154`)。インデックスワーカーは末尾の `/` を落とさない。
  - `RAG_COLLECTION_NAME` と `QDRANT_API_KEY` を再実装した所 (`api/ai.rs:481-491` は既定 "rag_units_v3" と scroll の要求を手で組む、`rag_index_worker/config.rs:18,152,155`)。
  - `service_health` の Qdrant の確認には API キーが付かない。
- 影響: 接続先やコレクションの既定値を変えると、2〜4 か所を直す必要がある。common で既定を変えても、要約の表示は古いコレクションを読み続ける。
- 過去の決定: `common/qdrant.rs:4-8` そのものが「1 か所に置く」という決定。rag_search と見回りはまとめたが、インデックスワーカーと API が残った。

### AR-58 LLM のプロバイダの抽象が `chat_once` の外で崩れていて、API の系統を 1 つ足すと約 15 か所を直す必要がある

- 分類: 破綻・拡張性 / 重さ: 中 / 確度: 確認済み
- 根拠:
  - `common/config.rs:33-34,42-78,137-139,182-190,226-235` (`"openai"` 以外の行から鍵と temperature を剥がす)。
  - `ai_chat/provider.rs:28-31` の `ChatBackend` を、同じファイルの `:54-63,104-128,133-140,207-219` で match する。
  - ほかの分岐: `runtime.rs:1352-1355`、`status_payload.rs:461-466`、`rag_index_worker/ollama.rs:283-294,357-379,657-663`、`service_health.rs:276-277`、`gpu_group.rs:109-118`、`photo_index_worker.rs:1791-1796`、`rag_index_worker/mod.rs:520-531`、`scheduler.rs:532`、`UnifiedConfigForm.tsx:832`。
  - 内部のメッセージは Ollama の形で作り、送る直前に OpenAI の形へ直す (`openai_compat.rs:10-13`)。
  - Ollama の行は temperature と context_length を持てない。num_ctx は env `AI_OLLAMA_NUM_CTX` が全行に共通 (`ai_chat/config.rs:5-13,84-95`)。それなのに `LlmModel::from_endpoint` は Ollama の行にも temperature を計算し (`config.rs:313-314`)、誰も読まない。
  - 「この行の接続先は外か」の判定が 2 つあり、結果が違う。`openai_compat.rs:63-82` の `looks_remote` は https だけを外とし、`172.` で始まれば内とする (スケジューラが使う)。`config.rs:399-432` の `row_reach` は IP を解釈し、`.ts.net` も扱う (`confirm_reads` の既定と `delegable_rows` が使う)。
- 影響:
  - Anthropic のネイティブ API や、vLLM のように health の形が違うものを 1 系統足すと、10 ファイル前後に触る。Ollama の行ごとに温度を変えられるようにするだけでも、剥がす処理と直書き 3 か所を直す必要がある。
  - `http://gpu.example.com` は、スケジューラには内側に見え、送り先の判定には外部の API に見える。
- 過去の決定: openai-compatible-chat-provider-2026-09-19.md。2 系統に限れば筋が通っているが、拡張点は用意されていない。`provider.rs:1-9` の「エージェントのループはプロバイダに依存しない」は、`chat_once` の中でだけ成り立つ。

### AR-59 「画像を受けるモデルか」と画像の説明文の作り方が、チャットとインデックスで逆向きに決まっている

- 分類: 一時しのぎ・複数経路 / 重さ: 中 / 確度: 確認済み
- 根拠:
  - チャット (`provider.rs:131-140` → `openai.rs:33-58`): `/props` が無ければモデルの名前の一覧で決め、一覧に無ければ「受けない」。一覧は直書きで、特定のモデル向けの "bonsai" まで入っている (`openai.rs:13-27`、テストは `:355`)。
  - インデックス (`rag_index_worker/ollama.rs:275-295`): `/props` が無ければ `unwrap_or(true)` で「受ける」。
  - 説明文の指示は、日本語に固定した同じ文が 2 か所にある (`attachments.rs:195-199`、`provider.rs:213-217`)。インデックスは ja・en を切り替える (`rag_index_worker/ollama.rs:325-341`)。
- 影響: 一覧に無い新しい画像対応のクラウドのモデルは、同じ行なのに、インデックスでは画像を受け、チャットでは受けない扱いになる。チャットでは別の行を探すか「画像を受けるモデルがない」で失敗する (`provider.rs:189-198`)。モデルの系統が出るたびに、名前の一覧を直す必要がある。
- 過去の決定: 2 つの方針が逆を向いている。`openai.rs:9-12`「クラウドの API には確かめる手段がないので名前で決める」と、`rag_index_worker/ollama.rs:271-274`「行を信じる」。

### AR-60 サービスの死活の調べ方が 3 系統あり、ダッシュボードには行の一覧化の前の監視が残っている

- 分類: 複数経路・拡張性 / 重さ: 中 / 確度: 確認済み
- 根拠:
  - 3 系統:
    1. `/system/services` (`api/service_health.rs:53-190`。レジストリから対象を出し、結果をキャッシュする)
    2. `/ai/status` (`ai_chat/status_payload.rs` の probe_openai `:11-70`・probe_ollama `:72-135`・probe_ai_worker `:137-275`・probe_qdrant `:276-335`)。各プロバイダの最初の 1 行だけを見て (`:386-393`)、AI サービスは yomitoku を代表として 1 つだけ見る (`:447-455`)
    3. 起動時のベンチマーク (サービスごとに手書き)
  - ワーカーの側の確認: `rag_index_worker/mod.rs:513-540`、`photo_index_worker.rs:1847-1858`、`ai_chat/media.rs:716-732` (whisper_busy)。
  - `/system/office-status` (`api/system.rs:245-274`) は、`/system/services` と同じ Collabora の `/hosting/discovery` を別に確かめる。Collabora の既定の URL は 2 か所にある。
  - ダッシュボード (`fe/components/Dashboard/Dashboard.tsx`) は 15 秒ごとに `/ai/status`・`/system/services`・`/system/office-status` を全部読む (450-559)。手書きの代わりの監視 (802-886) は、office 9980・ollama 11434・qdrant 6333・ai-worker 8000 (廃止済み) を固定で持ち、`/system/services` の応答を待つ間や失敗したときに出る。`system/stats` は開いた直後に 2 回呼ぶ。
- 影響: 2 台目の Ollama が落ちても `/ai/status` のカードには出ない。状態の返し方が違う種類のサービスを足すと、レジストリのほかに status_payload・ワーカーの確認 2 か所・ダッシュボードの旧いカードを直す必要がある。監視の要求は、表示に寄与しない分まで 15 秒ごとに飛ぶ。
- 過去の決定: `service_health.rs:1-8`「このファイルにもダッシュボードにも触らずに監視が増える」。旧い経路が並べて残されている。フロントとバックエンドは同じリポジトリから一緒に配るので、「古いバックエンド」のための代わりは要らない。

### AR-61 エージェントの 1 回の呼び出しの処理が、親のループとサブエージェントで 2 通りに書かれ、守りの中身が違う

- 分類: 複数経路・未使用 / 重さ: 中 / 確度: 確認済み
- 根拠:
  - 親: `ai_chat/runtime.rs:340-560` と `subagent.rs:778-855` (`dispatch_parent_tool`)。子: `subagent.rs:357-505`。
  - 子だけが「提供したツールの名前か」を確かめる (`subagent.rs:418-428`)。親は確かめず、`tools.rs:1029` の Unknown tool まで流す。
  - 親だけが、失敗の記録 (`runtime.rs:401-405,521`)、`tool_error_hint` (`:511-515`)、再試行の状態、停止の select (`:380-387`) を持つ。
  - スキーマから外した media_search と photo_people のツール (コミット 15b115ef、2026-07-29) が、実装 (`tools.rs:1520-1629,1875-1958`、約 250 行)・振り分け (`tools.rs:728-745`)・`READ_TOOLS` と `EXPLORE_TOOLS`・`runtime.rs:662,849-880,1023`・`prompt.rs:187`・テストに残る。
- 影響: SD-67 の修正のように、読み取りのカード → 検索のカード → `has_read` → 振り分けの並びに守りを足すときは、2 か所に入れる必要がある。編集のできる general のサブエージェントには、loop_guard の「やり残しの催促」が効かない。親のループは名前を確かめないので、モデルが外したツールの名前を出すと、実際に動く。
- 過去の決定: 「権限の 2 段は approval.rs の settle_pending_result の 1 か所」。自動承認についてはそのとおりだが、その手前の守りの連鎖は 2 つある。

### AR-62 `startup_benchmarks.rs` (2,293 行) が ai_chat の中にあってチャットと関係が無く、本番と違う経路を測っている

- 分類: 破綻・複数経路 / 重さ: 中 / 確度: 確認済み
- 根拠:
  - 置き場所と起動: `ai_chat/mod.rs:442,480`、`api/mod.rs:85-86,304-309`、`api/config.rs:705-706`。
  - チャットの `ensure_ollama_model_available` を使うので、起動時に全部の Ollama の行のモデルを pull する (`startup_benchmarks.rs:1,994`)。
  - whisper の実行ファイルとモデルの探し方は、`rag_index_worker/whisper.rs:240-300` のほぼ写し (`:478-545`)。
  - whisper は whisper-cli を `-l auto` で、beam の指定なしに直接動かす (`:1543-1558`)。本番は whisper サービスの beam5 (`whisper.rs:458-465`)。
  - OCR は JSON (base64) で送る (`:1109-1200`)。本番は multipart が先 (`rag_index_worker/ocr.rs:64-90`)。
  - タスクキューを一切使わない。モデルの降ろし方も独自 (`:1048-1061`)。
- 影響: ダッシュボードの速さの数字は、本番の経路を表していない。whisper の探し方を変えるときは 2 か所を直す必要がある。
- 過去の決定: whisper-server の落とし穴の対策 (beam5 と縮退の検知) に、ベンチマークは合わせていない。

### AR-63 RAG の検索エンジンがチャットのモジュールにあり、写真の API とチャットが互いに依存している

- 分類: 破綻 / 重さ: 中 / 確度: 確認済み
- 根拠: `api/photos/search_unified.rs:866-880` が `crate::ai_chat::rag_search_photo_scored_uuids` と `photo_modalities_for` を呼ぶ (公開は `ai_chat/mod.rs:437`)。逆に `ai_chat/tools.rs:1636-1637` が `api::photos::search_unified` を使う。検索の重み付けや ACL の処理は `ai_chat/rag_search.rs` (2,278 行) にある。
- 影響: 写真の検索を直すにはチャットのモジュールを触る必要があり、チャットを切り離せない。
- 過去の決定: `rag_search.rs:203-211` は共有を意図しているが、置いた層が違う。

### AR-64 画像が `image` と `attachments` の 2 つの欄で送られ、1 枚目の画像を 2 回説明させている

- 分類: 複数経路 / 重さ: 中 / 確度: コードで確認済み (実機では見ていない)
- 根拠: フロントの `AIChat.tsx:1803` (最初の画像の添付を `currentImage` にする)、`:1892-1895` (両方の欄で送る)、`:1511-1519` (添付にも data を入れる)。バックエンドの `ai_chat/mod.rs:72`、`attachments.rs:49-84` (`request.image` を説明させる)、`attachments.rs:101-140` (添付の画像も説明させる)。説明させる処理も 2 つに写してある。
- 影響: 画像付きの依頼のたびに画像のモデルを 2 回呼び、同じ内容の文の塊が 2 つプロンプトに入る。クラウドの API なら 2 回送って 2 回課金される。
- 過去の決定: なし。

### AR-65 1 ターンの間に、モデルの行を設定の読み込みから約 10 回解き直している

- 分類: 破綻 / 重さ: 低 / 確度: 確認済み
- 根拠: `ai_chat/runtime.rs:10,124,1175,1292,1468`、`schema.rs:530-531`、`subagent.rs:671-672,792` (ツールを呼ぶたび)、`provider.rs:146,166`、`persistence.rs:470`。有効のスイッチの読み方 (`ai_chat/config.rs:22-38` の `resolve_config_bool`) は、呼ぶたびに env を読み直す。
- 影響: ターンで解いた行を持つ場所が無い。古い model_id は、場所ごとに既定の行へ落ちる。設定がターンの途中で変わると、送り先と `confirm_reads` を見る行が別々になりうる。
- 過去の決定: なし。

### AR-66 組み込みの SearXNG を MCP に見せかけていて、旧い別名を 3 か所で扱っている

- 分類: 一時しのぎ / 重さ: 低 / 確度: 確認済み
- 根拠: `ai_chat/searxng.rs:3-48` ("[MCP:searxng]"、`SEARXNG_MCP_ENABLED`)、MCP の状態の一覧の中の `builtin_rust_tool`、`ToolKind::McpSearxngWebSearch`。別名 `mcp__searxng__web_search` を `approval.rs:136-138`、`runtime.rs:740-745`、`tools.rs:1018` で扱い、判定の関数は `is_web_search` と `is_web_search_tool_event` の 2 つ。最初のコミットからの名残。
- 影響: 本物の MCP サーバーを "searxng" という名前で登録すると、その web_search は組み込みに横取りされ、読み取りにも数えられない。
- 過去の決定: なし。

---

## 写真

### AR-67 写真の検索の入口が 5 本あり、同じパスでも本人用と公開の共有用で意味が違う

- 分類: 複数経路・破綻 / 重さ: 高 / 確度: 確認済み
- 根拠:
  - 本人用の `POST /photos/assets` (`api/photos/assets.rs:126-231` の `search_assets`): 8 列の SQL の LIKE、`face=` タグの解析、名前から解決した人物を AND で足す。
  - 本人用の `POST /photos/search` (`search_unified.rs:360-429`): 解決した人物はチップとして返すだけで、条件には入れない (`:370-374`)。
  - 公開の共有の `POST /assets` と `POST /search` は同じハンドラ (`shares.rs:1773-1782` → `:3003-3062`)。融合の検索だが、解決した人物を `payload.person_ids` に押し込んで AND にする (`:3012-3022`)。
  - 公開の共有の `GET /assets` (`shares.rs:2773-2837`) は呼び手が無い。
  - `POST /media-metadata/search` (`api/mod.rs:539`、`media_meta.rs:607`) は外部からの呼び手が無く、テストだけ。同じ検索の本体 `MediaMetadataStore::search` は、チャットの `media_search` が直接呼ぶ (`tools.rs:1520-1560`)。
- 何が起きているか: フロントの同じ部品が `${apiBasePath}/assets` に送る (人物のビュー `PhotoExplorer.tsx:367`、場所 `PlacesView.tsx:368`)。本人用なら古い SQL の経路、公開の共有なら融合の検索の経路で答える。今のフロントは `/assets` に query を送らないので、`search_assets` の LIKE と人物の解決の分岐は実質使われていない。
- 影響: 「名前で検索」の挙動を変えると、本人用と共有用で別々に直す必要がある。今すでに、同じ語で本人と共有の相手とで結果が変わる。
- 過去の決定: image-search-unified-2026-09-20.md の段 4-A の 7 は「自動の AND はしない」と決めたが、公開の共有はこれに反する。同じ文書の 1 は「クエリが空なら既存の `search_assets` に委譲する」としたが、実装は `paged_sql_search` という写しを作った。

### AR-68 写真の絞り込みを 1 つ足すのに、10 か所以上を直す必要がある

- 分類: 拡張性・複数経路 / 重さ: 高 / 確度: 確認済み
- 根拠:
  - 要求の型 `SearchPhotosRequest` (`api/photos/mod.rs:156-187`)、ストアの問い合わせの型 `PhotoAssetQuery` (`photo_store/mod.rs:225-266`) と、その SQL `list_assets` (`assets.rs:448-685`)。
  - 要求から問い合わせへの変換が 3 か所あり、全欄を手で並べている (`assets.rs:154-180`、`search_unified.rs:685-732`、`shares.rs:2783-2826`)。前の 2 つは q と cluster_keys の扱いが違う。
  - `ListAssetsQuery` (`mod.rs:62-76`)。写しの系統として `MediaMetadataQuery` (`media_metadata.rs:89-104`)、その SQL `search_sql` (`:770-893`)、`SearchMediaMetadataRequest` (`media_meta.rs:34-55`)。チャットの 2 つのツール (`tools.rs:1540-1552,1640-1662`)。SSE のイベントの絞り込み (`events.rs:502-532`)。
  - 補助の関数の重複: `append_text_match_group` (`photo_store/sql.rs:16`・`media_metadata.rs:1435`)、`normalize_dir_prefixes` (`settings.rs:152`・`media_metadata.rs:1411`)。
- 何が起きているか: カメラと場所は単数形と複数形の 2 欄 (camera・cameras、place・places) が、要求でもストアでも並存する。写真とメディアで、同じ「場所」の検索対象の列が違い (写真は virtual_path を含み、メディアは含まない)、並び順も違う。
- 影響: レンズや評価で絞る機能を足すとき、写真の SQL と変換 3 か所を直しても、チャットの media_search とメディアの検索には効かない。今でも「京都」で写真の検索とチャットのメディアの検索を引くと、違う集合が返る。
- 過去の決定: なし。

### AR-69 場所の名前 (place_label) の置き場が 3 か所あり、どちらを優先するかの規則が 4 通りある

- 分類: 破綻・複数経路 / 重さ: 高 / 確度: コードは確認済み。書き合いの順で実害が出るのは推測
- 根拠:
  - 置き場: 表 `photo_geocode_cache`、メモリの `PLACE_GEOCODE_CACHE` (`places.rs:60,729-740`)、`media_metadata` の place_label・full_address・postal_code。
  - 規則:
    1. `upsert_asset` (`photo_store/assets.rs:88-104`) は、逆ジオコーディングの結果で EXIF の値を上書きする。
    2. `upsert_geocode_metadata` (`photo_store/places.rs:68-111`) も、同じ座標の写真の media_metadata へ同じように書き写す。
    3. メタデータを取り直すとき (`media_metadata.rs:218-220`) は、`place_label = excluded.place_label` で EXIF の値 (座標の文字列の GPSPosition でも入る、`:1067-1076`) に戻す。full_address と postal_code は COALESCE で残す。
    4. `/places` の一覧 (`api/photos/places.rs:236-256`) は「座標らしくない EXIF の名前 > 逆ジオコーディングの名前」の順で選ぶ。
- 何が起きているか: 写真を回転したり上書きしたりすると、2 つのワーカーが同じ行を書き合う。列に何が入っているかは処理の順で決まる。places の絞り込みは列を見て、`/places` に出る名前はメモリのキャッシュで補うので、表示と絞り込みがずれうる (それを避けるために、応答に元の名前の一覧 `labels` を持たせている)。
- 影響: 場所の出どころを 1 つ足す (例: 手で付けた地名) と、4 つの規則のそれぞれで優先順を決める必要がある。順を取り違えると、場所の一覧から開いた写真が 0 件になりうる。
- 過去の決定: `upsert_geocode_metadata` のコメント「write it once, on the blob」。実際には 1 回で済んでいない。

### AR-70 「有効な顔」の判定が、SQL の文字列 50 か所近くと Rust 5 か所に散らばっている

- 分類: 破綻・拡張性 / 重さ: 高 / 確度: 確認済み
- 根拠:
  - `COALESCE(manual_cluster_id, cluster_id)` が Rust の SQL の文字列に 31 か所 (faces.rs 24、assets.rs 4、people.rs 2、search.rs 1) と DDL に 4 か所。
  - `manual_status NOT IN ('not_a_face','ignored')` が 17 か所。
  - Rust の同じ判定: `events.rs:185,472,486`、`photo_index_worker.rs:585`、`shares.rs:2652`。フロントにもある (`FullPreviewOverlay.tsx:1283-1285`)。
- 何が起きているか: 顔がどのクラスタに属するか、数に入れるかを決める不変条件に、1 か所の定義 (ビューや関数) が無い。
- 影響: manual_status に値を 1 つ足す (例:「保留」) と、50 か所以上の文字列を直す必要がある。1 か所でも漏れると、その画面だけ件数や代表の顔が変わる。式の索引 `idx_photo_asset_faces_effective_cluster` に当たるには式が一字一句同じである必要があるので、書き方の揺れがそのまま性能の差になる。
- 過去の決定: なし。

### AR-71 起動時の走査と取りこぼしの回収で、突き合わせが 2 種類あり、判定の基準も削除の副作用も違う

- 分類: 複数経路 / 重さ: 中 / 確度: 確認済み
- 根拠: 起動時は `api/photos/assets.rs:339-430` の `run_photo_index_scan` (木全体を readdir で辿ってメモリに集める、`:499-543`)。回収は `photo_event_worker.rs:369-426` の `catch_up_items` (ページごとに読む)。「最新か」の判定は `photo_asset_is_current` (`assets.rs:545-585`) と `asset_describes` (`photo_event_worker.rs:428-439`)。削除は `assets.rs:396-413` と `photo_event_worker.rs:480-515`。
- 何が起きているか: 起動時だけが「ベクトルのモデルが古い」(`embedding_is_stale`) とタスクの状態を見る。削除のとき、起動時は `AssetDeleted` だけを出し、回収は `AssetDeleted`・`PeopleChanged`・`SimilarityChanged` を出す。
- 影響: モデルを替えた後に取りこぼしが起きると、回収は「最新」と見なして解析し直さない。同じ削除なのに、人物と類似のタブが更新されるかどうかが経路で変わる。
- 過去の決定: efficiency-fixes-2026-09-19.md の段 2、PA-64。どちらも「もう 1 本足す」形で直してきた。

### AR-72 写真 1 枚が変わるたびに AssetChanged が 4 回出て、受け手が reason の文字列の接頭辞で処理を振り分けている

- 分類: 破綻・一時しのぎ / 重さ: 中 / 確度: 確認済み
- 根拠: プレビューのワーカーは `photo_preview_worker.rs:61-65` で `!reason.starts_with("preview_")` を見る。検索のインデックスのワーカーは `photo_search_index_worker.rs:699-702` で reason を問わず Clip を積み、Clip は必ず Text (FTS の作り直し) に続く (`:349-354`)。`:730` は `!reason.starts_with("person_group_")` を見る。AssetChanged を組み立てる関数が 4 つ (`events.rs:140`、`photo_event_worker.rs:692`、`photo_preview_worker.rs:28`、`photo_index_worker.rs:554`) あり、`emit_photo_event` も 3 つある。
- 何が起きているか: 新しい写真 1 枚で filesystem_event → preview_generating → preview_ready → index_result の 4 回が出る。そのたびに FTS の文書を消して作り直し、書き込みの接続を取る。reason は列挙型ではなく自由な文字列で、振り分けの規則は受け手の側にある。
- 影響: 新しい reason を足すと、名前の付け方しだいでプレビューの再生成や FTS の作り直しが起きたり起きなかったりし、どちらになるかはコンパイルのときに分からない。取り込みのとき、FTS への書き込みが写真の数の 4 倍以上になる (remaining.md 4 の書き込みの接続を握る時間に効く)。
- 過去の決定: `photo_preview_worker.rs:296-302`「生のファイルイベントをやめて AssetChanged に寄せた」(efficiency-fixes-2026-09-19.md 段 2)。その結果、AssetChanged の役目が増えた。

### AR-73 類似のグループのワーカーが受けるジョブは、呼び手の無いルートからしか来ない。グループ化の設定はグループ化を止めない

- 分類: 未使用・複数経路・破綻 / 重さ: 中 / 確度: 確認済み
- 根拠: ジョブを送るのは `queue_photo_similarity_refresh` (`assets.rs:693-700`) だけで、その呼び手は `POST /photos/assets/:id/index-result` (`api/mod.rs:629-632`) だけ。このルートはどこからも呼ばれない。実際の更新は `photo_index_worker.rs:632-658,690-697` が `refresh_similarity_for_asset_by_id` を直接呼ぶ。`photo_similarity_detection_enabled` が効くのは `photo_index_worker.rs:815` の「ベクトルが要るか」だけで、定期の処理 (`similarity.rs:116-179`) にも一覧 (`faces.rs:325`) にも効かない。
- 影響: 類似の判定を変えても、片方の経路しか試されない。「類似を off にしたのにタブに出る」状態になる。
- 過去の決定: photo-search-cut-and-feature-removal-2026-09-21.md は「類似のタブと photo_similarity_worker は残す」とした (妥当)。Python の index-result から Rust の中の処理に移ったときの経路は掃除していない。

### AR-74 写真の全文検索 (FTS) の材料は 6 つの表にまたがり、作り直しの合図も 2 方式ある

- 分類: 破綻・拡張性 / 重さ: 中 / 確度: コードは確認済み。古いキャプションが FTS に残るのは処理の順しだいで推測
- 根拠: 材料は `photo_store/search.rs:264-414` (photo_asset_view、人物、media_image_captions、media_transcriptions、media_frame_captions、media_metadata.raw_metadata)。合図 1 はイベントに付いていく (`photo_search_index_worker.rs:692-757`)。合図 2 は書いた場所で直接積む (`media_meta.rs:264,349,444`、`ai_chat/media.rs:488`、`places.rs:711-727`)。メディアのワーカーが古いキャプションを消す所 (`media_metadata_event_worker.rs:218-256`) は、作り直しを積まない。
- 影響: 材料を 1 つ足す (例: 音声の要約) と、書く場所の全部に enqueue を足す必要がある。忘れても、次の再起動の突き合わせまで検索に出ないだけで、気付きにくい。上書きされた写真の古いキャプションを消しても FTS の文書は作り直されないので、古い内容で検索に当たり続けうる。
- 過去の決定: `photo_search_index_worker.rs:684-691` のコメント。

### AR-75 RAG のインデックスと写真のインデックスが互いの結果を当てにしているのに、順序の取り決めが無い。動画のフレームの抽出も 2 回実装している

- 分類: 破綻・複数経路 / 重さ: 中 / 確度: 確認済み
- 根拠:
  - RAG の動画のキャプションは、写真のインデックスのフレームのベクトルに場面を聞く (`rag_index_worker/video.rs:41-66,189-198` → `search_unified.rs:934-960`)。答えが無ければ一定の間隔で切り出す。写真の検索のテキストの担当は RAG の Qdrant を引き (`search_unified.rs:867-901`)、FTS は RAG が書いたキャプションを読む。
  - 同じ名前の関数が 3 組ある: `video_duration_seconds`・`video_frame_timestamps`・`extract_video_frame`。写真は `photo_index_worker.rs:957-1036`、RAG は `rag_index_worker/video.rs:13-140`。尺の終端を避ける処理は、RAG が「5 秒ちょうどなら 1 ms 手前」、写真が「尺の内側に収める」で違う。長さが有限かの確認は RAG にしか無い。縮小も別 (写真は長辺 1536、RAG は画素数の上限)。
  - 拡張子の一覧 `PHOTO_THUMBNAIL_REQUIRED_EXTENSIONS` (`photo_index_worker.rs:40-44`、37 個) は、`media_types.rs` の `THUMBNAIL_IMAGEMAGICK_EXTENSIONS` (32 個) の写しに 5 個を足したもの。
- 影響: RAG が先に動画を処理すると一定の間隔で切り出し、写真のインデックスが後から場面を得ても、キャプションを作り直す合図は無い。取り込んだ順やワーカーの混み具合で、動画のキャプションの質と写真の検索の結果が変わり、再現しにくい。一方の範囲を変える (例: RAG から写真のフォルダを外す) と、もう一方の検索が黙って弱くなる。ffmpeg の扱いを直すときは 2 か所を直す必要があり、片方だけ直すと同じ動画でベクトルとキャプションの時刻がずれる。
- 過去の決定: `video.rs:41-48` は「重い方 (視覚モデル) を軽い方 (埋め込み) の後にする」と意図を書いている。待つ・やり直す仕組みは無い。

### AR-76 CLIP の足切りの規則が 2 つあり、片方だけが設定で変えられる。モデルに依存するしきい値がほかにも定数で埋まっている

- 分類: 複数経路・一時しのぎ / 重さ: 中 / 確度: 確認済み
- 根拠: 写真の検索 (`search_unified.rs:53-77,836-838`) は下限 0.06・中央値の 1.5 倍で、env 3 つで変えられる。チャットで動画の場面を探す処理 (`ai_chat/media.rs:1190-1199`) は下限 0.06・中央値の 2.0 倍・上限 0.12 で、定数だけ。cosine の実装が 3 つ (`ai_chat/media.rs:1137`、`photo_store/similarity.rs:475`、`rag_search.rs:973`)。`FACE_CLUSTER_COSINE_THRESHOLD` 0.55 と `SIMILARITY_EMBEDDING_CONFIRM_THRESHOLD` 0.96 (`similarity.rs:255-260`) も定数。
- 影響: モデルは `PHOTO_IMAGE_EMBEDDING_MODEL` で変えられるが、しきい値は一部しか追従しない。モデルを替えると、検索は設定で合わせられても、チャットの場面の検索と類似のグループのしきい値は定数のまま残る。類似の判定は、比べるベクトルのモデルが同じかを確かめない。
- 過去の決定: photo-search-cut-and-feature-removal-2026-09-21.md「しきい値はモデルの持ち物なので設定にする」。チャットの規則 (video-search) はこれに沿っていない。

### AR-77 顔のクラスタの集計値・主クラスタ・照合の埋め込みの持ち方に、二重の表現と更新されない値がある

- 分類: 破綻・複数経路 / 重さ: 中 / 確度: 確認済み (利用者が統合を繰り返すことになるのは推測)
- 根拠:
  - `recalculate_face_cluster` (`faces.rs:833-879`) を書き込みのたびに 10 か所で呼ぶ。一方、一覧の SQL (`faces.rs:416-422`) はサブクエリで数え、`people_as_seen_by`・`clusters_as_seen_by` (`visibility.rs:165-259`) は管理者以外には件数と代表を数え直して置き換える。保存した集計値は、管理者の全体の表示のためのキャッシュになっている。
  - 主クラスタの表し方が 2 つある: `photo_people.primary_cluster_id` と `photo_person_clusters.relation='primary'` (`0001_init.sql:419,435-444`)。`repair_people_primary_clusters` (`people.rs:1051-1081`) で揃え直す。
  - `create_face_cluster` (`faces.rs:797-826`) は、最初の顔の埋め込みをクラスタに保存する。`photo_face_clusters.embedding` を更新する文はどこにも無い。統合元は `status='hidden'` になり (`:313-316`)、照合は active だけを対象にする (`:750-761`)。修正の記録 `photo_face_corrections` は書くだけで読まれない。
- 影響: 顔の操作を 1 つ足すとき `recalculate` を呼び忘れると、管理者の画面だけ数がずれる (片方の画面しか見ないテストでは気付かない)。主クラスタは、片方の表現だけを書く変更で食い違う。手で統合・移動・分割しても次に来る顔の照合は変わらないので、同じ人の統合を何度も繰り返すことになりうる。照合の方式を変える (平均の中心や複数の代表) には、埋め込みの持ち方から変える必要がある。
- 過去の決定: SR-63・SC-20 (0006 の持ち主ごとのクラスタ)。照合のコストがクラスタの数に比例する件は既知 (remaining.md 4) で、この件とは別。2026-10-13 に照合を書き込み接続の外へ出した ([face-cluster-match-outside-writer-2026-10-13.md](../../prs/face-cluster-match-outside-writer-2026-10-13.md))。照合が最初の顔の埋め込みだけを見る点は変えていない。

### AR-78 文字から人物を引く処理が 4 つある

- 分類: 複数経路 / 重さ: 中 / 確度: 確認済み
- 根拠: 本人用 (`api/photos/assets.rs:468-490`。クエリが名前を含むかで判定し、外れたらストアの `resolve_people` の SQL に回す)、公開の共有用 (`shares.rs:2958-`、ほぼ写し)、チャット (`ai_chat/tools.rs:1408-1460`。完全一致を先に試し、無ければ名前がクエリを含むかで、向きが逆)、RAG (`rag_search.rs:1476-1547`)。
- 何が起きているか: 別名の扱い、正規化 (空白の詰め方)、部分一致の向きが実装ごとに違う。
- 影響: 「佐藤」で引いたとき、ギャラリーのチップ・共有のページ・チャットで別の人物が候補になりうる。別名の規則を変えると 4 か所を直す必要がある。
- 過去の決定: なし。

### AR-79 ファイルとアセットが 1:1 なのに複数あるかのような API が残り、顔のクラスタの識別子も 2 系統ある

- 分類: 未使用・複数経路 / 重さ: 低 / 確度: 確認済み
- 根拠:
  - `list_assets_by_file_uuid` と `list_assets_by_ino` (`photo_store/assets.rs:143-178`) は Vec を返し、呼ぶ側は for で回す。`delete_assets_by_ino` と `delete_asset` (`:8-20`) は同じ関数で、asset_id という名前の引数で WHERE ino を引く。
  - 向きの更新が 2 回走る: `api/files.rs:2413-2415` と `:2432` は、どちらも `UPDATE media_metadata SET orientation`。
  - 文字起こし・OCR を読むときの 3 段のフォールバック (`media_meta.rs:109-150`) の 3 段目のキーを書けるのは、呼び手の無い `POST /files/:uuid/metadata/rich` だけ。
  - 顔のクラスタの識別子は、数値の id と cluster_key (`face_xxxx`) の 2 系統。cluster_ids と cluster_keys が要求・問い合わせ・SQL に並存する (`assets.rs:645-656`)。自由文から `face=` を拾う `extract_face_keys` (`faces.rs:387-405`)、RAG のクエリに `face=<key>` の行を足す処理 (`rag_search.rs:1531-1536`) が残るが、`:242-246` のコメント (PA-309) は「この行を持つ unit は無い」と書く。フロントは cluster_ids だけを送る。
- 影響: 「同じ blob に複数のアセット」を前提にした分岐が増え続ける。クラスタで絞る経路が 2 本あり、片方は使われていないのに保守が要る。
- 過去の決定: dedup の削除 (blob と inode は 1:1)、PA-309。

---

## フロントエンド

### AR-80 ビューアの選び方が 7 か所の判定の合成で決まり、どれも他を知らない

- 分類: 破綻・拡張性・複数経路 / 重さ: 高 / 確度: 確認済み (csv と mhtml はスクリプトで確かめた)
- 根拠:
  1. 登録表の順序と `test`・`acceptsText`: `fe/components/FileExplorer/Viewers/Registry.tsx:154-948` (66 行)
  2. インラインのメディアのページの判定: `FullPreviewOverlay.tsx:210-212`。`'video-native'` という id の文字列を名指しで除き、`isSpecializedImageFile` (`fe/utils/fileUtils.ts:43`) で振り分ける
  3. `.ts` を先頭のバイトで見分ける処理: `FullPreviewOverlay.tsx:200-205,311-323`
  4. 本文を読むかどうかを、表示先とは別に決める関数: `fe/components/FileExplorer/utils/previewText.ts:71-82`
  5. IIFE の 8 段 (アーカイブ → Gerber → エミュレータ → テキスト (.dat の特例) → バイナリ → 画像 → 動画 → 音声 → 最後の判定): `FullPreviewOverlay.tsx:1821-2049`
  6. 中身で振り分ける部品: `EdaSchematicPreview.tsx`、`GbDispatchPreview.tsx`
  7. 呼ぶ側の状態: `forceEmulatorActive` (`FileDetailsSidebar.tsx:239,327`) と、アーカイブの一覧の先読み (`FileExplorer.tsx:1465-1470`)
- 何が起きているか: 拡張子の重複を検査するテスト (`registry.test.ts:94-117`、`fileExtensions.test.ts`) は 1 しか見ない。4 は「テキストの種別で、専用のビューアが無いか、`acceptsText` を持つか」で決まり、実際の描画先 (1・5) を参照しない。`.csv` (office) と `.mhtml` はテキストの種別にも入っていて、`acceptsText` を持たない。そのため、オーバーレイは最大 8 MiB を本文として読み終えるまで「読み込み中」を出し、読み終えた後で Collabora や MhtmlPreview が同じファイルを読み直す。
- 影響: 新しい形式が既存の拡張子 (テキスト・ROM・画像・動画) と重なるとき、1〜7 のどれが先に効くかはコードを追わないと分からない。`.gb` の衝突は 1 のテストでは検出できなかった。テキストの種別に入る拡張子を専用のビューアに渡すと、知らないうちに「全文を先に読む」が付いてくる。
- 過去の決定: docs/frontend-preview.md:10-30 が 8 段の優先順を手で写している。コードに単一の出所が無いので、この文書が実質の仕様になっている。PA-319 (`FullPreviewOverlay.tsx:206-209`) は id による除外で塞ぎ、分散そのものは残した。

### AR-81 保存できるかどうかが、ビューアの宣言ではなく「拡張子の特例」と「開いた呼び手」で決まる。Office 文書を空にする筋がある

- 分類: 破綻・一時しのぎ・複数経路 / 重さ: 高 / 確度: 経路は手でも確認。Office の空の上書きは実機で未確認
- 根拠:
  - 保存の経路が 3 つある。テキストは呼ぶ側の `onSave` (`FileExplorer.tsx:1715-1736`。`editContent` を PUT する)、Scratch と MusicXML は `registerSaveHandler` (`Registry.tsx:747-749,830-832`)、draw.io は自分で PUT する (`DrawioPreview.tsx:100-106`)。
  - 拡張子の特例が 2 か所にある。ヘッダの保存ボタン (`FullPreviewOverlay.tsx:1514`) と Ctrl+S (`:696-700`) は、どちらも `isTextFile || endsWith('.drawio')` で決まる。
  - 閉じるときの「保存して閉じる」(`handleSaveAndClose`、`FullPreviewOverlay.tsx:770-783`) は拡張子を見ず、`onSave || customSaveRef.current` があれば `saveCurrentContent` を呼ぶ。`customSaveRef` が空なら `onSave` (FileExplorer の `handleSave`) に落ちる。
  - Office (`DocumentPreview.tsx:117-118`) は Collabora の `App_HasChanges` で dirty を立てる。登録の行 (`Registry.tsx:884-893`) は `onDirtyStateChange` しか配線せず、保存の処理を登録しない。
  - Office は本文を読まない (`needsPreviewText` が false) ので、`openFullPreviewWithContent` が入れた `editContent` の `""` (`FileExplorer.tsx:1459`) のまま。`handleSave` は共同編集のセッションが無ければ `PUT files/:uuid {content: editContent}` を送り、バックエンドはそのまま書く (`api/files.rs:1990-2005`)。
  - `FullPreviewOverlayProps` は 33 個で、呼び手ごとの機能の和集合になっている (`:113-151`)。`onSave` を渡すのは FileExplorer だけなので、AIChat (`AIChat.tsx:2729`) や PhotoExplorer (`:807`) から同じテキストを開くと読み取り専用になる。
  - `.musicxml` は保存の処理を登録しているのに、テキストの種別ではないので、保存ボタンも Ctrl+S も出ない (`.xml` の楽譜だけ出る)。
- 影響: Office 文書を編集して閉じ、「保存して閉じる」を選ぶと、文書を空の本文で上書きする筋がある (Collabora も WOPI で保存するので、どちらが後に書くかで結果が変わる)。ビューアに保存を足すたびに、オーバーレイの拡張子の特例 2 か所と登録の行の配線を手で合わせる必要があり、合わせ損ねると他の形式の保存の処理が呼ばれる。
- 過去の決定: `registerSaveHandler` のコメント (`FullPreviewOverlay.tsx:223-228`)「非テキストのビューアは自分で登録する」。draw.io と Office はこの約束の外にあり、拡張子の特例で穴を埋めている。

### AR-82 ファイル形式の対応表が `FILE_KIND_EXTENSIONS` の外に 8 系統あり、バックエンドが公開する表も使っていない

- 分類: 拡張性・複数経路 / 重さ: 高 / 確度: 確認済み
- 根拠:
  1. アイコン: `fe/components/FileExplorer/Components/FileIcon.tsx:11-25,55-66,116-118,142,148`。アーカイブの行は `['zip','rar','tar','gz','7z','xz','ace','lzh','lha']` で、archive の種別にある tgz・cab・bz2・tbz2・osz が抜け、種別に無い xz が入っている
  2. Utaformatix の対応判定 `isUtaformatixSupported` (`fe/utils/fileUtils.ts:101-106`): 16 の拡張子の直書きで、サービスが扱える `mxl` が無い
  3. Utaformatix の出力形式の表 (`UtaformatixModal.tsx:21-34`。アイコンのパスが 1 と重複)
  4. テキストエディタ: Monaco の言語の表 (`TextEditor.tsx:144-209`) と拡張子の配列 (`:232-240`)。`isSubtitle` は subtitle の種別の写し
  5. 動画: `isBrowserPlayableVideo` の MIME の表 (`fileUtils.ts:56-81`) と、`Registry.tsx:767` の 'video-native' の直書きの一覧
  6. 名指しの特例: `FullPreviewOverlay.tsx:680` (.mid)、`:698,1514` (.drawio)、`:877` (heic)、`:1114` (.zip)、`:1931,1935` (.dat)、`FileDetailsSidebar.tsx:239,327` (.zip)
  7. サムネイルを出すか: `FileGrid.tsx:113,120`、`FileList.tsx:197`
  8. 変換できるか: `FileDetailsSidebar.tsx:74-76` は種別で決め、`ConversionModal.tsx:69` はバックエンドの表で決める
  - バックエンドは `/api/v1/internal/media/capabilities` (`api/mod.rs:866`、`common/media_types.rs:370-393`) で、ブラウザでの表示・サムネイル・写真の拡張子の表を返す。フロントからの参照は 0 件で、代わりに `fileExtensions.ts:66,110` の「keep in sync」のコメントで同期している。
- 影響: バイナリの形式のビューアを 1 つ足すとき、触る場所は最低でも 10 か所ある。FileIcon を忘れても汎用のアイコンになるだけで、テストは落ちない。2 の食い違いで、`.mxl` には変換のメニューが出ない。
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

### AR-83 「API のパスは paths.ts の 1 か所」が成り立っておらず、フロントとバックエンドの契約を検査するものも無い

- 分類: 破綻・拡張性・未使用・複数経路 / 重さ: 高 / 確度: 確認済み (AST で数えた。Settings の誤ったパスは手でも確認)
- 根拠:
  - `fe/lib/api/paths.ts:59-119` に名前付きの組み立て関数が 26 個あり、本番のコードからの呼び出しは合わせて 28 件。そのうち 10 個は本番で呼ばれず、テストだけが使う (`fileContent`・`fileThumbnail`・`metadataByUuid`・`richMetadataByUuid`・`children`・`userInfo`・`config`・`publicShellConfig`・`publicLanguage`・`share`)。
  - 逃げ道の `api.fs()`・`fsPath()`・`api.public()`・`api.setup()` は、lib/api の外に 157 件・45 ファイルある。`files/{uuid}` は 9 ファイル、`config/shell` は 3 ファイルに書かれている。
  - ESLint (`eslint.config.js` の no-restricted-syntax) が禁じるのは `/api/` で始まるリテラルだけ。
  - HTTP の呼び方も 3 通りある (`apiClient.x` 150、`apiFetch` 76、`apiPost` 2)。`apiGet`・`apiPut`・`apiPatch`・`apiDelete` は呼び手が 0 (`fe/lib/api/client.ts:155-163`)。Photos (47 件) には API のラッパーの層が無く、チャットの送信 `api.fs('ai/chat')` は `AIChat.tsx:1167,1885` にその場で書かれている。
  - 存在しないルートを呼ぶ所:
    - `fe/components/Settings/Settings.tsx:857` の `GET files/1/metadata` (ルートの ACL の再読込) が、`files/:uuid/:filename` (`api/mod.rs:463`) に uuid="1" として当たる。同じファイルの 325 行は正しい `metadata/1` を使う。
    - `paths.ts:79` の `richMetadataByUuid` と `fileUrls.ts:72-75` の `buildRichMetadataUrl` は、存在しない `metadata/uuid/:uuid/rich` を作る (正しくは `files/:uuid/metadata/rich`)。呼び手は 0 で、`fe/lib/api/__tests__/paths.test.ts:31` が誤ったパスを正として固定している。
  - バックエンドの応答の型を TS の側で手書きしている。snake_case のフィールドを 2 つ以上持つ interface が 69 個あり、コードの生成は無い。同じ応答を別々の型で書いている例:
    - `PhotoAssetDetailResponse`: `photoShared.ts`・`photoTypes.ts` の系統と、`MediaInfoSheet.tsx:87-145` の系統
    - 共有の項目: 3 通り (`Dashboard.tsx:187` の `token: string`、`ShareSection.tsx:17` の `token: string|null`、`AlbumShareModal.tsx:22`)
    - `ServiceState`: 2 つ
    - Dashboard は `useState<any>`
- 影響: バックエンドでルートを改名すると、45 ファイルの文字列を grep で探す必要がある。漏れても lint もテストも落ちない (`files/1/metadata` が実例で、エラーはコンソールに出るだけ)。Rust の構造体を 1 つ変えると、TS の型を 2〜3 か所探して直す必要がある。共有の token が null を取りうるようになった変更は、ShareSection にしか反映されていない。
- 過去の決定: `paths.ts:1-12,30-34`「ルートを変えるときは 1 行を直せばよい」と ESLint の規則。禁じているのは接頭辞だけなので、規則は「/api/ を直接書かない」にとどまり、「ルートの定義が 1 か所」にはなっていない。`scripts/check-proxy-routes.sh` は中継の表しか見ず、バックエンドのルートとの対応は誰も確かめていない。

### AR-84 FileExplorer と SharedView が、一覧の操作とキーボードの選択を別々に実装している

- 分類: 複数経路 / 重さ: 中 / 確度: 確認済み
- 根拠:
  - `fe/pages/SharedView.tsx` (1,293 行) が自前で持つ: ソートと絞り込み (`:586-611`)、アップロード (352)、ドラッグ&ドロップ、新規フォルダ (383)、名前の変更 (415)、削除 (446)、選択分の ZIP のダウンロード (`:315-345`)。
  - ソートは、FileExplorer が W-21 で 1 回のソートに直した (`FileExplorer.tsx:1803-1838`) 前の版のまま。隠しファイルの絞り込み、タッチの複数選択とスワイプ (`useTouchMultiSelect`・`useRowSwipeActions`) が無い。共有のアップロードは 1 回の multipart の送信で、FileUploadProvider の分割・進捗・取り消しを使わない。新規フォルダの入力欄は `setTimeout(..., 50)` で選択する (`:223`)。
  - キーボードの選択のフック `useFileNavigatorSelection` (`fe/components/FileExplorer/utils/fileNavigator.ts:143-361`) を使うのは SharedView だけ。FileExplorer は同じモジュールから下位の関数だけを import し、選択の状態機械 (アンカー・範囲選択・Ctrl のトグル・Ctrl+A・Space・Enter・Delete・矢印) を約 260 行で再実装している (`FileExplorer.tsx:1355-1404,1985-2069,2084-2218`)。Home・End・Shift+Delete・Ctrl+C/X などは FileExplorer にしか無い。
- 影響: 一覧の挙動やキー操作の修正が、片方にしか入らない。認証した側と共有の側で、並び順・表示の対象・キー操作が違う。
- 過去の決定: W-21 の修正は FileExplorer だけを対象にした。remaining.md 28 は FileExplorer.tsx の分割の候補に選択を挙げていない。

### AR-85 TextEditor が 2 つ目の登録表になっている

- 分類: 拡張性・複数経路 / 重さ: 中 / 確度: 確認済み
- 根拠: `fe/components/FileExplorer/Viewers/Code/TextEditor.tsx:232-240,369-378` で真偽値を 29 個作り、`hasOwnPreview` は 29 項の OR (`:378`)、プレビューは 22 分岐の三項の連鎖 (`:738-905`)。サブビューア 10 個 (UnityStructureView・CadPreview・VectorPlotPreview・NetronPreview など) を静的に import し、`React.lazy` は 0 件。
- 何が起きているか: テキストの系統のサブ形式 (Markdown・TSX・JSONL・Graphviz・字幕・Unity など) を、Registry ではなく TextEditor の中で拡張子で振り分けている。CadPreview と VectorPlotPreview は three.js を静的に import するので、どの `.txt` を開いても three.js が一緒に読み込まれる。CadPreview は「Wireframe Box for placeholder」(`CadPreview.tsx:59`) を描く仮の部品で、届くのは `foo.stp.gz` を GzipPreview が TextEditor に渡したときだけ。`isHtml` に含まれる `mhtml` も、Registry が先に取るので届かない。
- 影響: テキストの系統のプレビューを足すと、TextEditor の 3 か所と import を直す必要がある。遅延読み込みの仕組みも無いので、足すほど全テキストの初回の表示が重くなる。
- 過去の決定: docs/frontend-preview.md の表がこの分岐を仕様として並べている。

### AR-86 「中身を見て決める」仕組みが 5 系統あり、zip の特別扱いが 5 経路、複合拡張子の扱いが述語と索引に漏れている

- 分類: 破綻・拡張性・複数経路 / 重さ: 中 / 確度: 確認済み
- 根拠:
  - 中身で決める仕組み:
    1. `acceptsText` (`Registry.tsx:39-45`)
    2. 振り分けの部品 (`EdaSchematicPreview.tsx:44-64`、`GbDispatchPreview.tsx:36-48`。どちらもファイル全体を取得する)
    3. オーバーレイの `.ts` のスニッフ
    4. ビューアの中での自己判定 (pcap・edf・molecule・vensim・certificate・v86 など)
    5. 「自分の形式でなければテキストへ」の 2 つの実装。EdaSchematic は先頭 20,000 文字を `<pre>` で出し、1 はオーバーレイの TextEditor に戻す (8 MiB の上限、Shift_JIS の判定、編集可)
  - zip の特別扱い: コミックは拡張子、埋め込みのプレビューは拡張子と自前の一覧、ebook は extensions に `'zip'` (`:569`)、Gerber はバックエンドの archive_type をオーバーレイが自前のタブの状態で描く (`FullPreviewOverlay.tsx:260,913,1867-1897`)、ROM の zip はオーバーレイが `rom/detect` を叩く (`:746`)。
  - 複合拡張子: `extensionOf` は最後の 1 区切りしか返さない (`fileExtensions.ts:29-32`)。`.nii.gz` 1 つのために 4 か所を直している (`isNiftiFile`、`isGzipFile` の除外、Registry の nifti の行の `'gz'`、スナップショット)。netron は `'data'`・`'json'`・`'bin'` を、ebook は `'zip'` を宣言するので、すべての `.json`・`.bin`・`.zip` で余分な test が走る。`GzipPreview.tsx:57-81` は中身を画像・テキスト・バイナリの 3 択でしか見ない。
- 影響: 次に衝突する拡張子を足すとき、どの仕組みを選ぶかの基準が無い。判定に外れたファイルの表示 (編集できるか、文字コード、サイズの上限) が仕組みによって変わる (SPICE の `.lib` は 20,000 文字の読み取り専用、`pom.xml` は編集できる)。`.vcd.gz`・`.pcap.gz`・`.fits.gz` などは、ビューアごとに特例を書かないと開けない。
- 過去の決定: preview-extension-conflicts で衝突ごとに個別に判断してきた (個々の判断は妥当)。`fileExtensions.ts:13-19`「複合拡張子は明示的な関数に置き、例外を見えるようにする」は、そのたびに Registry の extensions まで広げる必要があることを含んでいない。

### AR-87 ビューアの登録表の契約が `any` で、propsMapper の 9 割が同じ定型文

- 分類: 破綻・拡張性 / 重さ: 中 / 確度: 確認済み
- 根拠: `ViewerDefinition.component: React.LazyExoticComponent<React.FC<any>>`、`propsMapper: (common: any) => any` (`Registry.tsx:46-47`)。`ViewerProps` (`:6-24`) を使うのは MusicXmlViewer だけ。66 行のうち `fileUuid: c.actualFileUuid` が 65 行、`filename: c.actualFilename` が 60 行。sqlite だけ `uuid` (`:793`)。先に取得した中身の prop の名前が `initialData`・`initialText`・`initialBytes` の 3 種類。オーバーレイは `resolveViewerProps` に 21 個のキーを渡し (`FullPreviewOverlay.tsx:1826-1838`)、そのうち 8 個を読むのは到達しない 'video-native' の行 (AR-115) だけ。
- 影響: ビューアの props の名前を変えても、登録の行の誤りはコンパイルで見つからない。中身を渡して描かせる仕組み (gzip の中の形式、振り分けの部品) を共通にしようにも、受け口の名前が揃っていない。
- 過去の決定: なし。

### AR-88 Range でファイルの先頭を読む処理が 4 つある

- 分類: 複数経路 / 重さ: 中 / 確度: 確認済み
- 根拠: `fe/lib/rangeBuffer.ts:41,66,133`、`fe/components/FileExplorer/utils/previewText.ts:89,168,201,223`、`Viewers/Common/MediaInfoPanel.tsx:37`、`Viewers/Code/BinaryPreview.tsx:47,200-207` (axios で Range)。`V86Preview.tsx:5` は lib ではなく previewText の `fetchHeadBytes` を使う。
- 何が起きているか: `rangeBuffer.ts` の冒頭は「サーバーが Range を無視しても読み過ぎない」ことを保証している。BinaryPreview の axios 版は本文をストリームで切れないので、この保証を受けない。
- 影響: Range の周り (416 の扱い、総サイズの解釈) を直すとき、4 か所を揃える必要がある。先頭だけ読みたい新しいビューアが、どれを使うべきか分からない。
- 過去の決定: `rangeBuffer.ts:5-8` (PA-211) で共通にしたが、先にあった 3 つの実装は移していない。

### AR-89 画像の描画の部品が 4 つに分かれ、3D と 2D のキャンバスの土台も各ビューアが手で書いている

- 分類: 複数経路・拡張性 / 重さ: 中 / 確度: 確認済み
- 根拠:
  - 画像:
    1. `ZoomablePreviewImage.tsx` (1,498 行、`:789-1140` に独自のホイール・タッチ・ポインタ・マウスの処理)
    2. `LayeredImageShell.tsx` と `useStagePanZoom` (PSD・XCF)
    3. XPM・XBM・Netpbm の 3 ファイルが同じ枠を手で写す。`computeAutoZoom` が 3 回あり、XBM だけホイールが無い
    4. DDS・TGA はズームが無い。`DdsPreview.tsx` (44 行) はサーバーのサムネイルを `<img>` で出すだけ (docs/frontend-preview.md:56 の「ブラウザでデコード」と食い違う)
  - 3D: three.js のビューアが 9 個あり、それぞれが `WebGLRenderer`・カメラ・`OrbitControls`・RAF のループを自前で作る。リサイズは ResizeObserver が 6 個、window の resize が 3 個。DPR の上限は多数派が `min(dpr, 2)` で、VectorPlot と MMD は上限なし。後片付けは `disposeThreeScene` が 6 個、手書きが 3 個。
  - 2D: `useCanvasViewport` を使うのは 5 個で、Dxf・Gerber・Vcd・Edf・Nifti・GeoMap はホイールとポインタを自前で処理する。自前で ResizeObserver を作るファイルが 23、`useElementSize` を使うのが 16。
- 影響: ピクセルの画像の形式を足すと、どの部品に載せるかで、ズーム・情報のシート・回転・OCR の有無が変わる。「全部の 3D のビューアにコンテキストロスの対策を入れる」には 9 ファイルを直す必要がある。
- 過去の決定: `useStagePanZoom.ts:13-16` は 2 系統を認めている。ic-vensim の「3D は OrbitControls に統一」は操作系の統一にとどまり、土台は対象外だった。

### AR-90 全画面のオーバーレイが、写真の顔の管理・回転・OCR・写真の詳細の取得を抱えている

- 分類: 破綻 / 重さ: 中 / 確度: 確認済み
- 根拠: 顔の操作 (名前を付ける・顔ではない・別人へ移す・外す・人物の一覧) が `FullPreviewOverlay.tsx:1178-1370` に約 190 行ある。ほかに回転 (`:346-382`)、OCR (`:384-440`)、写真の詳細の取得 (`:960-1015`)。同じ API (`POST /people`、`/face-clusters/:id/person`) を `Photos/PeopleWorkspace.tsx:649,2259` も別に実装している。
- 影響: 顔の API の仕様が変わると、Photos とオーバーレイの 2 か所を直す必要がある。形式を問わない表示の殻に写真のドメインの書き込みが同居しているので、オーバーレイを分けるとき、この塊がビューアの選択と絡んで切りにくい。
- 過去の決定: remaining.md 28 は FullPreviewOverlay を行数と useState の数でしか記録しておらず、責務の内訳は無い。

### AR-91 SSE の購読が 6 通りに実装され、切れたらつなぎ直すフックを使うのは 2 画面だけ

- 分類: 複数経路 / 重さ: 中 / 確度: 実装の重複は確認済み。止まるかどうかは推測
- 根拠: `fe/hooks/useReconnectingEventSource.ts` を使うのは `Dashboard.tsx:411` と `LogViewer.tsx:106` だけ。自前の EventSource は `fe/hooks/useFsWatcher.ts:62` (fs/events)、`PhotoExplorer.tsx:1079` (photos/events)、`ImageUpscaleProvider.tsx:147`、`useFileOperations.ts:79`、`useSidebarFileDetails.ts:436`。チャットは fetch で受けて `chatStream.ts` で読む。300 ms でまとめて流す処理が `useFsWatcher.ts:76-86` と `PhotoExplorer.tsx:1081-1090` に別々にある。
- 何が起きているか: フック自身の説明 (`useReconnectingEventSource.ts:24-33`) が「ブラウザ自身の再接続は HTTP エラーで永久に止まる」(PA-290) と書いているのに、一覧の更新と写真の更新はこのフックを使わず、onerror でログを出すだけ。
- 影響: バックエンドの再起動などで HTTP エラーとして切れると、エクスプローラと写真の自動の更新が再読込まで止まりうる。購読を 1 つ足すとき、どの実装をまねるかが決まっていない。
- 過去の決定: 「Both use this now」は 2 画面に限った話で、直しの範囲が直接報告された 2 画面で止まっている。

### AR-92 キーボードの単一のディスパッチャは、エクスプローラの系統しか覆っていない

- 分類: 破綻・複数経路 / 重さ: 中 / 確度: 定義の数と listener は確認済み。Escape の二重の処理は推測
- 根拠:
  - `fe/shortcuts/registry.ts:8-31` は 'photos' と 'chat' のスコープを宣言するが、定義の行は 0 で、`useShortcutScope('photos'|'chat')` の呼び出しも 0。行の数は explorer 20、preview 15、player 11、app 1、modal 1。
  - window に keydown を直接付ける所: 写真の 6 か所 (`DuplicateDeleteModal.tsx:27`、`MapAreaPicker.tsx:81`、`PeopleWorkspace.tsx:357`、`PersonMergeModal.tsx:44`、`PhotoDatePicker.tsx:65`、`PhotoFilterBar.tsx:103`)、`Sidebar.tsx:60`、`MidiDAWPlayer.tsx:1326-1341`、`MediaInfoSheet.tsx:647`、`FileContextMenu.tsx:66`。
  - 共有のモーダルの枠 `fe/components/common/NestedModalShell.tsx` (使い手 6) は ShortcutModalScope を置かない。
  - モーダルがキーボードを持つ仕組みは 4 通り: モーダルの中に ShortcutModalScope (11 ファイル)、親が開いているモーダルを列挙 (`FileExplorer.tsx:761-764` の 3 つだけ)、window の keydown、要素の onKeyDown。モーダル自体の作りも 3 系統: NestedModalShell、ConfirmDialog、手書きの portal と backdrop。
  - 全画面の Space は持ち主が 3 つある。`preview.togglePlay` (`FullPreviewOverlay.tsx:679-695`) は付かない参照の要素を操作しようとし、要素が無くてもキーを握りつぶす。MidiDAW の分は `.mid` の名指し (`:680`) で譲るが、`.midi` と MusicXML の DAW のタブは名指しの外。
- 影響: 写真やチャットにショートカットを足すとき、registry に行を足すのか window の listener を足すのかを毎回選ぶ。NestedModalShell で新しいモーダルを作っても、下の画面のショートカットは止まらない。プレイヤーにフォーカスが無いと、全画面の Space は何もせずに消費される (ヘルプには「再生 / 一時停止」と出る)。
- 過去の決定: `registry.ts:1-6`「Adding a binding means adding one row」、`ShortcutModalScope.tsx:12-18`。仕組みは良いが、適用されないまま宣言だけが残ったスコープが、全体を覆っているように見せている。

### AR-93 URL と履歴の持ち主が決まっていない (ルーターが無く、10 ファイルが history を直接書く)

- 分類: 破綻・拡張性・複数経路 / 重さ: 中 / 確度: 確認済み
- 根拠:
  - `history.pushState`・`replaceState`・`back` を書く所が 31 か所・10 ファイル。popstate の listener は 8 個 (`PrivateAppShell.tsx:91`、`AIChat.tsx:2023`、`FileExplorer.tsx:575,1636`、`AlbumsView.tsx:365`、`PeopleWorkspace.tsx:337`、`PhotoExplorer.tsx:644`、`PlacesView.tsx:259`)。
  - history.state のキーは 5 種類と `aiChatPreview`。履歴の補助の関数 `photoUiHistory.ts` は 3 か所で迂回されている。
  - タブの定義は 3 か所にある (`PrivateAppShell.tsx:30` の TAB_KEYS、`:230-246` の renderContent と表示の条件、`Sidebar.tsx:67-77` のメニューと表示の条件)。
  - タブをまたぐ移動は、偽の PopStateEvent で行う (`FullPreviewOverlay.tsx:1194-1210` は `/photos?person=` を pushState した後に `dispatchEvent(new PopStateEvent(...))`)。移動する側が、写真の画面のクエリの名前を知っている。
  - 無効なタブの扱いも揃っていない。写真が無効なら tab と URL を explorer に直す (`PrivateAppShell.tsx:178-192`)。チャットが無効なときや、管理者でない人の dashboard・logs では、URL をそのままにして FileExplorer を描く (231-241)。
- 影響: タブを 1 つ足すと、TAB_KEYS・renderContent・Sidebar・翻訳の 4 か所を直す必要がある。URL で開く画面を 1 つ足すと、listener と state のキーが 1 つずつ増える。他の画面への深いリンクは、その画面のクエリの名前を知らないと書けない。
- 過去の決定: なし。

### AR-94 言語・シェルの設定・利用者の情報・表示領域の寸法の扱いが、経路ごとに違う

- 分類: 複数経路・破綻 / 重さ: 低 / 確度: 確認済み (表示領域の見た目への影響は推測)
- 根拠:
  - 言語を決める場所が 4 つあり、方針が 3 通り: `fe/i18n.ts` の言語の検出、`PrivateAppShell.tsx:151` (保存済みの選択が無いときだけ管理者の既定)、`pages/SharedView.tsx:233` (常に管理者の既定で上書き)、`Config/UnifiedConfigForm.tsx:403` (インスタンスの既定を変えると、管理者自身の UI の言語も変わって保存される)。
  - `config/shell` は ExternalServicesProvider と ConfigProvider で 2 回取る。SharedView は `config/language` (その部分集合) を別に取る。`configService.getShellConfig` は使われない。
  - `fe/components/UserProvider.tsx:22-237` は、認証・`showHidden` (localStorage)・回線の速度の測定を兼ねる。公開のルートの判定が `App.tsx:61-64` と `UserProvider.tsx:32` の 2 か所にあり、後者は通らない。
  - 表示領域の寸法は、`PrivateAppShell.tsx:97-133` が CSS 変数 `--app-viewport-*` を書き、`fe/hooks/useViewportMetrics.ts` が同じ listener を state として持つ。SharedView は `var(--app-viewport-height)` を使うが、書き手が PrivateAppShell にしかないので初期値のまま。
- 影響: 共有のリンクの訪問者は、自分の言語の選択が効かない。インスタンスの既定を変えた管理者は、自分の個人の設定まで暗に書き換える。エクスプローラの表示の設定を変えると、利用者の情報を使う全画面が再描画される。スマホのキーボードや visualViewport のずれを、共有のページだけが追わない。
- 過去の決定: `ExternalServicesProvider.tsx:12-19` は 2 回の取得を意図的としている。

### AR-95 動画のプレイヤーに取得の仕組みを差し込む口が無く、MSE・HLS が要る動画とプレイリストの音声はブラウザの標準の controls で出る

- 分類: 拡張性 / 重さ: 低 / 確度: 確認済み
- 根拠: `Viewers/Video/MpegtsPlayer.tsx:79-88` (flv・m2ts・mts)、`PlaylistPreview.tsx:114-119` (HLS の `<video controls>`)、`:501-505` (`<audio controls>`)。`VideoPlayer` が受け取るのは URL の文字列だけ (`VideoPlayer.tsx:31-33`)。
- 影響: これらの形式では、player のスコープのショートカット、ジェスチャ、文字起こしのパネル、プレビューの元の切り替えが使えない。プレイヤーに機能を足しても、こちらには届かない。
- 過去の決定: なし。

---

## セットアップ・運用・他のアプリ

### AR-96 コンテナの側のインストーラは 3,260 行の引用ヒアドキュメントで、ホストの側と同じ関数を写しで持つ

- 分類: 複数経路・破綻 / 重さ: 中 / 確度: 確認済み (diff で一致を確かめた)
- 根拠: 非同期のジョブの基盤は async-setup.sh:1404-1661 と 3486-3743 で、空行 1 つを除いて完全に一致する (258 行)。dev 用の 3 部目が 5111-5223 (約 110 行) にある。log・die・now_ns・format_duration_ns・run_timed_step も 42-93 と 1700-1751 に 2 部ある。ヒアドキュメントの範囲は 1696-4955。CI はヒアドキュメントに `bash -n` を掛けるだけ (ci.yml:94-95)。
- 何が起きているか: コンテナの側のスクリプトは `<<'INSTALL'` の引用ヒアドキュメントで、ホストの側の関数を参照できない。そのため、ジョブの基盤・計時・ゲートウェイの列挙を丸ごと写している (合わせて約 430 行)。1 つのファイルの中で、インストール・設定の生成・ユニットの登録・検証が、`--phase bootstrap|workers|all` の粒度でしか分かれていない。
- 影響: ジョブの基盤の不具合 (例: トラップの扱い) を直すときは 3 か所を直す必要があり、dev 版はすでに機能を減らした写しになっている。shellcheck も掛かっていない。
- 過去の決定: async-setup.sh:3789「コンテナ内スクリプトは別ファイルになるため」。別のファイルにすることと写すことは別の判断。

### AR-97 設定を 1 つ変えるにも全工程をやり直し、毎回 9 GB 級の native-stack を詰めて送る

- 分類: 破綻・一時しのぎ / 重さ: 中 / 確度: 確認済み (時間は測っていない)
- 根拠: async-setup.sh:1364-1395 (tar が除くのは native-stack/{work,build,dist} だけ)、2241-2255 (展開を省くのは、送った後に manifest が同じだったときだけ)、1-12 (サブコマンドは settings しか無い)、5365-5394 (main)、2209-2213 (`wait_for_repo_archive` が `sleep 1` でファイルを待つ)。
- 何が起きているか: ホストからは常に全工程が走る (コンテナ・プロキシ・tar と push・bootstrap・workers の 9 ジョブ・dev の工程)。ペイロードは作業ツリー全体の tar.gz で、gitignore の native-stack (コメントでも「about 9 GB」) を含む。Caddyfile・env・ユニットだけを作り直す入口は無い。
- 影響: TOML の値を 1 つ変えても、9 GB の gzip と push、Authentik の再設定、cargo と pnpm の差分の判定を全部くぐる。
- 過去の決定: PA-168 (2215-2262) は「展開し直さない」最適化で、送ることは対象にしていない。

### AR-98 dev モードは本番の手順と並ぶ第 2 の系統で、一覧がすでに食い違っている

- 分類: 複数経路 / 重さ: 中 / 確度: 確認済み
- 根拠: `DEV_MODE` の分岐は 29 か所 (コンテナの側に 12 か所)。configure_dev_runtime の venv の作り方 (async-setup.sh:5048-5068) は install_ai_worker (3041-3062) の写しで、pnpm の検証 (5070-5082) は install_pinned_pnpm (2170-2183) の写し。enable と restart の一覧が 5091・5238・5243 に、stop の一覧が 5018・5030 にある。stop の一覧には rag-llama-embedding が無いが、start (5243) は再起動する。dev でもペイロードを送って展開し、秘密の入った compose (2380) をソースの木に書き、そのあと dev のマウント (5023-5036) で木ごと隠す。
- 影響: venv の作り方を変える (例: SC-72 のハッシュ化) と、2 か所を直す必要がある (2169 のコメント「The configure_dev_runtime heredoc does the same」が、それを人に頼んでいる)。本番で確かめていない経路が dev だけで動くことも、その逆も起きる。
- 過去の決定: 2166-2169 のコメント。セキュリティの面は SD-93。

### AR-99 既定値が開発者の環境 (Tailscale の 100.89.33.65) に固定されている

- 分類: 一時しのぎ / 重さ: 中 / 確度: 確認済み (lxc の proxy が失敗するところは推測)
- 根拠: async-setup.sh:174-175,179 (APP_PUBLIC_URL・AUTHENTIK_PUBLIC_URL・PUBLIC_BIND_ADDRESS の既定値)、660・698 (dev の既定)、rag-deploy.toml.example:17,27-28、docs/setup.md:67-68、scripts/mobile-density-measure.mjs:27、`apps/mobile-app/lib/screens/login_screen.dart:101`。
- 何が起きているか: 公開の URL と LXD の proxy の待ち受けのアドレスの既定値が、特定のホストの Tailscale のアドレス。書かなければその値が使われ、FS_ENV_DEFAULTED にも「既定値」として載る。
- 影響: 別のホストで設定を書かずに流すと、存在しないアドレスで proxy を立てようとする。URL と Cookie の判断も、その架空の URL を基準にする。
- 過去の決定: なし。

### AR-100 GPU の判定を 3 言語の 6 か所で別々に行い、ONNX の CUDA 以外の経路は届かない

- 分類: 複数経路・拡張性・未使用 / 重さ: 中 / 確度: 確認済み
- 根拠:
  - ホスト: `scripts/setup/gpu_attach_plan.py:18-31` (LXD の vendor id)。コンテナ: async-setup.sh:3324-3327 (`/dev/kfd`・lspci)。インストーラ: `apps/ai-worker/install_worker_requirements.py:70-123` (nvidia-smi の compute_cap が 7.5 未満なら cu126、Intel は sysfs)。
  - 実行時: `ai_worker_common.py:85-169` (NVML の空き VRAM)、`face_worker.py:257-284` (torch.cuda・mps)・`:129-155` (ONNX の provider の順)、`ocr_worker.py:346-356` と `face_worker.py:67-80` (fp16 は sm7 以上という同じ規則が 2 つ)。
  - Rust: `common/native_binaries.rs:183-219` (cuda13 は 7.5)・`:252-282` (Intel の判定は Python と同じ実装)、`common/hwaccel.rs:53-80`。
  - face_worker は ROCm・MIGraphX・OpenVINO の provider を順に試すが、インストーラが入れる onnxruntime は CUDA 版か CPU 版だけ (`install_worker_requirements.py:126-168,276-296`、`scripts/hashed-locks.sh:41-44`)。torch にも ROCm のインデックスが無い。docs/setup.md:272 は今も onnxruntime-openvino を選べると書く。
- 影響: AMD や Intel の GPU では、native の部品 (llama.cpp・whisper.cpp) は HIP や Vulkan で動き、Python の 3 サービスは CPU で動く。どちらになるかを 1 か所で知る手段が無い。新しい GPU の世代や種類を足すと、5 か所前後を直す必要がある。
- 過去の決定: requirements-torch-cu126.txt のコメント、`native_binaries.rs:183-186`。Pascal の GPU の機械が Vulkan を要するのも同じ根。

### AR-101 対応するディストリビューション・Python の版・アーキテクチャを部品ごとに決めていて、LXD_IMAGE は設定なのに実質 ubuntu:26.04 に固定

- 分類: 拡張性 / 重さ: 中 / 確度: 確認済み (zip の中身が x86_64 だけなのは推測)
- 根拠: 設定の表の LXD_IMAGE (async-setup.sh:177)。1057-1061 は `ubuntu:X.Y` だけを受け付け、apt のリポジトリは Ubuntu 用 (1893-1899,2086-2089)。ロックの一覧は Python 3.14 用だけで、版が合わなければインストーラが止まる (`install_worker_requirements.py:391-396`)。yomitoku は Python 3.14 のために 0.4.1 が上限。Real-ESRGAN は ubuntu の zip を 1 つ、sha256 も 1 つで固定し、機械を見ない (3072・3146)。rustup (2106-2109) と Ollama (3317-3321) は機械ごとの値を持ち、cu126 は x86_64 だけ。
- 何が起きているか: venv はコンテナの python3 で作るので、ディストリビューションの版が Python の版を決め、その版がロック・yomitoku・openvino の有無を決める。
- 影響: LXD_IMAGE を変えると AI ワーカーを入れられない。aarch64 の機械では、ほかの部品は入るが、高解像度化だけが x86 のバイナリになる見込み。
- 過去の決定: hashed-installs-2026-10-10.md。

### AR-102 ハッシュ付きの一覧を作る道具が 2 種類 (uv と pip-compile) あり、requirements.lock の作り方も 2 通りで、片方は循環している

- 分類: 複数経路・一時しのぎ / 重さ: 中 / 確度: 確認済み
- 根拠: `scripts/hashed-locks.sh` (uv) が ai-worker・bootstrap・code-sandbox を、yt-dlp だけは pip-compile で作る (docs/setup.md:307-313。`yt-dlp-requirements.txt:2` の見出しは「Python 3.12」)。`apps/ai-worker/requirements.lock` の 1-3 行は「GENERATED -- 手編集禁止」で ai-worker-freeze-lock.sh で作るとし、docs/setup.md:304 は「requirements.lock を書き換えてから」と案内する。取得先のインデックスの URL・組み合わせの表・sdist の一覧が、`hashed-locks.sh:54-58,100-106` と `install_worker_requirements.py:33-56,276-296` に重複している。`requirements-torch-pypi.txt:2-4` のコメントは古い。
- 何が起きているか: freeze に使う venv は locks から作られ、locks は requirements.lock を制約にして作られる。そのため freeze では版が上がらない。版を上げるには手で書くしかなく、それは「手編集禁止」と矛盾する。CI は、一覧と入力が合っているかを見ていない。
- 影響: 組み合わせを 1 つ足すには、シェルと Python の両方の表を直す必要がある。入力を変えて一覧を作り直し忘れても、気付く仕組みが無い。
- 過去の決定: hashed-installs-2026-10-10.md、SC-72。

### AR-103 native-stack-dist.sh と web-assets-dist.sh が同じ配布の仕組みを写しで持ち、すでに分岐している。native-stack は機械を問わず全部入りの 1 束

- 分類: 複数経路・拡張性 / 重さ: 中 / 確度: 確認済み
- 根拠: `scripts/native-stack-dist.sh:38-79,254-291` と `scripts/web-assets-dist.sh:39-90,158-196` の関数 (repo_slug・manifest_get・verify_sha256・curl_fetch・gz・ensure_auth_header_file・download_asset) が同じで、cmd_upload もほぼ同じ (約 130 行)。分割 (parts) と完了の印 (PA-180) は native の側だけ。モデルの URL はシェルの中の Python の dict (218-221)。native-stack.manifest.json は機械の区別を持たない。配布物の扱いは 2 通りで、public/ には約 75 MB が git で追跡され (voice 36 MB・netron 15 MB・excalidraw 13 MB)、Releases の側には約 350 MB ある。
- 影響: x86 の CPU だけの機械も、arm64・CUDA・ROCm のバンドルを含む 2 GB 超の束を取る。配布の不具合を直すときに 2 か所を直す必要がある。バックエンドや機械を 1 つ足すと、すべてのノードの取得が大きくなる。
- 過去の決定: `web-assets-dist.sh:7`「仕組みは native-stack-dist.sh と同じ」。

### AR-104 ai-worker の 3 つのモードの分離を 9 か所の if で守っていて、状態の取得の経路だけ漏れている。テストは本番で使わない all モードで回る

- 分類: 破綻 / 重さ: 中 / 確度: コードで確認済み (VRAM は測っていない)
- 根拠: `apps/ai-worker/main.py:94-98` (既定は "all")。219・363・503・515-516・597・690-696 の 9 か所がモードを確かめる。`collect_device_status` (215-231) はモードを見ずに `runtime.ocr_status(ensure_loaded)` と `face_runtime.face_status(ensure_loaded)` を呼ぶ。`startup_benchmarks.rs:914` は `?ensure_loaded=true` を付けて、yomitoku・face・clip のそれぞれに呼ぶ (1118・1238・1336)。`tests/test_device_status_api.py:94-135` は all モードで動く。face_worker.py は顔 (InsightFace) と画像の埋め込み (SigLIP) の 2 群を持ち、ファイルの分け方とモードが一致しない。`/api/ai/device-status` の別名はテストからしか呼ばれない。
- 何が起きているか: 「1 プロセスは 1 つのモデル群だけ」という不変条件を、構造ではなくハンドラごとの if で守っている。
- 影響: 起動時のベンチマーク (auto は 7 日ごと) のたびに、同じ GPU の上で 3 プロセスが他のモデル群も読み込み、アイドルのアンロード (120 秒) まで VRAM を余分に使う。
- 過去の決定: `main.py:90-93`「all (legacy combined worker, used by tests)」。

### AR-105 AI ノードの whisper のために、Rust の toolchain とバックエンドのクレート全体のビルドが要る。AI ノードでは worker-config の経路が切れる

- 分類: 破綻 / 重さ: 中 / 確度: 確認済み
- 根拠: async-setup.sh:2937-2949 (AI ノードでも install_rust と `cargo build --bin whisper_service --bin rag_convert_run`)。Cargo.toml は 1 パッケージ `fs` で、`src/bin/whisper_service.rs` は `fs::*` の薄い包み。設定の表の検査の許可の一覧は、バイナリが読む名前を人手で決めている (`scripts/settings-registry-allow.txt:60-76` の 17 行)。AI ノードでは INTERNAL_BACKEND_API_URL を空にし (880)、`fetch_remote_config` がすぐ戻る (`ai_worker_common.py:223-226`)。
- 何が起きているか: AI サービスは 3 つの技術で書かれている (Python の 3 サービス、バックエンドのクレートの中の whisper、llama-native-launcher)。`/api/ai/status`・load・unload の約束事は、`main.py` と `whisper_service.rs` で別々に実装している。
- 影響: 軽い推論のノードに、rustup と 8 万行のクレートのビルドが要る。管理画面で変えた AI の設定 (OCR のデバイス・顔検出の on/off) が、リモートのノードには黙って効かない。
- 過去の決定: 設定の表 197 の説明、2938-2939 のコメント。

### AR-106 Rust と TS のテストが async-setup.sh を文字列として読んで、セットアップの不変条件を検査している。シェル自身の検査は bash -n だけ

- 分類: 破綻・複数経路 / 重さ: 中 / 確度: 確認済み
- 根拠: Rust は 7 ファイル 8 か所 (`convert_broker.rs:879`、`converter.rs:1810`、`image_upscale_worker.rs:1564`、`ai_chat/mcp.rs:1723`、`common/app_config.rs:184,215`、`imagemagick.rs:237`、`api/shares.rs:5141`)。`app_config.rs` のテストのモジュールには async-setup.sh の不変条件の検査が 8 本ある (183-371)。TS は `fe/__tests__/caddyFrontendPolicy.test.ts:14`、`swfFrame.test.ts:11`、`stepImportWorker.test.ts:11`。CI は `bash -n` だけ (ci.yml:94-95)。
- 何が起きているか: 2 か所に書いた値 (rag-convert や rag-mcp の名前、CSP の文字列、ImageMagick の許可するコーダ、compose のネットワーク、ユニットの Wants) を、正規表現や部分一致で突き合わせている。
- 影響: シェルの書き方を変える (ヒアドキュメントの名前、改行、関数の分割) と、関係の無い cargo test が落ちる。逆に、テストが見る形から外れて書かれた値は検査されない。AR-96 (ファイルを分ける) を妨げる要因でもある。
- 過去の決定: 各テストのコメント (例: `converter.rs:1806-1808`)。

### AR-107 CI が見ていないものがある

- 分類: 破綻 / 重さ: 中 / 確度: 確認済み
- 根拠: ci.yml:29-130 のジョブは backend・frontend・registry・audit の 4 つ。見ていないもの:
  - `apps/ai-worker/tests` の 9 ファイル (1,777 行)
  - `apps/mobile-app/test` の 10 ファイル (844 行)
  - ロックの一覧と入力の整合
  - Python の依存の監査 (`scripts/audit-deps.sh` も cargo と pnpm だけ)
  - shellcheck
  - vite build (ci.yml:3-5)
  - pub の死蔵 (AR-117)
  - フロントとバックエンドのルートの対応 (AR-83)
  - コードのコメントからの文書の参照 (AR-9)
- 何が起きているか: ai-worker のテストは全部の venv (数 GB) が要る作りで、dev のコンテナでしか回らない。Flutter には実行環境が無い。
- 影響: AR-104 の分離の漏れ・ロックのずれ・モバイルの退行は、どれも CI では見つからない。
- 過去の決定: ci.yml の冒頭のコメント「最小の CI」。

### AR-108 画像の受け渡しの形式が JSON (base64) と multipart の 2 系統で、Rust の側のクライアントがそれぞれ別に 415 のときの戻り方を持つ

- 分類: 複数経路 / 重さ: 低 / 確度: 確認済み
- 根拠: `apps/ai-worker/main.py:153-171,330-357,414-494`。Rust の側は `photo_index_worker.rs:187-236` (`multipart_unsupported` の印)、`rag_index_worker/ocr.rs:61-89` (`post_multipart_value` と json_fallback)、`startup_benchmarks.rs:1131-1150,1252-1272` (JSON だけ)。python-multipart はすべての一覧に入っている。
- 何が起きているか: このセットアップで入れたワーカーは、常に multipart を受け付ける。415 からの戻りが効くのは、入れ直していない古い AI ノードだけ。
- 影響: 画像を送るエンドポイントやクライアントを足すたびに、2 つの形式と戻り方を実装する。
- 過去の決定: `main.py:162-166`「The JSON shapes stay accepted forever」(W-20 は解決済み)。「いつまで」の基準が無い。

### AR-109 ai-worker の設定の取り口が 4 つあり、使われない後方互換の経路が残る

- 分類: 未使用・複数経路 / 重さ: 低 / 確度: 確認済み
- 根拠: `apps/ai-worker/ai_worker_common.py:15-17` の `load_dotenv()` は .env を探すが、それを書く者はいない (python-dotenv はこのためだけに入っている)。`:51-55` は FS_INTERNAL_API_TOKEN に戻る経路を持つが、ai-worker.env には入らない。`:58-75` の DEFAULT_REMOTE_CONFIG の 9 キーは snake_case と env の名前が混ざり、`api/config.rs:249-283` が返すのは 5 キー。`:210-218` の backend_headers の user_id・admin・X-Role は、引数なしでしか呼ばれない (X-Role はバックエンドが剥がす、`api/mod.rs:1610`)。
- 影響: どの値がどこから来たかを追いにくい。
- 過去の決定: `:47-50`「Falling back keeps nodes that have not been re-provisioned working」。

### AR-110 yomitoku の内部の 3 か所にモンキーパッチを当てている

- 分類: 一時しのぎ / 重さ: 低 / 確度: 確認済み
- 根拠: `apps/ai-worker/ocr_worker.py:255-268` (`_cfg.data.num_workers`)、`:278-343` (`detector.preprocess` の差し替え)、`:359-404` (`model.forward` を fp16 で包む)、`:424-429`。requirements.lock:76 は yomitoku==0.4.1。
- 何が起きているか: 私的な属性に依存するが、実測と、出力が 1 ビットも変わらないことを確かめるテストが付いている。属性が無くなれば元の処理に戻る。
- 影響: AR-101 の Python 3.14 による上限と重なり、yomitoku の版を上げにくくしている。
- 過去の決定: yomitoku-ocr-speedup-remaining-2026-09-28.md、yomitoku-ocr-slow-2026-09-21.md。判断は妥当で、記録としての指摘。

### AR-111 モバイルアプリ: android と ios が「setup.sh が作る」と「git で追跡する」の両方で、設定のキーも 2 重にある

- 分類: 複数経路・一時しのぎ・未使用 / 重さ: 低 / 確度: 確認済み
- 根拠: `apps/mobile-app/.gitignore:16-36` の追跡の対象は Groovy の build.gradle のままで、生成されるのは .kts。`setup.sh:26-41` はテンプレートの版を前提にした sed で AGP 9 を 8.11.1 に下げ、57-110 で manifest と data_extraction_rules を書き、139-160 で Info.plist と AppDelegate に手を入れる。追跡されているのは手を入れた後の出力 (AndroidManifest.xml:1-12、data_extraction_rules.xml:2「setup.sh が書く」、Info.plist:5-7)。タスクの識別子 rag-photo-auto-sync は 4 か所にある。設定のキーと既定値は `app_state.dart:79-97` (13 キー) と `sync_engine.dart:46-68` (8 キー) に 2 重にある。`api_client.dart:166-171` は Map{"children"} も受けるが、バックエンドは配列しか返さない。
- 影響: Flutter のテンプレートが変わると、sed が黙って空振りする。前面の同期と裏の同期で既定値がずれうる。権限を足す場所が 2 つある。
- 過去の決定: 「android と ios は setup.sh が作る」。

### AR-112 補助のサービスのポートや名前を、compose・Caddy・設定・コードに直書きしている

- 分類: 一時しのぎ・拡張性 / 重さ: 低 / 確度: 確認済み
- 根拠: Qdrant は compose の 6333 (async-setup.sh:2393) と設定 QDRANT_URL (290)。Collabora は 9980 が compose (2432) と Caddy (3933) にあり、設定 FS_COLLABORA_UPSTREAM_URL (286) とは別。Authentik は 9000 が compose (2473) と Caddy (4196)。LDAP は configure_sssd が 127.0.0.1:389 を固定で待ち (2810)、設定 SSSD_LDAP_URI は 437。Authentik のアプリの slug "rag-system" が `scripts/setup/configure_authentik.py:228-232` と issuer の URL (2711) にある。完了の表示 (5323) は AUTHENTIK_BOOTSTRAP_USERNAME を見ずに akadmin と出す。
- 影響: 設定できるように見える URL を変えても、待ち受けの側は動かない。設定とサービスがずれても、起動するまで分からない。
- 過去の決定: なし。

### AR-113 設定のファイルの形式が TOML と .env の 2 系統で、.env の側は存在しない雛形を参照する

- 分類: 複数経路・未使用 / 重さ: 低 / 確度: 確認済み
- 根拠: async-setup.sh:26-40 (形式の選び方)、682-734 (.env の分岐が rag-deploy.env.example を参照するが、追跡されておらず履歴にも無い)、645-680 (TOML 版の dev の設定。.env 版 686-716 と同じ 9 キーを写している)、937-943,986-1001 (形式ごとの秘密の置き場と移行)。rag-deploy.toml.example:12「従来の .env 形式も引き続き使える」。
- 影響: 新しくクローンした環境で .env の経路に入ると、雛形が無いので止まる。dev の既定を変えるときに 2 か所を直す必要がある。.env の経路は確かめられないまま残る。
- 過去の決定: 23-25 行の「従来互換」(PA-296)、PA-167。

---

## 使われていないコード

### AR-114 どのクライアントからも呼ばれないバックエンドのルートが約 30 本ある

- 分類: 未使用・複数経路 / 重さ: 中 / 確度: 確認済み
- 根拠: フロント (src と public)・モバイル・ai-worker・rag_index_worker・workers・ai_chat・scripts・async-setup.sh を探した。文字列の連結 (`${apiBasePath}/…`、`format!`、オーバーレイの sub) は手で読んで確かめた。

  | ルート | 定義 | 状況 |
  | --- | --- | --- |
  | GET `files/:uuid/zip/list` | `api/mod.rs:466` | 同じハンドラの別名が 3 つ。`archive/list` は FileExplorer.tsx:1707、`archive/contents` は fileUrls.ts:120 が使い、フロントも 2 つを使い分ける |
  | POST `media-metadata/search` | `api/mod.rs:538` | テストだけ。チャットはストアを直接呼んで同じ検索を書く |
  | GET `photos/directories` | `api/mod.rs:585` | 呼び手 0 |
  | POST `photos/assets/:id/reindex` | `api/mod.rs:625` | 呼び手 0 |
  | POST `photos/assets/:id/index-result` | `api/mod.rs:629` | 呼び手 0。photo_index_worker はストアを直接呼ぶ (AR-73) |
  | POST `photos/face-clusters/merge` | `api/mod.rs:673` と公開の空のハンドラ (`shares.rs:1835`) | 呼び手 0 |
  | POST `photos/faces/:id/confirm` | `api/mod.rs:693` と公開の空のハンドラ (1855) | 呼び手 0 |
  | PATCH `photos/similarity/groups/:id` | `api/mod.rs:705` と公開の空のハンドラ (1867) | 呼び手 0 |
  | GET `face-clusters/:id/faces`・POST `split`・POST `faces/:id/ignore` (所有者と公開) | `api/mod.rs:669,677,685`、`shares.rs:1831,1839,1847` | 呼び手は死んだ `FaceOrganizer` だけ (AR-115) |
  | GET `shares/:token/photos/assets` | `shares.rs:1773` | 所有者側の GET は W-5 で外したが、公開側が残る |
  | GET `tasks/pending` | `api/mod.rs:802` | 唯一の呼び手を PA-106 で外した |
  | GET `media/capabilities` | `api/mod.rs:865` | 呼び手 0 (AR-82) |
  | GET `convert/activity` | `api/mod.rs:869` | 呼び手 0 |
  | GET `ai/image-upscale/activity` | `api/mod.rs:960` | 未使用の `ImageUpscaleService.getActivity` だけ |
  | GET `shares/:token/ai/summary` | `shares.rs:1745` | 呼び手 0 (所有者側は使われている) |
  | POST `files/:uuid/metadata/rich` | `api/mod.rs:500` | 呼び手 0 |
  | POST `tasks` | `api/mod.rs:758` | 呼び手 0 (インデックスワーカーが使うのは tasks/* だけ) |
  | 公開の写真の書き込み 11 本 | `shares.rs:3327-3453` | 403 を返すだけ。共有では UI が出さない |

  DELETE `admin/sessions/:uid` (`api/mod.rs:832`) も UI は無いが、SC-33 の管理用の API で curl から使う前提なので、意図どおり。
- 影響: 使われていないルートも、認可の見直し・ルートの表の写し・セキュリティの精査の対象になり続ける。別名が 3 つあると、引数の扱いを変えるときにどの別名の呼び手を確かめればよいか分からない。
- 過去の決定: `tasks/pending` は「FileExplorer が使うので旧い形で残す」とされたが、今は呼び手が無い。

### AR-115 フロントに、描かれないコンポーネントと相手のいない配線が大きく残っている

- 分類: 未使用 / 重さ: 中 / 確度: 確認済み (SidebarPreview は手でも確認)
- 根拠:
  - `fe/components/FileExplorer/Sidebar/SidebarPreview.tsx` (282 行) の import の元は 0 件で、`git log -S "<SidebarPreview"` で探しても、2026-07-23 の最初のコミットの定義しか当たらない。それ以後も 5 コミットがこのファイルを保守している。唯一の利用者のための `isSidebarPreviewSupported` (`fileUtils.ts:268-274`) も死んでいる。
  - `compact?: boolean` を持つビューアは 39 ファイル。生きているのは TranscriptPanel だけで、残る 38 ファイルの `compact` の参照 184 か所は、true で渡す呼び出しが本番に 0 件。2026-09-25 に足した科学系のビューアにも `compact` の分岐が書かれている。詳細のサイドバーが描くのは `<Thumbnail>` だけ。
  - サイドバーから全画面への受け渡しの配線が、相手のいないまま残っている。
    - `sidebarAudioRef`・`sidebarVideoRef` (`FileExplorer.tsx:367-368`) は、どの要素にも付かない。
    - オーバーレイの受け口も残る: 50 ms の setTimeout で要素を移し替える effect (`FullPreviewOverlay.tsx:505-560`)、`sidebarVideoRef?.current ? null : <VideoPlayer>` (`:1651`)。
    - MIDI の再生の位置が FileExplorer の state を往復し (`FileExplorer.tsx:410`、`MidiDAWPlayer.tsx:1246-1262`)、閉じるときに捨てられる。
    - `setForceEmulatorActive` はオーバーレイが読まない (`:134`)。
  - `fe/components/Photos/PeopleWorkspace.tsx:1668-2151` の `RelationshipsView` と `:2152-2534` の `FaceOrganizer` (計 867 行、ファイルの 34%) は、どこからも描かれない。
  - `fe/components/Dashboard/Dashboard.tsx`: `const showLegacyBenchmarks = false` (888) が 1572-1769 の約 198 行を 2026-07-26 から隠している。手書きの監視の代わり (802-886) と、その分だけのために読む `system/office-status` も含めて約 250 行。
  - オーバーレイの IIFE の画像の分岐 (`FullPreviewOverlay.tsx:1939-1968`) と動画の分岐 (`:1970-2017`、「ブラウザが再生できない動画は MediaInfo を出す」を含む) には到達しない。`Registry.tsx:765-786` の 'video-native' の行 (propsMapper は 15 キー) も描かれない。`!is3DFile` (`:1935`) は常に真。
- 影響: ビューアを足すたびに、使われない縮小表示の分岐を書いて保守し続けている。巨大なファイルの分割の判断・行数の目安・スタイルの機械検査 (styleConventions・dimensionScale) が、死んだコードを含めて回っている。意図していた「再生できない動画に MediaInfo を出す」挙動は、実際には出ていない。
- 過去の決定: style-responsive-single-mechanism-2026-09-19.md:256、style-system-audit-2026-09-18.md:201、remaining.md の「固定色のまま残すもの」(:299) は、SidebarPreview が生きている前提で判断した。style-responsive-single-mechanism-2026-09-19.md:157 は「FaceOrganizer の isMobile は呼び出し元の無い export で、削除」とだけ書き、本体は残した。どれも再評価が要る。

### AR-116 フロントの未使用のファイルと export

- 分類: 未使用 / 重さ: 低 / 確度: 確認済み (src の 603 ファイルのうち 444 が到達できる)
- 根拠:
  - `fe/__which_viewer.ts`: 追跡されたデバッグ用のスクリプトで、import の元は 0。
  - `fe/lib/webutau/UfData.ts`・`UfDataParser.ts`: 最初のコミットから到達できない。型は `lib/utaformatix-core/UtaformatixProcessor.ts:1-45` に、`tickToMs` は `TempoMap.ts` に重複している。
  - `fe/lib/utaformatix-core/texts/` の 24 ファイル (約 440 KB): `public/dictionaries/` と 24/24 が同じ内容で、参照は 0。読まれているのは `/dictionaries/` の側。
  - `kotlin-kotlinx-atomicfu-runtime-js-ir.mjs` (4 行の空の stub)。
  - `fe/libs/mmd/loaders/TGALoader.js` は three の本体の TGALoader の複製で、TgaPreview が MMD のライブラリに依存する形になっている。
  - 呼び手 0 の export:
    - `paths.ts` の名前付き関数 10 個と、`client.ts` の `apiGet`・`apiPut`・`apiPatch`・`apiDelete` (AR-83)
    - `ImageUpscaleService` の `getErrorMessage`・`getActivity`、`configService.getShellConfig`
    - `useIsShareMode`、`useFileUrls()` の `metadataUrl`・`richMetadataUrl`・`childrenUrl`・`archiveListUrl`
    - `fetchSiblingIndex` (テストだけ。相対パスで 1 回取得する設計 viewer-relative-asset-resolution-2026-09-21.md に置き換わった)
    - `isSubtitleFile`
    - PlaylistPreview の行の `shareParentUuid`
  - FileExplorer の外で、ファイルの中でしか使われない export が約 180 個ある (大半は型か barrel の再 export で害は小さい)。FileExplorer の配下には、使われない小さな関数が 20 個ほどある。
- 影響: 読み手が生きた経路と誤認する。
- 過去の決定: なし。

### AR-117 バックエンドの未使用の pub 項目・トレイトのメソッド・列 (lib クレートで全部が `pub mod` なので、rustc も clippy も検出しない)

- 分類: 未使用 / 重さ: 低 / 確度: 確認済み (マクロ・serde・trait の実装・src/bin・テストを含めて手で確かめた)
- 根拠:
  - 参照が無いもの:
    - `AuditStore` (`common/audit.rs:16`)、`INTERNAL_TOKEN_HEADER` (`common/http.rs:13`)、`PhotoAssetListResponse` (`api/photos/mod.rs:96`)
    - `TaskQueue::enqueue_sync`・`enqueue_with_outcome` (`workers/task_queue.rs:119-138`)、`ConversionManager::get_all_jobs` (`ffmpeg_worker.rs:613`)、`ImageUpscaleManager::capabilities` (`image_upscale_worker.rs:497`)、`MediaJobPermit::class` (`media_jobs.rs:99`)
    - `image_upscale_model_scale`・`supported_image_upscale_model_ids` (`image_upscale.rs:78,99`)、`is_uniform` (`src/util.rs:97`)、`openai_compat::list_models` (`:817`)
    - `PhotoStore::merge_people` (`people.rs:518`)、`native_build_root`・`native_work_root` (`native_binaries.rs:96,100`)、`orientation_string_to_numeric` (`exif_orientation.rs:190`)、`password_rate_limited` (`common/util.rs:33`)、`rfc3339_text` (`media_values.rs:67`)
    - `MediaGate` トレイト・`LocalGate`・`run_gated`・`run_media_command`・`run_media_command_blocking` (`common/process.rs:173-193,329-357,398`。実装は 1 つだけ)
    - `ChatRequest.top_k` (`ai_chat/mod.rs:69`)、`runtime.rs:647-648` の `query_profile` と `tool_plan`、ai-worker の `/api/ai/device-status`
    - `refresh_remote_flags` (`rag_index_worker/config.rs:241-243`。`fetch_remote_flags` をそのまま呼ぶだけ)
  - 鎖ごと死んでいるもの: `VirtualFS::rebuild_visibility_cache` (`vfs/def.rs:841`) が `MetadataStore::rebuild_visibility` の唯一の本番の呼び手で、鎖全体がテストからしか呼ばれない。
  - 呼ばれないトレイトのメソッド: `MetadataStore::list_inodes` (定義と実装 5 つ)、`StorageBackend::as_metadata` (実装 3 つ)、`set_next_inode` (トレイト経由の呼び手 0)。`save_metadata` は全実装が no-op なのに、VFS から 9 か所で呼ぶ。
  - テストからしか呼ばれない本番の pub: `chat_endpoint`・`chat_ollama_endpoint` (`config.rs:641,656`)、`create_person_group_with_exclusive_members`・`create_person_group` (`people.rs:107-140`)、`list_similarity_groups` (`similarity.rs:34`)、`tokens_per_second`・`error_indicates_no_vision` (`openai_compat.rs:403,802`)、`fts_match_query` (`text_tokens.rs:56`)、`LeaseTable::lent` (`media_jobs.rs:424`)、`MediaJobGate::snapshot`、`TaskQueue::claim`。
  - 使われないフィールドと列:
    - `VirtualFS.metadata_path` (`vfs/def.rs:138`)
    - `Storage::path` (「DEPRECATED」、`storage/mod.rs:568-584`)
    - `Inode.flags` (スキーマに無く常に 0)
    - `Inode.rdev` (保存されないので mknod の rdev が失われる、`vfs/file.rs:119` → `metadata_store_sqlite.rs:407`)
    - `photo_assets.photo_index_task_id` (書く所が 2 か所で、SELECT は無い)
    - `has_faces` (読む所が無い)
    - `photo_face_corrections` (4 か所から INSERT され、SELECT は無い)
    - `PhotoAssetUpsert` の 29 欄 (`upsert_asset` が使うのは 7 欄)
    - `PhotoIndexApplySummary` の `cluster_keys` と `similarity_group_id` (呼び手の無いルートの応答だけ)
  - 古い説明: `photo_event_worker.rs:34-37,519-522` と `event.rs:123-125` は、`virtual_path` を非正規化した列で持っていた頃の説明のまま。
- 影響: 読み手の誤解と、転送の層の行数。新しい欄を `PhotoAssetUpsert` に足しても、保存されない。
- 過去の決定: W-21 (clippy -D warnings で 0 件) は pub には効かない。`save_metadata` は JSON のストアの時代の名残。db-redesign の段 3 (slim な photo_assets と view) のときに掃除しきれていない。

### AR-118 セットアップの未使用の設定・関数・ファイル

- 分類: 未使用・複数経路 / 重さ: 低 / 確度: 確認済み
- 根拠:
  - `INSTALL_NVIDIA_CUDA_TOOLKIT` (設定の表 199、docs/settings-reference.toml:97): launch_container が無条件に上書きし (1101,1170-1176)、読む側 (2061-2064) は何もしない stub。
  - 呼び手の無い関数 (約 190 行):
    - clone_or_update_repo (3175)、cuda_toolchain_available (3187)、stage_native_source_tree (3204-3257)、build_legacy_cuda_backend (3259-3292)
    - install_native_llama_cpp と install_native_whisper_cpp (3294-3302)
    - escape_regex (1820)、url_host (1795)、wait_for_async_status_files (1467・3549)
  - install_native_ai_stack (3304) は、ログを出すだけなのに並列のジョブ「native-ai」として起動される (3770)。
  - `deploy/support-services/searxng/settings.yml.example` は async-setup.sh:2341-2368 の写しで、どこからも読まれない。
  - `scripts/git-history-prune.sh` は参照が無く、実行済みの一回限りのスクリプト。
  - `git-update.sh` は README:81 が案内するが、`git add -A` で変更を全部 main へ push する。共有の作業ツリーの運用 (自分のパスだけ add する) と食い違う。
- 影響: 「CUDA Toolkit を入れる」という設定を書いても何も起きない。死んだ CUDA のビルドの関数は、「native をビルドできる」という誤解を招く。
- 過去の決定: git-history-prune.sh は remaining.md の旧 11 (本文からは消えている)。

### AR-119 一時しのぎの残骸と、モジュールをまたぐ関数の写し

- 分類: 一時しのぎ・未使用・複数経路 / 重さ: 低 / 確度: 確認済み (同一かどうかはスクリプトで判定。手で見たのは Ollama と queue_photo_index)
- 根拠:
  - 残骸:
    - `main.rs:231` のコメントアウトしたコードと、`main.rs:604-605` の古い独り言 ("Actually, … is hardcoded.")
    - `auto_index` を `concat!("auto", "_", "index")` (`config_store.rs:199`) と書いて、リテラルが grep に引っかからないようにしている
    - Cargo.toml:16-20 で `too_many_arguments` をクレート全体で allow にした後も、局所の `#[allow(clippy::too_many_arguments)]` が 19 個残る。`rag_index_worker/ocr.rs:7` に `#[allow(dead_code)]`
    - 「for now」のまま残る実装: `local_fs_backend.rs:43`、`:826-832` (statfs の固定値)、`routing_metadata_store.rs:651,1057`、`vfs/file.rs:559`
  - 本体が同一の写し (空白とコメントを除いて一致): `ensure_ollama_model_available`・`ollama_show_response_supports_images`・`ollama_values_include_vision` (AR-54)、`inherited_acl` (AR-14)、`sanitize_filename_piece` (AR-50)、`source_file` (AR-13)、`photo_asset_changed_event` (AR-72)。
  - 同じ名前で中身を写したもの: Ollama のクライアントの一式 6 組、`emit_photo_*` 3 組、`queue_photo_index` (AR-37)、`video_duration_seconds`・`video_frame_timestamps` (AR-75)、`unload_ollama_model` (`startup_benchmarks.rs:1048`・`gpu_group.rs:46`)。
- 影響: 小さいものが多いが、写しの片方だけを直すと、チャットとインデックスで同じモデルの扱いが割れる (Ollama の vision の判定など)。
- 過去の決定: `vfs/def.rs:597` の「VFS Cheeky Hack」(0777 を報告する) は、意図的で理由がコメントにあるので除いた。

---

## 調べたが問題ではなかったもの

再調査を防ぐために、読んで確かめたうえで指摘しないものを挙げる。

- **バックエンド**
  - `Database::writer()` の 1 本と `begin_write(IMMEDIATE)`: 各ストアは読みに reader()、書きに writer() を使っていて揃っている。
  - 監査ログのまとめ書き: すべての log_audit が audit-log のスレッドを通る 1 本の経路になっている。
  - FUSE の読みと書きのスレッドの分け方、pending-size と getattr の順序: 筋が通っている。
  - PA-86 の列ごとの update_inode と、save_inode を禁じる lint のテスト: 効いている。
  - `durable.rs` の staging と rename、`backend_access.rs` (fs と Google Drive の所有者・ACL の規則)、`local_read.rs` (fs を記述子で読む経路): どれも 1 か所にまとまっている。
  - 削除: Web・WebDAV・AI チャットが `delete_and_announce` と `delete_name` を共有している (PA-112)。上書きと削除の認可 (`authorize_unlink`) も全部の入口で共有している。
  - Range のパーサ (`common::http::parse_byte_range`)、期限の判定 (`is_expired`)、子の一覧 (`resolve_visible_children`、W-17)、AI トークンの許可の一覧、本文の上限 (PA-13)、WOPI の署名の鍵: どれも 1 本。
  - `tasks/*` の 14 ルートと media-jobs の 3 本: インデックスワーカーとダッシュボードが全部使っている。frontchannel-logout は IdP から呼ばれる外部の入口。
  - 外部コマンドの起動: converter を迂回する起動は無い (`converter.rs:1820-1855` のテストが例外を理由つきで並べ、それ以外を落とす)。Converter の 2 つのモード (直接と仲介) の差は、index-worker-converter-broker-2026-10-09.md の判断どおり。
  - task_queue_store の claim・lease・ack の本体と、media_jobs の門の本体 (BinaryHeap による優先、待つのをやめた呼び手を列から抜く処理): 妥当。CatchUp の土台も妥当 (問題は使い方、AR-49)。
  - rag_delete の id が乱数であること: 削除は何度やっても同じ結果になり、delete のキューが常に先に取られるので問題にならない。
  - RemoteGate の unsupported (手元の門に落とす): 計画に書かれた判断で、ERROR を出すので黙ってはいない。
  - Renamed の扱い: 今は `rag_repath` で処理している (「Renamed には対応していない」という旧い記録は解消済み)。
  - 受け手ごとの get_inode の費用: W-24 で測って閉じている (AR-49 は性能ではなく構造の話)。
  - `RAG_NODE_ROLE`: Rust は読まない。ノードの役割による分岐は async-setup.sh と `AI_TOKEN_ALLOWED_PATHS` だけ。
  - ログの出力 (`common/logging.rs` の init 1 か所、本番に println は無い)、`hwaccel.rs` (ffmpeg の実プローブを 1 回だけ)、`gpu_group` と rag_index_worker の `unload_group_endpoints` (後者は委譲): 重複ではない。
  - `KNOWN_QUEUES` と service_health の監視の対象: どちらも `AI_ENDPOINT_SERVICES` から導いている。ConfigStore のキャッシュ (書き手は 1 つで、save が無効にする)。既定値の 3 者 (AppConfig・設定の表・TS) の一致はテストが見ている (AR-37 の直書きの既定は対象外)。
  - src/bin の 4 本: lib を共有する薄い入口で、独自の設定の読み方は持たない。
- **AI**
  - OpenAI 互換の通信: チャット・インデックスのキャプション・死活の確認とも `openai_compat` を使う。
  - 自動承認の `settle_pending_result` (`approval.rs:78`) と、承認待ちを実行する `execute_pending_operation`: どちらも 1 か所で、親も子も通る。
  - `write_file_destination` は提案・実行・loop_guard が共有している。
  - 埋め込みの HTTP (`embedding_native::embed_texts`)、写真の検索語の埋め込み (`photo_embedding.rs`)、文字起こしの送信と保存 (`common/transcription.rs`)、トークン数の見積もり (`estimate_tokens`): どれも 1 本。
  - `code_sandbox.rs`、MCP の承認の鍵 (サーバーとツールの組ごと)、`edit_match` の 5 つの一致の仕方、loop_guard: それぞれまとまっている。
- **写真**
  - 「ラベル」と「似た写真」の撤去 (09-21): 残骸は無い。photo_similarity_worker は類似のタブの upkeep で、残骸ではない。
  - thumbnail_worker と photo_preview_worker: 作るものが違い (一覧のサムネイルと、拡大の表示用の 1280px の WebP・動画の WebM・HEIC の PNG)、二重ではない。
  - 写真に含めるかの判定は `media_kind_for_name` に寄せてある (AR-46 の判定の表の違いを除く)。
  - 写真の検索の融合 (RRF) と retriever ごとの足切りは 1 本で、チャットの photo_search もそれを通る。写真の側は RAG の検索を呼ぶだけで、テキストの検索を別に作ってはいない。
  - photo_asset_view (パスと名前は inode の木から、内容は media_metadata から引く)、逆ジオコーディングの直列化: 設計どおり。
  - 0005・0006 の番号付きのマイグレーション: 理由がファイルの中に書いてある (AR-20 の 2 方式の同居とは別)。
- **フロント**
  - 全画面のプレビューの入口は `FullPreviewOverlay` 1 本で、5 か所から使う。全画面の表示 (`fullscreen.ts`)、ErrorBoundary、削除の確認のモーダル (`ConfirmDialog` の薄い包み)、`MediaLightbox` と `ZoomableImage` (`useStagePanZoom` に乗っている): まとまっている。
  - iframe のページ 7 種: それぞれオリジン・CSP・sandbox の要件が違い、まとめられない理由がある。
  - AIChat とエディタの中のチャット (Ctrl+L): 同じ AIChat.tsx を lazy で読む。Markdown の描画は `GrowiMarkdownPreview` 1 本。設定の画面は UnifiedConfigForm 1 つを mode で切り替える。
  - テーマの重複 (`ThemeProvider` と `theme-init.js`) は `themeBootstrap.test.ts` が突き合わせている。ID の生成は `randomId.ts` だけ。外部への送り先は `config/externalServices.ts` に集まっている。
  - 拡張子の索引 `findViewer` は、線形の走査と同じ結果になることをテストが固定している。ビューアごとのサイズの上限のばらつきは、形式ごとに妥当な上限が違うだけ。
- **セットアップ・他のアプリ**
  - 設定の表から env ファイルへの書き分け (`settings_for_dest`)、秘密の扱い (`role_secret_names`)、Caddy の中継の生成 (`caddy_proxy_handle` の case)、ユニットのサンドボックス (`ai_unit_sandbox_lines`): どれも 1 か所。
  - apt の鍵・Ollama・rustup・Real-ESRGAN の版とハッシュ: 固定値は 1 か所ずつで、共通の検証の関数を使う。
  - docs/settings-reference.toml は生成物で、CI が差分を見ている。
  - `scripts/mark-review-fixed.py` と `drop-review-item.py` はセキュリティの修正の手順から使われている。`check-doc-links.py`・`check-proxy-routes.sh`・`audit-deps.sh` も CI から使われている。
  - `install_worker_requirements.py` のロックの選び方 (choose_lock) は 1 本でテストがある。native-stack-dist.sh の fetch は一時ディレクトリに展開してから入れ替える (PA-180)。pnpm の版とハッシュは package.json だけが出所。
  - モバイルの api_client: 使うルートはすべて実在し、同じオリジンにだけ Cookie を付ける。
  - ai-worker の重い処理は `asyncio.to_thread` で逃がしている。
- **remaining.md の開いた項目** (4・8・10・28・33・38・39): 上の指摘と重なるのは、28 (巨大なコンポーネント。AR-115 で死んだ部分を指摘) と 4 (書き込みの接続を握る時間。AR-72 の FTS の書き込みの回数が効く) だけ。

## 見ていない範囲

- dev やブラウザでは何も動かしていない。「実害として出ているもの」の多くは、実機で確かめる必要がある (とくに AR-81 の Office の上書き)。
- 別のエージェントによる検証の段を設けていない。手でも確かめたのは「調べ方」に挙げた 8 件だけ。
- ベンダリング物 (utaformatix-core・netron・mmd など) と生成コードは、設計の評価の対象外にした。
- 性能は測っていない。AR-49・AR-72・AR-97 などの「回数」「量」はコードから数えた値。
