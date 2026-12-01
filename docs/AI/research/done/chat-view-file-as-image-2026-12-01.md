# チャットでファイルを画像としてモデルに見せる: 今あるもの・足りないもの (2026-12-01)

利用者の要望 (12-01):

1. PDF やドキュメント系のファイルを、画像としてモデルに入力したい。任意のページ・任意の場所を指定できるようにしたい。
2. 3D モデル・ガーバー・レントゲン写真 (DICOM) など、RAG-System の豊富なビューアを再利用して、いろいろなファイルを画像として
   モデルに入力する道具がほしい。
3. ビューアが増えても、参照先が同じなので、道具の側も自動で増えたのと同じになるとうれしい。

ここには事実だけを書く。直し方は `chat-view-file-as-image-2026-12-01.md` (plan、done)。残りは `chat-view-file-as-image-remaining-2026-12-01.md` (plan)。

## 1. 文書の頁は、もう画像にしている

- `open_original_file` (`ai_chat/fs_helpers.rs` の `analyze_document_at`) は、PDF・Office・OpenDocument の頁を JPEG にして
  道具の結果に添付する (11-29、`chat-attachments-documents-office-2026-11-29.md`)。頁は `pages` (`"3"` か `"3-6"`) で選ぶ。
  既定は最初の 3 頁、1 回に 6 頁まで。長辺は 1024 px (`PAGE_EDGE`)。
- 描くのは `common::document_pages::draw_pages_async` (Office は soffice で PDF にしてから pdftoppm)。
- **場所 (頁の一部) は選べない。** 頁を丸ごと長辺 1024 px に縮めるだけなので、細かい字・図の一部・表の隅は読めないことがある。
  拡大して描き直す道は無い。
- 行の表 (`router_vision::takes_images`) が画像を受けないモデルでは、頁の言葉だけを返す。

## 2. ビューアは画面の中にだけある

- ビューアは `apps/frontend-web/src/components/FileExplorer/Viewers/Registry.tsx` の `VIEWER_REGISTRY` (69 行) と、
  プレビューの本体を選ぶ `Preview/planPreviewBody.ts` にある。どのビューアで開くかは `chooseViewer` が決める
  (拡張子の索引 → 各行の `test` → 要るときは先頭の数バイトの `sniff`)。
- **ガーバーは表の行ではない。** zip のガーバー一式は `planPreviewBody` の `gerber-archive` で、`GerberArchiveView` →
  `GerberViewer` が描く。層の一覧は rich metadata の `gerber_files`、各層の中身はアーカイブの取り出しの API
  (`buildArchiveExtractUrl`) から読む。つまりファイルの bytes だけでは描けない。
- 表の行のうち、bytes 以外にサーバーの道を読むもの (`needsServer`) は 4 つ: `dds` (サーバーのサムネイル)・`comic`
  (アーカイブ)・`sqlite` (表)・`office` (Collabora)。
- 会話のファイル (`chat:<id>`) は `DetachedFile` (bytes の URL だけ) で開く。このとき `needsServer` の行と、アーカイブ
  (ガーバー一式を含む) は使えず、次の候補か文字・16 進に落ちる (`chooseViewer` の `bytesOnly`、`planPreviewBody` の
  `bytesOnly`)。
- 「どこを開くか」はもうある: `PreviewOpenAt` (`line`・`page`・`seconds`)。行の `props` が `c.openAt` を読む。
  今読んでいるのは `pdf` (`page`) と `audio-analysis` (`seconds`) だけ。
- 3D (`ThreeDPreview`) のカメラは OrbitControls で、外から向きを決める入口は無い (初期位置は `camera.position.set(3, 2, 3)`)。
- PDF のビューア (`PdfPreview`) は、ブラウザに組み込みの PDF ビューアを iframe で開く (`#page=`)。Office は Collabora。

## 3. サーバーには、ページを描いて撮る道具がある

- チャットのブラウザ (`services/browser/`) は、利用者ごとに閉じ込めた `chrome-headless-shell` (版は
  `setup/container/10-packages.sh` の `RAG_BROWSER_VERSION` = 158.0.8127.88、dev も同じ版が入っている)。
- デザインの書き出し (`ai_chat/design/export.rs`) は、そのブラウザの会話のものでないページ (`EXPORT_PAGE` =
  `"design-export"`) に HTML を描かせ、`Tab::sheets` で範囲を取り、`Tab::shot_of_area` で範囲を PNG にしている。
  利用者ごとに 1 つずつ (`Browsers::export_turn`)。`ai_chat_browser` が切れているサーバーでは使えない。
- そのページの網は閉じている (`Tab::preview`): `Fetch.enable` で全部の要求を止め、`Fetch.requestPaused` で全部を失敗させる
  (`tab.rs`)。**止めた要求にサーバーが自分で答える (`Fetch.fulfillRequest`) 道は、今は無い。**
- ブラウザの出口は、公開ウェブだけを通す中継 (127.0.0.1:18412、`EgressPolicy::public_web()`)。ループバックも、
  このサーバー自身も通さない (`--proxy-bypass-list=<-loopback>`、試験 `the_web_proxy_refuses_the_loopback_for_the_machines_browsers`)。
  このブラウザは利用者が公開ウェブを見るためのもので、demo は無認証なので、出口をこのサーバーへ開くと、どのウェブのページからも
  ストレージが読めることになる。
- 起動の旗は `--disable-gpu`・`--no-sandbox` (`browser/launch.rs`)。

## 4. 確かめたこと (12-01、ホストで)

dev に入っているのと同じ版 (158.0.8127.88) の `chrome-headless-shell` を、同じ `--no-sandbox --disable-gpu` で動かした。
閉じ込め (seccomp・cgroup・512m の `/dev/shm`) は付けていない。

- **WebGL は動く**: WebGL 1・2 とも取れ、描き手は `ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)))`。
  `--enable-unsafe-swiftshader` を足しても変わらない。3D・STEP・X3D・医用画像の 3D は、CPU の描画で描けるはず。
  閉じ込めた中で動くか、メモリをどれだけ使うかは、まだ見ていない (利用者のブラウザは 1 つの cgroup で、超えるとログインした
  タブごと落ちる)。
- **組み込みの PDF ビューアは描かない**: PDF を iframe で開いたページを撮ると、画面は 1 色だった。正しく描ける対照は
  置いていないので「描かなかった」までが事実。headless shell には PDF ビューアの拡張が無いことと合っている。
  よって `PdfPreview` をこのブラウザで撮っても PDF は写らない。Office (Collabora) も、このブラウザから Collabora に届かない。

## 5. 画面の資産がどこにあるか

- 本番: Caddy が `${RAG_STATE_DIR}/frontend/current` (ビルドした `dist`) を出す (`setup/container/80-caddy.sh`)。
- dev: `dist` は無く、Caddy が Vite の開発サーバー (127.0.0.1:5173) に渡す。fs は 127.0.0.1:3000、Caddy は 28080。
- どちらも「このサーバーの入口 (Caddy) に GET すれば、その環境の画面の資産が返る」は同じ。

## 6. 道具を 1 つ足すと触る場所

`FileTool` とその `FileToolFacts` (`ai_chat/fs_host.rs`、`Role::Reads`)・`host_schema.rs` の定義・ハーネスの名前の正規表現
(`chat/harness/src/guards.rs`)・`chat:<id>` を受ける道具の 2 つの一覧 (`list_chat_files` の説明と `ListChatFiles` の案内)・
道具の一覧の 1 行 (説明の最初の文、90 字) の試験・`docs/AI_Chat.md`。

## 7. 画像の量

- 頁 1 枚は千トークンほど。dev の Qwen (`qwen3.8-27b`) は文脈 16k で、6 頁を 2 回で超えた
  (`chat-attachments-documents-office-2026-11-29.md` A5)。
- 画像を受けない行では、`router_vision::describe` が画像を言葉にする道がある (`analyze_image_at`)。
