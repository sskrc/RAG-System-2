# ui-kit の解体 (U4b〜U4e) の実画面の確認 (2026-11-15)

方針は AI-Router のリポジトリの `ui-kit-dissolution-2026-11-14.md` (U4b〜U4e の節と検証の項)。コードの記録は `ai-chat-v0-2-0-adoption-2026-11-15.md` (U4b)・`ui-kit-return-u4c-u4d-2026-11-15.md`・`ui-kit-return-u4e-2026-11-15.md`。この記録は、どの段も「実画面は見ていない」と書いていた所を、`rag-system-dev` と headless Chrome で見た結果である。

結論は先に書く。**明らかな壊れは 1 つも無かった。** アプリのコードは直していない。直したのは e2e の台本の側 (chat-ui 0.2.0 に替わって台本の目印が合わなくなっていた 8 か所) と、確認の道具 (`u4-probe.mjs`) を足したことだけ。細かい見た目の差は下に並べた (直していない)。

## 見たもの

見た場所は 3 つ。

| 場所 | 中身 |
| --- | --- |
| dev の Vite | `rag-system-dev` の `rag-frontend-dev.service` (作業ツリー `/opt/rag-system` の HEAD `95ac1113`)。ホストの Chrome から、コンテナの `127.0.0.1:5173` を `eth0` へ中継して見た (`/api/*` は Chrome の Fetch で模擬するので、dev のバックエンドには 1 件も届かない) |
| ビルドしたアプリ | 同じ作業ツリーを `vite build` (本番と同じ `<meta>` の CSP `script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; object-src 'none'; base-uri 'self'` が入る)。`e2e/serve.mjs` で配った |
| e2e の台本 | `e2e/checks.mjs` の 5 組 (chat・preview・simulation・explorer・photos) を、ビルドしたアプリに対して |

dev に書き込む操作は 1 つもしていない。ブラウザは使い終わるたびに止めた。

## 項目ごとの結果

✅ は「見て、期待どおり」。「見られなかった」は理由つき。

| # | 項目 | 結果 | 見たこと |
| --- | --- | --- | --- |
| 1 | チャットのタブの面板 (明・暗) | ✅ | `/chat` が両テーマで描ける。`--chat-*` の 48 がアプリのトークンに解けている (面板の `--chat-bg-elevated` = アプリの `--bg-elevated`・`--chat-text-primary` = `--text-primary`。明・暗とも一致)。未定義の `var()` 0・ブラウザ素のままのボタン 0・翻訳キーのまま出た語 0。**解体前との見た目の比較は見られなかった** (下) |
| 2 | ファイルプレビューの Ctrl+L の面板 (明・暗) | ✅ | プレビューの右に面板が開く。暗・明とも文字・面・入力欄・送信ボタンの色が揃っている |
| 3 | RAG-System の確認ダイアログ (削除) の Escape と焦点 | ✅ | 開くと焦点がダイアログの中・Escape で閉じ・焦点はファイル一覧に戻る。明・暗・dev・ビルドとも |
| 4 | チャットのダイアログの Escape と焦点 | ✅ | 画像の拡大・楽譜 (`.abc`)・会話を削除する確認・カメラの撮影・AI への指示。どれも開くと焦点が中に入り・Escape で閉じ・閉じると**押したボタンに焦点が戻る** (本物のマウスのクリックで開いた場合。dev で確認) |
| 5 | ファイルプレビューの上でチャットのダイアログが開くときの `inert` | ✅ | プレビュー + 面板 + 会話の一覧 (引き出し) + 「AI への指示」。ダイアログが開くと `#root` とプレビューが `inert`、チャットの層 (`data-ai-chat-layer`) だけ生きている。Escape 1 回目でダイアログだけ閉じ (引き出しは残り、プレビューの殻は引き出しのぶん `inert` のまま)、2 回目で引き出しが閉じて `inert` が全部外れる。プレビューも面板も最後まで開いたまま |
| 6 | 画像の拡大 (RAG-System 側の `MediaLightbox`) | 見られなかった | 呼び手が無い (下) |
| 7 | Markdown・Mermaid・PlantUML | ✅ | 見出し・数式 (KaTeX)・表・Mermaid の図 (SVG)・PlantUML の図 (サービスは模擬の SVG)。ビルド (CSP つき)・dev とも、明・暗とも |
| 8 | テーマの切り替え | ✅ | 設定の「ライト」「ダーク」で `data-theme`・背景・`color-scheme` が替わる (暗→明・明→暗とも) |
| 9 | 最初の描画のちらつき | ✅ | `data-theme` は最初の描画より前 (`theme-init.js`・dev は同じ処理のプラグイン) に決まる。ページの最初のスクリプトより前・DOMContentLoaded・最初のフレームで同じテーマで、あとから変わった回数 0。明・暗とも |
| 10 | 読み上げ | ✅ | 読み上げのボタン → `POST /api/fs/ai/speech` が 1 回 → `aria-pressed=true` → `audio.play()` が 1 回 (サーバーは無音の WAV を返す模擬。**実際の音は聞いていない**) |
| 11 | CSP の下の Mermaid | ✅ | ビルドの `<meta>` の CSP の下で Mermaid の SVG が出る。CSP の違反 (`securitypolicyviolation`) 0・読み込みの失敗 0。Caddy のヘッダ経由では見ていない (同じ文の `<meta>` で見た) |
| 12 | dev の Vite (prebundle) | ✅ | チャットのタブ・Ctrl+L・Markdown・ダイアログとも dev で動く。`optimizeDeps` の `@sskrc/chat-ui > …` 14 行に起因するエラーは無い。ただし、依存を入れ替えた直後は Vite の prebundle のキャッシュを消す必要があった (下) |
| 13 | e2e の台本 | ✅ (台本を 8 か所直して) | 92 件 (chat 24・preview 10・simulation 20・explorer 29・photos 9) が全部通る。最初に流した chat 24 件は 6 件が落ちた (全部、台本の目印・模擬の形のずれ。下) |

コンソールのエラー・警告は、模擬していない API の 404 (`/api/fs/system/version`・`/api/fs/config` など。台本の模擬に無いだけ) 以外に、明・暗・dev・ビルドとも 0。CSP の違反 0・失敗した読み込み 0・横あふれ 0。

## 明らかな壊れ

アプリのコードには見つからなかった。

### e2e の台本のずれ (直した)

最初に chat の組を流すと 24 件中 6 件が落ちた。落ちたものを 1 件ずつ見て、どれもアプリでなく台本の側が chat-ui 0.2.0 の中身とずれているのだと確かめ、台本を直した。直したあとは 24 件とも通る。

| 台本 | ずれ | 直し |
| --- | --- | --- |
| `checks/chat.mjs`・`scenarios/chat.mjs` (`[class*=messageList]` 13 + 7 か所) | chat-ui 0.2.0 の `ScrollArea` で、外の枠 `_messageListBox_` と中の巻物 `_messageList_` に分かれた。`[class*=messageList]` は先に出る外の枠に当たる。外の枠は巻かないので、`atBottom` は常に真・`scrollTop` は常に 0。`reader-wheel-up-lets-go-of-the-bottom` と `older-page-above` が落ちた (**`stick-to-bottom`・`long-opens-and-follows-at-the-bottom` は落ちずに通っていたが、空振りだった**) | `[class*="_messageList_"]` に |
| `presented-thumbnail-arrives` (chat)・`text-saves-from-chat`・`chat-preview-back` (preview) | 提示するファイルの行の形が古い (`filename`・`ino`)。バックエンドの今の形 (`id`・`name`・`place`。`scenarios/chat.mjs` の `pf()` と同じ) でないと、チャットはタイルを描かない | 今の形に |
| `thinking-window-shows-finished-row` | 答えの本文の目印が `.markdown-content` (旧) → `.chat-md`。ユーザーの吹き出しは `.chat-md` の親 `_messageBubble_` | 直した |
| `model-menu-escape-in-preview` | メニューが開いた直後 (フォーカスが移る前の 1 フレーム) に Escape を送っていた。面板のチップは `[data-ai-chat-layer]`・`[data-chat-keys]` の外にあるので、その 1 フレームだけホストの Escape (プレビューを閉じる) が取る。人の手で押せる間ではない。フォーカスがメニューに入ってから送るように (「親に聞きたいこと」に 1 点) | メニューにフォーカスが入るのを待つ |
| `voice-unavailable` | 使えるツールを状態の `tools` で渡していた (旧)。今は `/ai/chat/capabilities` の `tools.names` | `CAPABILITIES` を export して、台本で `names` を渡す |

`text-saves-from-chat` は、4 つ並べて流したとき 1 回だけ「編集しても `変更を保存` が出ない」で落ちた (Monaco が立ち上がる前に打ったとみられる)。単独で 2 回流すと 2 回とも通る。負荷の下で揺れる台本。

### dev の準備で見つけたこと (アプリではなく環境)

- `vendor/ai-chat-packages` は 0.1.0 のままだった。`assets-dist.py` で 0.2.0・AI-Router の types 0.5.0 を取り (dev のコンテナには `gh` が無いので、ホストで `fetch` してコンテナに渡し、コンテナで `unpack` した)、コンテナの root で `pnpm install --frozen-lockfile`。
- `rag-frontend-dev.service` の起動前の処理 (`pnpm install` をロックのハッシュが変わったときだけ走らせる) は、**Vite 自身の prebundle のキャッシュ (`/var/lib/rag-system/dev/frontend-cache/vite/deps`) は消さない**。依存を入れ替えたあと、古いキャッシュが消えた 0.1.0 のファイル (`@sskrc/chat-types@…0.1.0.tgz/…/chatTools.generated.ts`) を読もうとして `error while updating dependencies` (ENOENT) になった。`deps` を消して再起動すると直った。サービスの定義 (セットアップの側) に手は入れていない。

## 細かい見た目 (報告するだけ。直していない)

利用者が後から指示するもの。解体前との見た目の比較はしていない (下) ので、どれも「前と違う」とは言えない。

- チャットの画像の拡大 (ライトボックス) は、ライトテーマでは背景が淡い青灰色 (`dev/chat-image-lightbox.light.png`)。ダークでは暗い。
- Ctrl+L の面板 (`ctrl-l.*.png`) の上端、会話のタイトルのチップの帯のあたりに、後ろのプレビューの見出しが半透明のガラス越しにうっすら四角く透ける。
- Markdown の読み取りの面 (`PaperMarkdownPreview` の `variant="light"`) は、ダークテーマでも白い紙のまま (設計どおりと読める。`markdown.dark.png`)。
- ライトテーマのプレビューの左右の矢印のボタンは黒い丸 (暗い幕の上なので見えてはいる)。

## 見られなかったこと

- **解体前との見た目の比較** (「解体前と同じ見た目」の厳密な確認)。解体前のビルドを作るには、ui-kit の tarball と chat-ui 0.1.0 の `node_modules` (今は入れ替わって無い) が要る。別の場所に入れ直すのは大きいので行っていない。上の表の ✅ は「壊れていない・両テーマで読める・トークンに解けている」までで、「前とピクセルが同じ」ではない。必要なら、解体前のコミットを別の `node_modules` でビルドして `screens.mjs` + `compare.mjs` で比べる。
- RAG-System 側の `MediaLightbox` (画像の拡大): どの画面からも開けない。`ZoomableImage` と `GrowiMarkdownPreview` の `zoomableMedia` を渡す呼び手が、チャットだけだった (チャットは chat-ui の `ChatMarkdown` に移った)。`unusedExports` の番人は prop の値を見ないので落ちない。**呼び手が無いまま残っている** (親に聞きたいこと)。
- 実際の音 (読み上げ)・実際のカメラ (Chrome の偽のカメラで開閉だけ)・本物のバックエンドと Caddy の CSP ヘッダ・モバイルの幅の Escape と焦点 (`ch-mobile` の見た目だけ)。
- 写真・ビューアの大半 (`vw*`)。`screens.mjs` で選んだ 15 場面 (チャットの 9・確認と短縮キーのヘルプ・言語ピッカー・Mermaid のプレート・設定・モバイルのエクスプローラー) を明・暗とも撮り、どれも壊れた配置・素のままのコントロールは無かったが、全 255 場面は撮っていない。

## スクリーンショット

リポジトリの外、`~/u4-screens/`。

| 場所 | 中身 |
| --- | --- |
| `dev/` | dev の Vite の画面。明・暗の `explorer`・`chat-tab`・`ctrl-l`・`chat-dialog-over-preview` (開いた所・閉じた所)・`chat-own-dialogs` (画像の拡大・楽譜・会話の削除)・`confirm-dialog`・`markdown`・`speech`・`theme-switch`・`first-paint-theme`。`report.json` に各場面のコンソール・CSS・焦点・`inert` の状態 |
| `final/` | ビルド (CSP つき) の画面。`dev/` と同じ場面に `chat-camera-dialog` を足した最終版 |
| `built/`・`built2/` | 途中の流し (確認の道具を直す前のものを含む)。`final/` が正 |
| `scr/` | `screens.mjs` の 15 場面 × 明・暗 (`ch-trace`・`ch-ops`・`ch-files`・`ch-attachments`・`ch-embedded-drawer`・`ch-mobile`・`ch-question`・`ch-composer`・`ex-close-confirm`・`ex-share-modal-dir`・`misc-shortcut-help`・`vwb-lang-picker`・`vwb-mermaid`・`settings`・`explorer-mobile`) |
| `u4-*.log` | 流したときの出力 |

## 変えたもの

- `apps/frontend-web/e2e/u4-probe.mjs` (新規): この確認の道具。1 つのビルド (か dev の Vite) を明・暗で、コンソール・CSP の違反・失敗した読み込み・未定義の `var()`・素のままのコントロール・翻訳キーのまま出た語・ダイアログの Escape と焦点・`inert` の重なり・テーマの切り替え・最初の描画を、模擬の API で見る。`APP` に dev の URL を渡せる。
- `e2e/checks/chat.mjs`・`e2e/checks/preview.mjs`・`e2e/scenarios/chat.mjs`: 上の「台本のずれ」の直し。
- `e2e/README.md`: 表に 1 行。

アプリ (`src/`) と設定・番人は 1 行も変えていない。

## 再現

```sh
# ビルドして配る (dev のコンテナで。メモリは 8G の枠)
vite build --configLoader runner --outDir /tmp/dist --emptyOutDir
node e2e/serve.mjs /tmp/dist 28899 &
APP=http://127.0.0.1:28899 node e2e/u4-probe.mjs final          # 2 テーマ × 11 場面
APP=http://127.0.0.1:28899 node e2e/checks.mjs u4 chat preview simulation explorer photos
# dev の Vite は 127.0.0.1 のみなので、コンテナの eth0 へ中継して APP に渡す
APP=http://<コンテナの IP>:5174 node e2e/u4-probe.mjs dev
```

## 親に聞きたいこと

1. チャットの面板の中にフォーカスがあるとき (入力欄・チップ・メニューを開いた直後) の Escape は、面板が `[data-ai-chat-layer]`・`[data-chat-keys]` の外にある (`aside._aiChatPanel` はチャットの層でない) ので、`isChatKey` が偽でホストが取り、**プレビューと面板を閉じる**。メニューの中にフォーカスがあれば層の内側 (`data-chat-keys`) なのでチャットが取る (引き出しの中は確かめていない)。入力欄で Escape を押したらプレビューごと閉じるのは、解体前と同じ挙動かを確かめていない (解体前の `ShortcutProvider` の下で面板のどこが Escape を取っていたかを、`ai-chat` の記録とともに確認したい)。
2. RAG-System の `MediaLightbox`・`ZoomableImage` と `GrowiMarkdownPreview` の `zoomableMedia`・`lightboxContainer`: 呼び手がチャットだけだったので、今は届かない。消すか (画像の拡大を RAG-System のどこかで使う予定があるなら残す)。
3. dev の `rag-frontend-dev.service` の起動前の処理が、ロックのハッシュが変わったときに Vite の `deps` のキャッシュも消すようにするか (セットアップの側の変更)。
