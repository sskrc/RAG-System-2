# FM 音源のソースの提供・M6・M8 (2026-11-21)

方針: `fm-music-viewer-remaining-2026-11-15.md` の M6・M8・Release の行。前の記録は `fm-audio-release-2026-11-21.md`
(束を Release に上げたが、Release は private のリポジトリのもので、公開の demo の訪問者はソースの束を取れなかった)。
利用者の決め (2026-11-21): **RAG-System のサーバー自身がソースの束を配る**。M6 と M8 は demo に束を出す前に直す。

## 変えたこと

### ソースの提供 (束を配る全ノードが、同じ版のソースの束を同じオリジンで配る)

- 配る URL は `/libs/fm-audio-sources.tar.gz`。置き場所は `apps/frontend-web/public/libs/fm-audio-sources.tar.gz` (git 管理外)。
- `fm-audio-assets.manifest.json` に `files` の 1 行 (`asset: fm-audio-sources.tar.gz`) を足した。`bundles` のソースの束と同じアーカイブで、
  セットアップが検めた sha256 のアーカイブをそのまま `public/` の下に置く (tarball を作り直さない)。
- `scripts/assets-dist.py`: `file_in_cache` (束と同じ sha256 の `files` の行は、キャッシュの束のアーカイブを使う。取り直しも二重のキャッシュもない)・
  `pack` が、束と同名の `files` の行の sha256・大きさを束のものに書き直す (分割された束は拒む)。
- `setup/host/50-payload.sh` の `push_assets`: 同じ名前のアーカイブをコンテナへ 2 回送らない。
- 本番は `publish_frontend_site` が `public/` をサイトへ写し、Caddy の `file_server` が返す。dev は Vite が `public/` から返す。
  CSP・Caddy の規則は足していない (ダウンロードで、ページではない。どのハンドルも `/libs/fm-audio-sources.tar.gz` を `file_server` に回す)。
  `Cache-Control` は付けない (`ETag`・`Last-Modified` で検証。版が替わればハードリンク元が別のファイルで時刻も替わる)。
  `INSTALL_FRONTEND=false` の node は束もソースの束も取らず、配らない。
- 表示: `source_offer` に `path` を足し (`engines.json`。`fm_audio.py` の `SOURCE_OFFER_PATH` と `check_engines` が値を固定)、
  `THIRD_PARTY_NOTICES.txt` の文面を「この束を配ったサーバー自身が、同じオリジンの /libs/fm-audio-sources.tar.gz として配る。Release の資産と同じバイト」に替えた。
  ビューア (`aboutNotices.ts`・`FmAbout.tsx`・`locales`) は GitHub の Release へのリンクをやめ、同じオリジンのダウンロードのリンクにした。
  リンクは `notices.json` の `path` が固定の 1 つの道のときだけ作る (信用しない入力)。
- `.gitignore` に置き場所を足した。

### M6 (mdxmini の `ym2151.c`)

- `engines.json` の `mdxmini` に `trimmed` (`original_sha256`・`remove: ["src/ym2151.c"]`・`reason` の ja/en) を足し、`sha256` を除いた tarball のもの
  (`f9a04e177aad…`) に替えた。元の tarball は `tarball_url` のまま・sha256 は `22116edb…` で、そちらを記録に残す。
- `fm_audio.py`: `trim_tarball` (メンバーの順序・名前・内容・時刻・コミットの pax ヘッダはそのまま、gzip は名前なし・時刻 0 で、同じ入力から同じバイト)・
  `download_pinned` (`fetch` は元を取り、`original_sha256` を確かめてから除く)・`verify_tarball` が除いたはずのファイルの混入を拒む・`pin` も除く・
  `check_engines` が `trimmed` の形を見る・通知 (txt・json) が元の sha256 と除いたものを載せる。ヘッダ `src/ym2151.h` は残した (パッチと build.sh はそれを読まない)。
- 確かめた (ビルドして):
  `scripts/fm-audio/build.sh` の docker の部分だけを `mdx` に流した (除いた tarball・固定した emsdk 4.0.10・`--network none`)。
  できた `mdx.wasm` (`ed9c6aee…`)・`mdx.mjs` (`29903c0f…`) は、前の束のものと 1 バイトも違わない。
  `mdx/build.sh` の一覧に `ym2151.c` は無く、`test_fm_audio_mdx` の既存の試験がそれを見る。
- 束とソースの束は、前の束のバイナリを build の入力にして `fm_audio.py assemble` で作り直した (他のエンジンは作り直していない。変わるのは `mdx` の
  `inputs_digest` と表示とソースの束だけ)。

### M8 (kmz80 の PDS)

- 表示を「kmz80.txt が述べる条件は『License: PDS』の 1 行だけで、PDS が何の略かも条件も、ほかの部分に書かれていない。`LicenseRef-PDS` は語をそのまま識別子にしたもので、
  条件の文があることを示さない」に替えた。許諾を主張せず、PDS を公有などと言い換えない。前の文にあった「作者の方々には連絡していません」は、確かめた事実ではないので載せない。
  `provenance` を `engines.json` で直し、`notices` を作り直した。

## 試験

- `test_fm_audio.py`: `SourceOffer` (表示・manifest の行・束の sha256 の一致、道の固定)・`TrimmedUpstream` (決定的・除いた tarball の検め・原本の sha256・表示・
  実際の mdxmini の pin・kmz80 の文言)。偽の engines.json の `source_offer` に `path` を足した。`test_fm_audio_mdx.py` の出どころの文言を替えた。
- `test_assets_dist.py`: 束のアーカイブそのものを `files` で置く行 (1 回の取得・置く・`pack` が sha256 を合わせる・直下の manifest の行)。
- vitest (`aboutNotices`・`FmAbout`・`aboutLoader`・`fmMusicLocales`): 同じオリジンのリンク 1 つ (`download` 属性・`target` なし)・hostile な `path` は文字だけ。
  `tsc -p tsconfig.app.json`・eslint は通る。`source-probe.mjs` の期待も替えた (実ブラウザの検証は流していない)。

## 残り・親がやること

- `pack`・`upload`・`pin` (manifest の tag・sha256 の書き直し)。束は作り直したので **`fm-audio-20261122`** として上げる。束 (`fm-audio.tar.gz`) の中身は
  `bundle.json`・通知・`mdx` の `inputs_digest` が前と違う。
- 本番か dev で `curl -sI /libs/fm-audio-sources.tar.gz` を実際には流していない (束を置いた新しい setup が要る)。
- `docs/fm-audio.md` の手順 3 (取ったソースの束での `build.sh` の再現) は今回も流していない。

## dev (Vite) の Content-Encoding (2026-11-21 追記)

dev に載せたら、Vite の静的配信が `.gz` に `Content-Encoding: gzip` を付け、ブラウザが展開して `.tar.gz` の名前で素の tar を保存する形になっていた (届くバイトが Release と違う)。`vite.config.ts` の `fmSourceOfferPlugin` で `application/gzip` にし、`Content-Encoding` を落とした。demo (本番の形・Caddy の file_server) は初めから `application/gzip` で、落としたものの sha256 が manifest と一致した。dev も直したあと `--compressed` で落として一致した。
