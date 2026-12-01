# チャットの道具 view_file: ファイルの見た目を画像で見せる (2026-12-01)

方針は `chat-view-file-as-image-2026-12-01.md` (plan)、調査は同じ名前の research。

## 変えたこと

### 文書と画像 (393bb95d)

- `common/view_region.rs`: 見る場所 `Region` (画像の幅・高さに対する比率 0〜1)。画素は受けない。
- `common/document_pages.rs`: `draw_page_part`。頁の大きさを 72 dpi の灰色の PGM の頭から測り (`pdfinfo` は変換器の道具に無い)、
  その場所の長辺が 1024 px になる解像度 (1200 dpi まで) で pdftoppm に切り抜かせる。
- `ai_chat/image_copy.rs`: `part_from_file`・`cut_part`。長辺 4096 px の変換器のコピーから切り出し、こちらで JPEG にする。
- `ai_chat/view_file.rs`: 道具の欄 (`target`・`page`・`region`・`view`・`seconds`・`query`) と描き分け。画像を受けない行では
  `router_vision::describe` が言葉にする。
- 登録: `FileTool::ViewFile` (`Role::Reads`・`Sources::Kept`)・`host_schema.rs`・ハーネスの名前の正規表現・`chat:<id>` を受ける
  道具の一覧・画面のラベル (`fileToolLabels.ts`)・`fileTools.generated.ts`。

### ビューアで描く道 (9dcf05d7・86de826e・ca27e29b)

- `services/browser/tab.rs`: `Tab::serve`。ページ・frame・worker (`Target.setAutoAttach` で止めてから) の要求を `Fetch` で止め、
  答える関数 (`Answerer`) の答えで `Fetch.fulfillRequest`、無ければ失敗。`quiet_for`・`ask_page`・`glance_of_area`。
  `preview` と `navigate` は答える関数を外す。
- `common/view_grant.rs`: 描く 1 回の許し。`tokio::task_local!` の値で、サーバーが router を呼ぶ間だけ効く。
  `load_public_share_record` は `view-` で始まるトークンだけをこの許しに問う。`mutable_statics` の表に足した。
- `ai_chat/view_page.rs`: ページの答え手 (画面のファイルは `FS_APP_INTERNAL_URL`、`/api/v1/public/` は自分の router、
  会話のファイルは `serve_ranged`、ほかは断る) と、描き終わりの判定・撮影。`ServerState::api` (弱い参照、`build_router` が置く)。
- `deployment.rs` と `setup/host/10-settings.sh`: `FS_APP_INTERNAL_URL` (既定 `http://127.0.0.1:${APP_SERVICE_PORT}`)。
- `Browsers::page_turn` (前の `export_turn` を、ページごとに一般にした)。`tower` を通常の依存に。
- 画面: `pages/FileView.tsx` と `App.tsx` の `/file-view`。`FullPreviewOverlay` の本体に `data-preview-body`・
  `data-preview-viewer`・`data-preview-takes`、`still` の旗。`PreviewOpenAt.view`。
- ビューア: 3D (`ThreeDPreview`)・VOX は `view` で向きを置き (`Common/viewDirection.ts`)、`still` か `view` があると自分で回らない。
  ガーバーは `view` の `top`・`bottom` で最初の面。行は受ける欄を `takes` で宣言し、`registry.test.ts` が `props` と突き合わせる。
- `docs/AI_Chat.md` に `view_file` の節。

### 守りと結果の言葉 (12-01 の続き)

- 画面のファイルとしてサイト (Caddy・Vite) に頼む道を絞った (`is_screen_file`): `deploy/proxy-routes.json` の道と `/share`・`/api`・
  `/dav`・`/pages` (大文字小文字を問わず) と、`%`・`\`・`//`・`.`・`..` を含む道は頼まない。サイトが向こうに渡す道は、だれの資格も
  無い要求としてサーバーに届き、ログインの無いサーバー (demo) ではそれが運用者になるため。
- 結果の言葉に、ビューアが受けた欄 (`data-preview-takes`) と受けなかった欄を書く。`region` は「region を付けずに見た全体の画像
  (文書は頁全体) に対する比率」と言う (2 回目の拡大も全体に対して)。

### 層の向き (12-01 の続き)

- チャット (`ai_chat`) は API (`api`) より下の層なので、API を名指さない (`layering` の試験)。描くページへの答え (router と、ファイルの
  bytes の `serve_ranged`) は、API が router を作るときに `ServerState::page_server` に渡す `view_page::PageServer`
  (`api::ViewPageServer`) を通す。許し (`view_grant`) は共通の層 (`common`) に移した。
- `scripts/build-info.sh` の sources に `deploy/proxy-routes.json` (`view_page` が include する)。`docs/settings-reference.toml` に
  `FS_APP_INTERNAL_URL`。

## 確かめたこと

- ホストの実物の Chromium (dev と同じ 158.0.8127.88): `a_served_page_is_answered_by_the_server_alone` (文書・スクリプト・
  worker の要求に答え、外のサイトへの要求は 0、WebGL が描く)。
- ホストの Chromium + dev の画面 (Vite、Caddy 経由): `a_model_is_drawn_by_the_screens_own_viewer` で STL を、許しの形と会話の
  ファイルの形の両方で `3d` のビューアが描き、11 秒で落ち着いた。場所を選んだ絵は高い倍率で描き直された。
  初めは 3D が自分で回り続けて落ち着かず、`still` と「準備ができて 4 秒動き続けたら撮る」を足した。
- 同じ形で、DICOM・STEP・KiCad と、隣の .mtl とテクスチャを読む OBJ を、それぞれのビューアが描いた (許しのフォルダの読みで
  テクスチャが乗った)。
- 試験: fs の `ai_chat`・`api`・`common`・`services::browser`・`mutable_statics`、rag-core、ハーネスの `guards`、clippy、画面の vitest
  (FileExplorer・`__tests__`・pages)・tsc・eslint。
- dev に `ca27e29b` を入れた (clean-src から release、rag-backend・rag-index-worker を入れ直した)。

## 残り

plan の P0 (閉じ込めた dev のブラウザでの描画・メモリ、DICOM・ガーバー・KiCad)、V1 の変換器での実物 (dev)、V6 の DICOM の枚、
V7 (dev のチャットで Qwen と通す)、V9 (会話のファイルのアーカイブ)。dev のチャットはログインが要るので、利用者に試してもらう。
