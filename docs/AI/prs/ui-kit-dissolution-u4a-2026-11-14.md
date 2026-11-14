# ui-kit の解体 U4a: 拡張子の表を RAG-System に戻した (2026-11-14)

方針: AI-Router の `ui-kit-dissolution-2026-11-14.md` の U4a と U5 (AI-Router のリポジトリの `docs/AI/plan/open/`)。調査: 同じリポジトリの `ui-kit-usage-2026-11-14.md` (1.5 章・2.4 章・難所 7)。
利用者の決め (2026-11-14): ui-kit は解体する。AI-Chat・AI-Router は RAG-System とは別のもので、UI を共有しない。RAG-System は ui-kit の中身を自分のソースに戻す。
この段の範囲は、拡張子の表と、その述語・形式の表だけ。ui-kit の残り (`components/`・`hooks/`・`shortcuts/`・`theme/`・`markdown/` ほか) は U4c で戻る。
AI-Router の方針の U4a・U5 の ✅ は付けていません (親が付ける)。

## 戻したもの

ui-kit (`sskrc/ui-kit`、package 0.3.0、`6cc5875`) の `src/utils/` の 3 ファイルと、その試験 2 つを、`apps/frontend-web/src/utils/` に置いた。

| ファイル | 行数 | 中身 |
| --- | --- | --- |
| `utils/fileExtensions.ts` | 369 | 98 種類の拡張子の表 (`FILE_KIND_EXTENSIONS`)・`extensionOf`・`SERVER_THUMBNAIL_EXTENSIONS` |
| `utils/fileUtils.ts` | 303 | `isXxxFile` の述語・`formatSize`・`ROM_SYSTEMS` |
| `utils/utaformatixFormats.ts` | 65 | utaformatix が読む 16 の形式とアイコン |
| `utils/__tests__/fileExtensions.test.ts` | 160 | 表の検査 (種類の中の重複・小文字・複合の拡張子・競合の持ち主) |
| `utils/__tests__/utaformatixFormats.test.ts` | 18 | 形式の表 |

置き場: 方針の O3 の案 A「元の場所」。これは**ui-kit に移る前の置き場** (`383d36fe` が `apps/frontend-web/src/utils/` から `apps/ui-kit/src/utils/` へ動かした 87 件の対応表のとおり) で、**`apps/frontend-web/src/utils/`** のこと。`apps/ui-kit/` という独立の場所に戻すのではない (案 C の workspace パッケージは採らない決め)。U4c が残りを戻すときも、同じ表 (`components/common/`・`hooks/`・`shortcuts/`・`theme/` ほか、`frontend-web/src/` の同じ相対パス) に従えば、この 3 ファイルと食い違わない。作業ツリーに残る空の `apps/ui-kit/` (追跡外) には触っていない (U4e が消す)。

履歴: ファイルの中身は `383d36fe^` (ui-kit に移る前) の版と比べ、**違いがコメントだけ**であることを確かめた (`fileExtensions.ts` の 3 か所。ui-kit に移したとき「RAG-System の backend」と書き直した所)。コメントは、持ち主が RAG-System に戻ったので、移す前の書き方に戻した (`apps/backend-rs/core/src/media_types.rs`・`serverThumbnailExtensions.test.ts` が Rust を読むこと・`src/common/pe_icon.rs`)。試験は `383d36fe^` の版と同じ。git の履歴は、同じパスに再び入るファイルなので `git log --follow` では ui-kit に移る前の履歴につながらない (つながるのは `383d36fe` より前の `git log -- apps/frontend-web/src/utils/fileExtensions.ts`)。

## import の書き換え

`@sskrc/ui-kit/utils/{fileUtils,fileExtensions,utaformatixFormats}` を名指す import を、`apps/frontend-web/src/` の中の相対パスに書き換えた。**45 ファイル・50 文** (調査の数は `fileUtils` 33 + `fileExtensions` 6 + `utaformatixFormats` 3 = 42 + 試験・設定。試験 8 ファイルを含む)。道具は使い捨て (scratchpad) で、リポジトリには置いていない。
`rg "@sskrc/ui-kit/utils/(fileUtils|fileExtensions|utaformatixFormats)" apps/frontend-web --glob '!node_modules' --glob '!dist'` は 0 件。ほかの `@sskrc/ui-kit/utils/*` (`clipboard`・`ime`・`previewZoomMath`・`randomId`・`svgSanitize`) は U4c まで今のまま。

文書: `docs/frontend-preview.md` の「拡張子の表は `@sskrc/ui-kit` の `utils/fileExtensions.ts`」を新しい場所に。`apps/frontend-web/README.md` の `utils/` の行に 3 ファイルを足した。

## 2 つの実体の食い違いの調査

`@sskrc/ui-kit` の tarball (`vendor/ui-kit/sskrc-ui-kit-0.3.0.tgz`) には、同じ 3 ファイルが残る。tarball の中の 3 ファイルは、戻したものと内容が**バイト単位で同じ** (コメントの 3 か所を除く) ことを確かめた。

1. **ui-kit の内部が表を使うか**: ui-kit の `src/` (tarball の中・`~/Desktop/ui-kit` の両方) で、3 ファイルを import するのは**3 ファイル同士だけ** (`fileUtils` → `fileExtensions`・`utaformatixFormats`、`utaformatixFormats` → `fileExtensions`) と試験。`components/`・`markdown/`・`hooks/` ほかは 1 つも読まない。ui-kit の部品が RAG-System の表と食い違う表を使う場面は無い。
2. **chat-ui (tarball、`@sskrc/chat-ui`) が読む**: `chatMessages.ts` が `isImageFile`・`isVideoFile`、`ChatMessage.tsx` が `formatSize` を、`@sskrc/ui-kit/utils/fileUtils` から読む (3 つだけ)。これは**ui-kit の tarball の写し**を読むので、RAG-System が表を直しても chat-ui の `isImageFile` には届かない。今は 2 つの実体が同じなので食い違わない。**RAG-System が `image`・`video` の行を直すと、チャットの添付の判定との間に差が出る。** 影響は、チャットに貼る添付の画像・動画の見分けだけ (RAG-System のファイルビューアは新しい表を使う)。FM 音源の kind (`fmMusic`・`fmMusicShared`) の追加は、`image`・`video` を変えないので差を作らない。U1 (ai-chat が自前の小さな述語を持つ) で chat-ui がこの依存を消すので、期間は短い。
3. 純関数で状態を持たないので、2 つの実体が同じバンドルに入っても動作に害は無い。バンドルは、chat-ui 側が読む ui-kit の写し (約 370 行の表) を含み続ける。U4c/U1h まで。

結論: 食い違いは**今は無く**、起きるとすれば RAG-System が `image`・`video` の行を直したとき、チャットの添付の判定だけ。

## 番人

- `src/__tests__/unusedExports.test.ts`: 戻した 3 ファイルは app の `src/` の中なので、「別のファイルが使わない export」の対象になった。**app の 3 ファイルは 0 件** (全部、app か app の試験が使う)。逆に、tarball の ui-kit の同じ 3 ファイルは app が読まなくなったので 88 件が「使われない」と出た (`isX3dFile` ほか)。tarball は直せないので、**`KIT_COPIES_OF_APP_TABLES`** (3 ファイルのパスの名簿) を足して、kit の写しの 3 ファイルをこの検査の対象から外した。理由は注に書いた。ui-kit のソースが戻る U4c で、写しごと消える。`PACKAGE_DOORS` には足していない (88 行になるため。ここは「別の持ち主の入口」で、この 3 ファイルは入口ではなく「app が自分の持ち物にした写し」)。
- `sourceRoots`・`translationKeys`・`style/*`: 変更なしで通る (戻した 3 ファイルは文言・CSS を持たない)。`appDir` の走査の対象が 3 ファイル増えただけ。

## 試験と検証

検証の場所は `~/rag-s2-verify` (作業ツリーの写し。ホストの `tsc`・`eslint`・`vitest`・`vite build` は node_modules が root 所有のため写しで流す)。

| 検査 | 結果 |
| --- | --- |
| `tsc -b` | 0 エラー |
| `eslint .` | 0 エラー (警告 103 は今までのまま。戻したファイルに警告は無い) |
| `vitest run` (`--configLoader runner`) | 231 ファイル中 229 通過・2 落ち → 直したあと全部通過。落ちたのは、`unusedExports` (上の 88 件。名簿で直した) と `kicadPcbLayers` の時間の試験 (512 ms > 500 ms。ビルドを並べた負荷の時間の試験で、単独では通る。記憶 `frontend-dev-workflow`)。最後の全件の実行は **231 ファイル・1,865 件通過・1 skip** (戻した試験 21 件を含む。解体前は 229 ファイル・1,844 件) |
| `vite build` (`NODE_OPTIONS=--max-old-space-size=7000`) | 成功 |
| `python3 -m unittest discover -s scripts/tests` | 112 件通過 (1 件 skip) |
| `scripts/check-shell.sh` | **未実施**: ホストに shellcheck が無い (シェルは触っていない) |
| `scripts/check-doc-links.py` | 675 ファイル・壊れたリンク 0 |
| `scripts/check-code-doc-refs.py` | OK |
| `assets-dist.py verify` (4 つの manifest 全部)・`vendor-packages.py check` | OK |

変異 (写しで入れて、落ちることを見て、戻した):

| 変異 | 落ちた試験 |
| --- | --- |
| `FILE_KIND_EXTENSIONS.xbm` に `'xbm'` を重ねる | `fileExtensions.test` の「種類の中に同じ拡張子が 2 回無い」 |
| `SERVER_THUMBNAIL_EXTENSIONS` から `3ds` を消す | `serverThumbnailExtensions.test` の「`may_have_thumbnail` と同じ集合」 (戻した写しをこの試験が読むことの確認) |
| `ROM_SYSTEMS` の `nes` を存在しないコアに | `emulatorParams.test` の「エミュレータが開くコアだけを使う」 |
| `fileUtils.ts` に使われない export を足す | `unusedExports` (app の 3 ファイルが検査の対象になったことの確認) |

import の書き換えを 1 つだけ元に戻す変異は、**落ちない** (tarball にも同じ名前があり、型もふるまいも同じ。2 つの実体が並ぶ期間の仕様)。戻し忘れは `rg` の 0 件の検査が見る。

## 次の段へ

- **F1 (FM 音源)**: 方針 `fm-music-viewer-2026-11-14.md` の F1 を「この表に FM 音源の kind と拡張子を足す」に書き換えた (U5)。ui-kit の Release・許可は要らない。前提 (U4a) は済んだので、F1 を始められる (§10.2 の 8「claim しない拡張子」の確認は F1 の前)。
- **U4b 以降**: この段の置き場の決め (`frontend-web/src/` の同じ相対パス) と、`unusedExports` の `KIT_COPIES_OF_APP_TABLES` が U4c で消えることを、U4c の子に渡す。U4c が ui-kit の `utils/` の残り (`clipboard`・`ime`・`previewZoomMath`・`randomId`・`svgSanitize`) を戻すときは、この 3 ファイルと同じ `src/utils/` に入る (名前の衝突は無い。`utils/` に同名のファイルは無いことを確かめた)。
- U4e (資産から ui-kit を消す) までは、`ui-kit-assets.manifest.json`・`vendor/ui-kit/` はそのまま。
