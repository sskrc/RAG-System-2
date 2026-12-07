# 第三者のソフトウェア (リポジトリ直下)

リポジトリに入れず、Release から取って配るものと、ソースに写した第三者のデータの表示です。FM 音源の WASM は `apps/fm-audio/THIRD_PARTY_NOTICES.txt` にあります。

## Chrome for Testing の chrome-headless-shell 158.0.8127.88

- 何か: Chromium の、画面を持たない版。チャットのブラウザとして、サーバーで利用者ごとに 1 つ動かす (`apps/backend-rs/src/services/browser/`)。
- 入手先: https://storage.googleapis.com/chrome-for-testing-public/158.0.8127.88/ の `linux64/chrome-headless-shell-linux64.zip` (sha256 `63401333cc587645bfaeea7f0c90958b327d249251e23954a47f30112ca23d5b`)・`linux-arm64/chrome-headless-shell-linux-arm64.zip` (sha256 `9f89b7ef6574e4bbf6ddda9f17f1fab5626e93d6f7d852653232d0d3554df975`)。インストーラが sha256 を確かめて `/opt/rag-system-browser/` に展開する (`setup/container/10-packages.sh` の `install_browser`)。
- ライセンス: Chromium の BSD 3 条項ライセンスと、同梱の第三者のライセンス。zip の中の `LICENSE.headless_shell` に全文がある (展開先にそのまま残る)。
- 手を入れていない: zip をそのまま展開する。RAG-System はこのプログラムを変えていない。

## StuffIt の方式 13 の表 (KarpelesLab/compcol)

- 何か: StuffIt の方式 13 を展開するときに使う固定の表 (37 記号のメタ符号と、定義済みの長さの表 5 組)。数値のデータだけで、復号の処理は自前で書いた。
- 写した先: `apps/backend-rs/src/common/archive_stream/sit13_tables.rs`。
- 入手先: https://github.com/KarpelesLab/compcol の `src/sit13/tables.rs`。compcol は表を「相互運用のためのデータ」として公開しているが、表の出どころは書いていない。
- ライセンス: MIT (下に全文)。2026-12-07 に利用者が、この表示を付けて使うと決めた。

```
MIT License

Copyright (c) 2026 Karpeles Lab Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Wwise の Vorbis の符号帳の表 (hcs64/ww2ogg)

- 何か: Wwise の `.wem` (Vorbis) を標準の Ogg Vorbis に組み直すときに使う、パックされた符号帳 (`packed_codebooks.bin` と `packed_codebooks_aoTuV_603.bin`)。raw deflate と base64 にして TypeScript の文字列に写した。組み直しの処理は ww2ogg の考え方に沿って自前で書いた。
- 写した先: `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/audioExtra/wwiseCodebooks.ts` (表)・`wwiseVorbis.ts` (冒頭に著作権表示と条件を載せた)。
- 入手先: https://github.com/hcs64/ww2ogg (`COPYING`)。
- ライセンス: BSD 3 条項 (Copyright (c) 2002 Xiph.org Foundation・Copyright (c) 2009-2016 Adam Gashlin)。2026-12-07 に上流の `COPYING` で確かめた。全文は `wwiseVorbis.ts` の冒頭にある (ソースの再配布に要る表示)。

## プレビューの同梱物 (`apps/frontend-web/public/libs/`)

ビューアが同じ origin から読む、第三者の WASM・スクリプト・フォント。それぞれの置き場に出どころと版を書いた `README.md` があり、ライセンスの全文 (上流のもの) を `LICENSE` として隣に置いた。

- **SVGA プレイヤー** (`svga/`): svgaplayerweb 2.3.2 の `build/svga.min.js`。Apache-2.0 (Copyright 2016 YY Inc.、`svga/LICENSE`)。**手を入れた写し**: 本番の CSP が eval を許さないため 2 か所を直した (README に理由と直し方)。
- **Rive のランタイム** (`rive/`): `@rive-app/canvas` 2.57.1 の `rive.wasm`・`rive_fallback.wasm`。MIT (npm の包みに LICENSE は無い。README に出どころ)。手を入れていない。
- **alphaTab** (`alphatab/`): `@coderline/alphatab` 1.9.0 の `dist/` の 4 つのスクリプトと Bravura (フォント、OFL)・Sonivox (SoundFont、Apache-2.0)。alphaTab は MPL-2.0 (`alphatab/LICENSE`)。手を入れていない。
- **web-ifc** (`web-ifc/`): web-ifc 0.0.81 の `web-ifc.wasm` (単一スレッド版)。MPL-2.0 (`web-ifc/LICENSE.md`)。手を入れていない。
- **rhino3dm** (`rhino3dm/`): rhino3dm 8.35.0 の `rhino3dm.module.min.js`・`rhino3dm.wasm`。MIT (Copyright 2023 Robert McNeel & Associates。包みに LICENSE が無いので上流のリポジトリのものを `rhino3dm/LICENSE` に置いた)。手を入れていない。
- **laz-perf** (`laz-perf/`): laz-perf 0.0.7 の `laz-perf.wasm`。Apache-2.0 (Copyright 2022 Rapidlasso, GmbH。上流の `COPYING` を `laz-perf/LICENSE` に置いた)。手を入れていない。
- **sql.js** (`sql.js/`): sql.js 1.17.0 の `sql-wasm-browser.wasm`。MIT (`sql.js/LICENSE`)。手を入れていない。

git に入れない同梱物 (`public/libs/duckdb/` の DuckDB-Wasm と `public/libs/typst/` の Typst の WASM・フォント) は、Release の資産にするかを決めてから、同じ形でここに足す。

## HCA の復号の数表 (vgmstream の clHCA)

- 何か: CRI の HCA の復号に使う固定の数表 (ATH の曲線・量子化と逆量子化の表・窓ほか)。数値のデータだけで、復号の処理は公開の形式の説明と clHCA・VGAudio の動きを見て自前で書いた。
- 写した先: `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/audioExtra/hcaTables.ts`。
- 入手先: https://github.com/vgmstream/vgmstream の `src/coding/libs/clhca.c` (ファイルに個別のライセンスの記載は無く、リポジトリの `COPYING` に従う)。
- ライセンス: vgmstream の `COPYING` (ISC 型。下に全文)。

```
Copyright (c) 2008-2025 Adam Gashlin, Fastelbja, Ronny Elfert, bnnm,
                        Christopher Snowhill, NicknineTheEagle, bxaimc,
                        Thealexbarney, CyberBotX, EdnessP, et al

Portions Copyright (c) 2004-2008, Marko Kreen
Portions Copyright 2001-2007  jagarl / Kazunori Ueno <jagarl@creator.club.ne.jp>
Portions Copyright (c) 1998, Justin Frankel/Nullsoft Inc.
Portions Copyright (C) 2006 Nullsoft, Inc.
Portions Copyright (c) 2005-2007 Paul Hsieh
Portions Copyright (C) 2000-2004 Leshade Entis, Entis-soft.
Portions Public Domain originating with Sun Microsystems

Permission to use, copy, modify, and distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
```

