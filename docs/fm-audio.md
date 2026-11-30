# fm-audio: FM 音源ビューアの WASM のビルドとライセンス

FM 音源系ファイル (PMD・FMP・VGM・MDX など) を再生するビューアは、形式の系統ごとの WASM を、ブラウザの Worker で動かします。
この文書は、その WASM を**どう作り、どう配り、ライセンスをどう扱うか**を書きます。ビューア自体の設計は
[fm-music-viewer-2026-11-14.md](AI/plan/done/fm-music-viewer-2026-11-14.md) (方針) にあります。

WASM は**上流のソースを固定し、検めてから**ビルドします。バイナリだけを git に置くことはしません。

| 場所 | 中身 |
| --- | --- |
| `apps/fm-audio/engines.json` | 正本。ツールチェーン・上流 (リポジトリ・コミット・tarball の sha256・ライセンスと著作権・パッチ)・エンジン (どの上流を含み、何を作るか) |
| `apps/fm-audio/<エンジンの id>/` | RAG-System の側のラッパー (C/C++)・Worker・Worklet・そのエンジンの `build.sh`。上流のソースは置きません |
| `apps/fm-audio/rhythm/` | 自作のサンプル: リズム音源の代替サンプル (YM2608 のリズム ROM 互換イメージ、CC0)。作る script `synth.py` とできたイメージ。`engines.json` の `samples` の行が正本 (下の「リズム音源の代替サンプル」) |
| `apps/fm-audio/licenses/` | 上流のライセンスの原文 (tarball の中のものと同じバイト)。自作のサンプルの CC0 の原文もここ |
| `apps/fm-audio/THIRD_PARTY_NOTICES.txt`・`notices.json` | `engines.json` から作る表示 (生成物。下の「ライセンスの扱い」) |
| `scripts/fm-audio/` | `fm_audio.py` (取得・固定・表示・束づくり・検査)・`build.sh`・`build-in-container.sh`・CSP の実測 |
| `apps/frontend-web/public/libs/fm-audio/` | 成果物の束 (git 管理外。ビルドが作り、Vite と Caddy が `/libs/fm-audio/` で配る) |
| `apps/fm-audio/sources/` | 束に対応するソースの束 (git 管理外。GPL・LGPL のソースの提供を兼ねる)。**同じアーカイブそのものが、束を配るサーバーから `/libs/fm-audio-sources.tar.gz` として配られる** (下の「ソースの提供」)。**リポジトリと同じ配置の木** (`apps/fm-audio/`・`scripts/fm-audio/`)。展開した場所で `scripts/fm-audio/build.sh` が通る |

## ビルド

```bash
scripts/fm-audio/build.sh            # engines.json の全エンジン (Release に使うのはこれ)
scripts/fm-audio/build.sh ymfm-probe # 部分ビルド: 指定したエンジンだけ。最後の check もその id だけを求める
```

部分ビルドの束・表示・ソースの束は、そのエンジンだけを含みます。`fm_audio.py check` (id なし) はこの束を「エンジンが足りない」と拒みます。Release の束は全部を作ります。

重いコマンドなので、メモリを守る包みの中で流します (CLAUDE.md の記憶・`heavy-commands-oom-guard`)。

```bash
flock /tmp/claude-heavy.lock systemd-run --user --scope -q -p MemoryMax=7G -p MemorySwapMax=0 -- scripts/fm-audio/build.sh
```

1. **取得** (`fm_audio.py fetch`)。`engines.json` が指す上流の tarball を `apps/fm-audio/.cache/upstream/` に取ります。取る前に URL が `https://github.com/` であることを確かめ、取ったあと次の 3 つが合わなければ捨てます。
   (a) tarball の sha256 が `engines.json` のものと同じ。(b) tarball の中の pax ヘッダ (`git archive` が書く) の名乗るコミットが、固定したコミットと同じ。(c) tarball の中のライセンス文が、`apps/fm-audio/licenses/` のものと同じバイト。検めたものだけが、最終の名前に置かれます。
2. **ビルド**。固定した Emscripten のイメージ (`emscripten/emsdk@sha256:…`。`engines.json` の `toolchain.image`) の使い捨てのコンテナで、`build-in-container.sh` を流します。ネットワークは無し (`--network none`)・root は読み取り専用・ケイパビリティなし・プロセス数に上限 (`--pids-limit 512`)・ソースは読み取り専用です。ホストのファイルとして書けるのは出力 (`/out`) の 1 つだけで、ほかに書けるのはコンテナの中の `/tmp` (tmpfs、2 GiB。Emscripten のキャッシュと作業ディレクトリ) です。
   コンテナ名は `fm-audio-build-<プロセス id>` で、2 本を同時に流しても名前がぶつかりません (出力と作業ディレクトリはそれぞれ別の一時ディレクトリ)。`/out` に何を書いても `assemble` の前に調べ、リンクと特殊ファイルがあれば拒みます (ホストのファイルへのリンクが、配る束に写らないように)。
   コンテナの中でも tarball の sha256 をもう一度検め、検めてから展開します。パッチは `engines.json` の順に、sha256 を検めて当てます。エンジンごとの `build.sh` が `UPSTREAMS_DIR`・`OUT`・共通のフラグ `FM_AUDIO_COMMON_FLAGS` を受け取ります。
3. **束づくりと検査** (`fm_audio.py assemble`・`check`)。成果物・ライセンス文・表示・目録 (`bundle.json`) を `public/libs/fm-audio/` に、ソースの束 (上流の tarball・ラッパー・パッチ・ビルドの道具・目録 `SOURCES.json`) を `apps/fm-audio/sources/` に作り、検査を通します。

**ソースの束は単独で作り直せます。** 束の中身はリポジトリと同じ配置です (`apps/fm-audio/engines.json`・`apps/fm-audio/<id>/`・`apps/fm-audio/licenses/`・`apps/fm-audio/.cache/upstream/` の検めた tarball・`scripts/fm-audio/`)。展開した場所で `bash scripts/fm-audio/build.sh` を流すと、取得はその中のキャッシュから (ネットワーク不要)、同じバイトの WASM と同じ `bundle.json` ができます。ツールの `REPO` は自分の位置から決めるので、リポジトリの外でも動きます。確かめた結果は `docs/AI/prs/fm-music-viewer-f0-2026-11-14.md` にあります。

ビルドは**同じ入力で同じバイト**になります (入力には `build-in-container.sh` も入れてあります。作業ディレクトリとキャッシュがバイトを左右するため) (作業ディレクトリを固定し、Emscripten のキャッシュを毎回同じ状態から始めるため。`ymfm-probe` で 2 回作って WASM の sha256 が一致することを確かめました)。
共通のフラグ (`-sDYNAMIC_EXECUTION=0`・`-sFILESYSTEM=0`・メモリの上限 256 MiB など) は `engines.json` の `toolchain.flags` の 1 か所です。エンジンごとの `build.sh` に書き足すのは、そのエンジンだけのもの (輸出する関数) にします。

`emcc` はホストに入れません。Docker の代わりに `FM_AUDIO_DOCKER=podman` などで別の CLI を使えます。

## 上流を足す・動かす

1. `engines.json` の `upstreams` に行を足す (`name`・`repo`・`license` (SPDX)・`license_file` (tarball の中の位置)・`license_path` (`licenses/<SPDX>-<名前>.txt`)・`copyright` (ライセンス文にある行))。
2. `scripts/fm-audio/fm_audio.py pin <名前> --commit <40 桁のコミット>`。tarball を取り、`commit`・`tarball_url`・`sha256`・`license_sha256` を書き、ライセンス文を `licenses/` に置きます。
3. `engines` に行を足し、`apps/fm-audio/<id>/` に `build.sh` とラッパーを置く。
   ほかのエンジンと共有するソース (PMD と FMP の ymfm のホストなど) は `apps/fm-audio/common/` に置き、行の `shared_dirs` に `["common"]` と書く (そのファイルもエンジンの入力の digest とソースの束に入る)。エンジンごとの出どころの表示は、行の `provenance` (`ja`・`en` の同じ数の文)。同じ上流を持つエンジンのうち一部だけの話は、上流の `provenance` に `provenance_engines` (エンジンの id の配列) を足す。
4. `scripts/fm-audio/fm_audio.py notices` で表示を作り直し、`scripts/fm-audio/build.sh` で作って検査する。

**1 ファイルだけを持つ上流 (`vendored`、F14b)**: repo の 1 ファイルだけが要り、tarball の全体は入れたくない (同じ repo に入れてはいけないものがある) ときは、行に `tarball_url`・`sha256`・`license_file`・`patches` を書かず、`vendored` (`path` = `apps/fm-audio` の下の位置 (エンジンのディレクトリの中)・`member` = 元の repo の中の名前・`sha256`・`size`・`tarball_sha256` = 取り出した commit の tarball の sha256 (記録))と、`license_source` (ライセンス文を読んだページの `url` と、読んだ日 `retrieved`) を書く。ライセンス文は `licenses/` に原文を写し (頭に URL・取得日)、`license_path`・`license_sha256`・`copyright` はほかの上流と同じ。`pin` と `fetch` は取らず、ビルドの計画にも出ない (ファイルは `/src` の中から `build.sh` が読む)。例は `mgsdrv`。

取得 (`download`) は `https://` の `github.com`・`codeload.github.com`・`objects.githubusercontent.com` だけに行き、リダイレクト先も同じ範囲に限ります (GitHub のアーカイブは `github.com` から `codeload.github.com` に回されます)。大きさは 64 MiB、時間は 300 秒を上限にします。`pin` が読むライセンス文は 1 MiB までです。

ブランチ名やタグ名では固定になりません (`commit` は 40 桁の 16 進だけ通る)。GitHub が tarball の作り方を変えて sha256 が合わなくなったときは、取り直して中身 (コミットとライセンス文) が同じことを確かめてから `pin` で書き直します。黙って受け入れることはしません。

取れない上流・ライセンスの原文を確かめられない上流は、`engines.json` に行を作りません。その形式は足さず、記録に書きます。

## ライセンスの扱い

- **ライセンスは GPL 系も許します** (RAG-System に LICENSE は無く、EmulatorJS・eSpeak NG と同じ扱い)。ただし、非営利の条件 (`CC-BY-NC*`) と AGPL は取り込みません (`fm_audio.py` の `DENIED_LICENSES`。方針 §10.1 の MUCOM88 を外した決め)。`check` が、上流にもエンジンの表示にも、この SPDX が入ることを拒みます。
- **WASM の系統ごとにライセンスを閉じ込めます。** 1 つのエンジン (1 つの WASM) の `license_expression` は、含む上流のライセンスをすべて含みます (`check` が検べます)。GPL の上流を含む WASM は GPL として表示します。
- **表示の元は `engines.json` の 1 つです。** `fm_audio.py notices` が `THIRD_PARTY_NOTICES.txt` (上流ごとの名前・コミット・ライセンス・著作権・RAG-System の変更の有無と、ライセンスの原文) と `notices.json` (ビューアの「このプレイヤーについて」が読む表。上流・エンジン・ソースの入手先) を作ります。リポジトリの `apps/fm-audio/` にコミットし、束にも同じものを入れます。`check` と試験が、生成物が `engines.json` と同じであることを見張ります。
- **ソースの提供 (2026-11-21 に決めた)。** 使った上流のソース (固定したコミットの tarball)・パッチ・ラッパー・ビルドの道具・ライセンス文を、ソースの束 `fm-audio-sources.tar.gz` に入れ、`fm-audio.tar.gz` と同じ Release に置きます。Release のあるリポジトリは private で、束を配る公開のサーバー (ログイン無しの demo) の訪問者は Release からは取れないので、**束を配るサーバー自身が、同じオリジンの `/libs/fm-audio-sources.tar.gz` として、ソースの束を配ります** (ログイン無し・認証無し)。
  - **作り方。** `fm-audio-assets.manifest.json` の `files` の 1 行 (`asset: fm-audio-sources.tar.gz`、`path: apps/frontend-web/public/libs/fm-audio-sources.tar.gz`) が、**ソースの束のアーカイブそのもの**を `public/` の下に置きます (`unpack_bundle` が `apps/fm-audio/sources/` に展開するのとは別に、`place_file` が検めた sha256 のアーカイブを置く。キャッシュは 1 つで、取り直しも 2 回目のコンテナへの転送もしない: `scripts/assets-dist.py` の `file_in_cache`、`setup/host/50-payload.sh` の `push_assets`)。`pack` は、この行の sha256 と大きさを同じ名前の束のものに書き直す。束づくりの tarball を作り直さず、検めた束をそのまま置くので、配るバイトは Release のバイトと同じ。
  - **本番**は `publish_frontend_site` (`setup/container/60-builds.sh`) が `public/` をサイトに写し (ハードリンク)、Caddy の `file_server` が `/libs/fm-audio-sources.tar.gz` を返す。専用の CSP・ハンドルは要らない (ダウンロードで、ページではない)。`Cache-Control` は付けず、`ETag`・`Last-Modified` で検証される (版が替われば別のファイル・別の時刻なので古いものは出ない)。**dev** は Vite が `public/` から返す。どちらも `INSTALL_FRONTEND=false` の node は束を取らないので、ソースの束も置かない (束を配らない node はソースも配らない)。
  - **表示。** `source_offer.path` (`engines.json`) が正本で、`THIRD_PARTY_NOTICES.txt`・`notices.json` の文面と、ビューアの「このプレイヤーについて」(`FmAbout`: 同じオリジンのダウンロードのリンク。リンクは `notices.json` の `path` がこの 1 つの道のときだけ作り、ほかの値は文字にとどめる) は同じ道を指す。`fm_audio.py check` は `source_offer.path`・`asset` がこの値であることを見、`test_fm_audio.py` の `SourceOffer` が、表示・manifest の行・束の sha256 の一致を見る。
  `check` は、ソースの束から求めた入力の digest が、束を作ったときのものと同じであることを見ます (バイナリとソースの対応)。
- **Emscripten の実行時の部品。** どの `.mjs` にも `.wasm` にも、ビルドに使った Emscripten の部品が入ります: グルー JavaScript・`-sMALLOC=emmalloc` の emmalloc・libc の Emscripten 自前の部分 (MIT OR NCSA)、libc の musl 由来の部分 (MIT)、libc++・libc++abi・compiler-rt (Apache-2.0 WITH LLVM-exception)。
  今のビルドで何が入るかは、リンカの map (`-Wl,-Map`) で確かめました: `libc.a` の `abort`・`emscripten_get_heap_size`・`__errno_location`、`libemmalloc.a`、`libcompiler_rt.a` の `stack_ops`、`libc++-noexcept.a` の `new`、`libc++abi-noexcept.a` の `cxa_handlers`、`libnoexit.a`。エンジンが使う関数が増えれば取り込む部分も増えるので、**個別には確かめず、5 つとも入るものとして**載せます (安全側)。
  `engines.json` の `toolchain.runtime` が、それぞれの名前・ライセンス・著作権・イメージの中のライセンス文の位置・原文 (`apps/fm-audio/licenses/`)・sha256 を持ちます。原文はイメージのファイルそのもので、**ビルドのたびにコンテナの中で、イメージのファイルの sha256 が `engines.json` と同じことを検めます** (イメージを上げて原文が変われば、ビルドが落ちます)。表示 (`THIRD_PARTY_NOTICES.txt`・`notices.json`) の「Emscripten の実行時の部品」の節に載り、`check` が見張ります。
- **自作のサンプル (`samples`)。** 上流のソフトウェアではないデータ (リズム音源の代替サンプル) は、`engines.json` の `samples` の行に、ライセンス (CC0-1.0)・ファイルと作る script の sha256・使うエンジンを書きます。原文は `licenses/` に置き、表示 (`THIRD_PARTY_NOTICES.txt`・`notices.json` の `samples`) が載せ、束の `samples/` に入ります。`check` は、束のファイルが行の sha256・大きさと同じこと、`samples/` に行にないファイルが無いこと、ソースの束に script・イメージ・原文があることを見ます。
- **ROM の表。** 実機の ROM の表 (libvgm の `fmopn_2608rom.h` など) は束に入れません。`engines.json` の `rom_signatures` に、その表の先頭のバイト列 (16 バイト以上の 16 進) を書くと、`check` が全部の `.wasm` を走査して、入っていれば落とします。今は空です (F5 で入れる)。

## 検査 (`fm_audio.py check [ID …]`)

束がなければ `engines.json` とビルドの道具だけを、あれば束とソースの束も検べます。id を渡すと、部分ビルドの束としてその id だけを求めます。落ちる場合は 1 つずつ理由を `NG …` で出し、終了状態 1 で終わります。

1. `engines.json`: 上流の commit・tarball_url・sha256・ライセンス文 (sha256 とコピーライト行・許さない SPDX でないこと)・エンジンの表と、ツールチェーンが固定されている。
2. 束: 目録 (`bundle.json`) の全ファイルの sha256 が合い、目録にないファイルがない。`engines.json` の全エンジンが、含む上流・ライセンス・ファイルのとおりに入っている。
3. 表示: 束の `THIRD_PARTY_NOTICES.txt`・`notices.json`・ライセンス文が、`engines.json` から作ったものと同じ。
4. `.js`・`.mjs` に `eval(`・`new Function` が無い。**これは早めの警告です**: 正規表現なので `(0,eval)(…)`・`window['eval']`・`Function(変数)`・`.constructor('…')`・`setTimeout('…')`・`import(blob:…)`・`importScripts(…)` は見逃します。実際の防御は CSP (`'unsafe-eval'` を付けない) で、止まることは下の実測で確かめています。
5. `.wasm` に `rom_signatures` の表が無い。
6. ソースの束: 全上流の tarball (sha256 とコミット)・エンジンの `apps/fm-audio/<id>/`・パッチ・ビルドの道具 (`scripts/fm-audio/`) が、目録どおりに入っている。目録にないファイルがない。入力の digest が束のものと同じ。
7. ビルドの道具: `build.sh` の `docker run` が隔離を保つ (`--network none`・`--read-only`・`--cap-drop ALL`・`--security-opt no-new-privileges`・`--user`・`--pids-limit`・`--memory`。`--privileged`・`--cap-add`・`--network host` などは使わない。書き込めるマウントは `/out` だけで、`/src`・`/upstream`・`/plan.tsv`・`/build-in-container.sh` は `:ro`。docker.sock はマウントしない)。`build-in-container.sh` が、tarball・パッチ・Emscripten の実行時のライセンス文の sha256 を使う前に検め、作業ディレクトリが `/tmp/fm-audio-work` に固定され、エンジンの `build.sh` に `</dev/null` を渡している。静的に読むだけの検査なので、旗の意味そのものは実機で確かめてあります (下)。

試験は `scripts/tests/test_fm_audio.py` (`python3 -m unittest discover -s scripts/tests`)。小さな偽の上流と偽のエンジンで、`emcc` もネットワークも使わず、各検査が落ちることを確かめます (sha256 を 1 字変える・ライセンス文を消す・ソースの束から 1 つ抜く・`eval` を足す・ROM の表を入れる・許さないライセンスなど)。束を作ってあれば、本物の束も検べます。

## 配る

束 (`fm-audio.tar.gz`) とソースの束 (`fm-audio-sources.tar.gz`) は、[web-assets と同じ道具と形](assets-distribution.md) (`scripts/assets-dist.py`・manifest・GitHub Release) で配ります。manifest は `web-assets.manifest.json` とは別の `fm-audio-assets.manifest.json` にします。理由は 2 つです。`pack` は manifest の全部の束を固め直すので、数百 MB の EmulatorJS を巻き込まずに作り直したいこと。ソースの束と束を同じ Release (同じ tag) に置きたいことです。

manifest はリポジトリ直下の `fm-audio-assets.manifest.json` です。`bundles` の 2 つと、ソースの束のアーカイブを `public/` の下に置く `files` の 1 行を持ちます。最初の Release は `fm-audio-20261121` (2026-11-21、利用者の許可で上げた)。セットアップは直下の `*.manifest.json` を全部取るので (`setup/lib/assets.sh`)、束は web-assets と同じく取られます (`INSTALL_FRONTEND=false` の node は取らない)。束を作り直して上げる手順は次のとおりです。

```bash
scripts/fm-audio/build.sh
scripts/assets-dist.py pack fm-audio-assets.manifest.json --tag fm-audio-YYYYMMDD   # manifest の sha256 と tag を書く (files の行も束と同じ sha256 に)
scripts/assets-dist.py upload fm-audio-assets.manifest.json                          # Release を作って上げる
# manifest をコミットする
```

**Release のあと、通知の文面が真になったことを確かめます** (`THIRD_PARTY_NOTICES.txt` は、ソースが Release の資産 `fm-audio-sources.tar.gz` として置かれ、セットアップが `apps/fm-audio/sources/` に展開すると言います)。`fm-audio-20261121` では 1 と 2 を確かめ、3 は流していません。

1. `gh release view <tag> -R sskrc/RAG-System-2` に `fm-audio.tar.gz` と `fm-audio-sources.tar.gz` がある。
2. 新しい作業ツリーで `scripts/assets-dist.py ensure fm-audio-assets.manifest.json` が通り、`apps/fm-audio/sources/` ができる。
3. その木で `bash scripts/fm-audio/build.sh` が通り、`apps/frontend-web/public/libs/fm-audio/bundle.json` が、取った束の `bundle.json` と同じになる。
4. ソースの提供の道は**決めた** (2026-11-21): 束を配るサーバー自身が、同じオリジンの `/libs/fm-audio-sources.tar.gz` で配る (上の「ソースの提供」)。作り直して上げたあとに確かめる: 新しい作業ツリーで `scripts/assets-dist.py ensure fm-audio-assets.manifest.json` のあと `apps/frontend-web/public/libs/fm-audio-sources.tar.gz` ができ、その sha256 が manifest の `fm-audio-sources.tar.gz` の行と同じ。サーバー (本番か dev) の `/libs/fm-audio-sources.tar.gz` を `curl` で取って同じ sha256 になる。

束を作り直して配るたびに、`pack` が新しい sha256 を書きます。同じ入力のビルドは同じバイトですが、tar+gzip は同じバイトになるとは限りません。

## CSP の実測

`scripts/fm-audio/csp-probe.mjs` が、本番の方針の下で、同じオリジンの WASM・Worker・AudioWorklet が動くかを実測します。
サーバーは使い捨ての Caddy (`docker run --rm`、127.0.0.1 だけ) で、`setup/container/80-caddy.sh` の「アプリの handle」と同じ形 (どの応答にも `deploy/content-security-policies.env` の `SPA_CONTENT_SECURITY_POLICY`・`X-Content-Type-Options: nosniff`) にします。Chrome (headless、DevTools プロトコル) が開きます。

```bash
node scripts/fm-audio/csp-probe.mjs     # 13 項目。1 つでも外れれば終了状態 1
```

測ったこと (Chrome 139・Caddy 2.8、2026-11-14):

- `/libs/fm-audio/` の全ファイルの応答に、アプリの CSP (`script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; …`) が付く。**Worker のスクリプトの応答の CSP が、その Worker の方針になる**。
- **`'wasm-unsafe-eval'` だけで足りる**。ページと Worker で WASM をコンパイルでき、Emscripten の ES モジュール (`-sMODULARIZE -sEXPORT_ES6 -sDYNAMIC_EXECUTION=0`) が module Worker (`new Worker(url, { type: 'module' })`) の中で動く。ページでも Worker でも `new Function`・`eval` は止まる (ビルドが `eval` を出さないことが必要)。
- AudioWorklet のモジュール (`audioWorklet.addModule(url)`) が `script-src 'self'` の下で読め、Worker が MessageChannel で渡した PCM を鳴らす (ピーク 0.062・約 440 Hz)。SharedArrayBuffer は使わず、`crossOriginIsolated` は偽のままで動く (Caddy は COOP/COEP を出さない)。
- 対照: Worker の応答の CSP から `'wasm-unsafe-eval'` を抜くと、Worker の WASM は `Refused to compile or instantiate WebAssembly module` で止まる。測定が CSP を実際に見ている証拠です。
- 平文 HTTP の別名 (`fm.test` を 127.0.0.1 に割り当てる。dev と同じ非 secure context) では、`AudioContext.prototype.audioWorklet` が無く再生できないが、Worker と WASM は動き、状態 (PCM のピーク) は出る。**`typeof AudioWorkletNode` は非 secure context でも `"function"` で、`'audioWorklet' in AudioContext.prototype` だけが偽になる** (別の 1 項目として断言している)。再生の可否は `window.isSecureContext` (と `'audioWorklet' in AudioContext.prototype`) で決める (TrackerPlayer と同じ)。

実測の Caddy は `--network host` (127.0.0.1 にだけ `bind`) です。`localhost` として開く必要があり、ポートの公開はホストのファイアウォールに触るためです。使い捨てで、127.0.0.1 の外には出ません。

**全エンジン (F13、2026-11-20)**: `scripts/fm-audio/csp-engines-probe.mjs` が、アプリ自身の `FM_ENGINES` の表と `FmPlayer` を Vite の本番ビルド (一時ディレクトリ・束を public に) で作り、同じ方針を全ての応答に付けて配り、実ブラウザ (`localhost`) で開きます。エンジンごとに、Vite が作る Worker が WASM をコンパイルして `ready` を返すこと、曲を読む行 (pmd・fmp・kss・mdx・gme・vgm・furnace) は曲を読み AudioWorklet で鳴らして時計が進む (短い曲は終わる) こと、方針の違反がログに無いことを見ます。`ymfm-probe` は上の `csp-probe.mjs` が測ります。アプリ全体の本番ビルドは、この機械では `vite build` が 6GB の枠に収まらず試せませんでした (アプリの全体はビルドの経路の検査 `source-probe` の dev サーバーで開いています)。

```bash
node scripts/fm-audio/csp-engines-probe.mjs     # 27 項目 (行ごとの Worker・曲)。重いので ~/claude-heavy.sh の枠で
```

## 試験用のエンジン (`ymfm-probe`)

`ymfm-probe` は足場の検査と CSP の実測のための、小さなエンジンです (ymfm の YM2203 で 440 Hz の FM の音を 1 つ出す。曲は読まない。WASM は約 15 KB)。
束に入れて配ります (`role: probe`)。本番の CSP の下での再測定 (方針の F13) にそのまま使えます。

## PMD エンジン (`pmd`)

PC-98 の PMD の曲 (`.m` `.m2` `.mz`) を鳴らすエンジンです。上流は [98fmplayer](https://github.com/myon98/98fmplayer) (BSD-2-Clause。固定したコミットとライセンス文は `engines.json`) で、**PMD のドライバ (`fmdriver/`)・YM2608 のエミュレータ (`libopna/`)・音色の表 (`tonedata/`) だけ**を、自前のラッパー `apps/fm-audio/pmd/wrapper.c` の C API で包みます。画面 (`fmdsp/`)・FMP (`fmdriver_fmp.c`。別のエンジン `fmp`: 下の節)・各機種の入出力 (`gtk/` `win32/` `sdl/` `soundout/`)・ドラム ROM を読むファイル (`fmplayer_drumrom_*`) は**ビルドに入れません**。上流のライセンス文は 1 つだけです (`LICENSE`。サブディレクトリに独自のライセンス文は無い)。

- **出力**: ステレオ・16 ビット・55467 Hz (98fmplayer の既定)。再サンプルはしません。ページが `AudioContext` をこの周波数で作り、出力の周波数への変換はブラウザが行います (F2b。下の「FM プレイヤー」の節)。
- **API** (`fm98_*`): 契約は `apps/fm-audio/pmd/wrapper.c` の冒頭と、記録 [fm-music-viewer-f2a-2026-11-14.md](AI/prs/fm-music-viewer-f2a-2026-11-14.md)。曲の読み込み (`fm98_pmd_load`)・付属ファイル (`fm98_pmd_pcm_name` `fm98_pmd_load_pcm`)・PCM (`fm98_pmd_render` `fm98_pmd_skip`)・状態 (`fm98_pmd_state`: チャンネルごとのキー・音程・音色番号・音量・ゲート・レベル・パン、チップの FM 音色、SSG のエンベロープ、テンポ、ループ回数)・曲の長さ (`fm98_pmd_measure`: 音を出さずに測る)・曲のテキスト (`fm98_pmd_text`、Shift_JIS のまま)・曲の音色表 (`fm98_pmd_tone`)・ミュート (`fm98_pmd_set_mask`)・リズム ROM (`fm98_set_rhythm_rom`: 渡さなければリズムは無音)・音の設定 (`fm98_set_options` `fm98_set_default_voldown`)・**チップの核の選び (`fm98_pmd_set_core` `fm98_pmd_core`: 下の「チップの核 (F2e-3)」)**。
- **付属ファイルの種類 (F2e-2。事実は [fm-pmd-pcm-gaps-2026-11-15.md](AI/research/done/fm-pmd-pcm-gaps-2026-11-15.md))**: スロットは 0 PPC・1 PPZ1・2 PPZ2・3 PPS・**4 音色ファイル (`.FF`。曲が名指ししない)**。**PPS・P86・外部音色は鳴らしません** (上流のドライバが読み飛ばす / 持たない)。エンジンは**欠けを黙らせず**、状態 4 (`unsupported`) で言います: PPS はスロット 3。`#PCMFile 名前.P86` (と `.PVI` `.PZI`) は、ドライバが名前をドットで切って PPC と読むため、ラッパーが曲のメモの文字列から拡張子を読み (最初の 12 バイトまで・3 文字だけ)、スロット 0 を `unsupported`・名前は `名前.P86` にして、**その枠への `fm98_pmd_load_pcm` は `UNSUPPORTED`** (PPC として読まない)。音色表が無い曲 (最初のパートが 0x18 から始まる) は、FM パートのどれかに音符があるときだけスロット 4 が `unsupported` (名前は `FF`)。PPZ8 は上の付属の取得で鳴り、`pmd-pcm-files.test.mjs` が PZI の声の高さ・長さ・パン・音量・ループ・マスク・第 2 バンクを自作のバンクで確かめる。
- **信用しない入力**: JS が渡すポインタは、ラッパーが渡したバッファ (`fm98_alloc`) の中だけ通します (`fm98_pmd_render` の出力は 4 バイト境界も要る)。曲は 64 KiB と零の尾のバッファに写すので、ドライバの 16 ビットのオフセットはどこを指しても曲の中です。
  **時間の上限は 3 段**です。(1) 1 回の呼び出しの大きさ: PCM は 16384 フレーム、`skip` は 5 秒、`measure` は 0xfffff tick まで。(2) 上流へのパッチ ([apps/fm-audio/patches/](../apps/fm-audio/patches/)) が、**1 tick が読むコマンドバイトの数に上限 1024** を付ける (曲が自分に戻る跳び先のループで tick が返らなくなるのを止める。実在の曲 LOFI3・LOFI5 は 1024 サンプルのブロックあたり最大 84〜116) のに加え、**読んだ数の総計 (`pmd_cmdload_total`) を数える**。(3) ラッパーは 1024 フレームごとにその総計を見て、**読み込んでから作った音の分 (基本 32768 + 1 フレームあたり 4) を超えた曲を打ち切る** (`FM98_ERR_STALLED`。以後その曲の `render`・`skip` は同じ答えで、読み直せば戻る)。`measure` は総計 262144 まで。上限は tick の数ではなく**作業量**で見るので、小さな呼び出しを重ねても逃げられません。実測 (悪意のある曲): `render(4096)` 7〜9 ms (音声 74 ms)・`skip(5 秒)` は 16 ms で打ち切り・`measure(1, 0xfffff)` は 19 ms で結果 2 (予算切れ)。パッチの前は、音色セットを 8000 回並べた曲で `render(65536)` が 1.3〜1.7 秒 (音声 1.18 秒より遅い)、`measure` は 14〜16 分の見積りでした (レビュー役の測り)。
  **F2b の呼び方**: `render` は 4096〜8192 フレーム、`skip` は 5 秒ずつに分け、`measure` は `max_ticks` を小さく (普通の曲は数千 tick) して、**Worker に監視の時計を付ける** (1 回の呼び出しが長すぎたら Worker を捨てる。上の 3 段はその前の安全網です)。**実在の曲の作業量の最大は、LOFI3・LOFI5 の 2 曲だけの標本**です。F2d でも実在の PMD の曲は増やせなかった (この機械にあるのは 2 曲だけ) ので、標本は 2 曲のままです。
- **メモリ**: 最大でも 46 MiB ほど (ラッパーのバッファ 12 MiB・PPZ のバンクの展開 2 つ・本体)。`-sMAXIMUM_MEMORY` は 128 MiB で、`-sABORTING_MALLOC=0` なので確保に失敗しても落ちずにエラーを返します。
- **試験**: `node --test scripts/fm-audio/pmd-test/pmd-engine.test.mjs` (ビルドした束を Node で動かす。`FM_AUDIO_PMD_DIR` で別のビルドを指す。**`FM_AUDIO_PMD_CORE=libopna|ymfm|ymfm-ssg` で核を選ぶ。既定は ymfm**)。PCM の hash は、libopna の核は `scripts/fm-audio/pmd-test/golden.json` (と参照の実装 w-dee/98fmplayer-webasm の WAV の hash)、ymfm の核は `golden-ymfm.json` (`ymfm` = 既定のハイブリッド・`ymfm-ssg`) に固定しています。音を意図して変えたときは `FM_AUDIO_UPDATE_GOLDEN=1` で書き直し (その核の分だけ)、差を記録に書きます。曲は `scripts/fm-audio/pmd-test/fixtures/` (CC0。出どころは `PROVENANCE.txt`) と、`song-builder.mjs` が作る自作の小さな曲です。`rhythm-rom.test.mjs` (F4) も核ごとに流れます。`pmd-core.test.mjs` は核の選び・ymfm の足すもの (LFO・SSG-EG・AM)・画面の読むもの (メーター・パン・ドラムの `playing`・ライブの音色)・時間・限界の試験で、核ごとの module を自分で作ります。Python 側は `scripts/tests/test_fm_audio_pmd.py` (engines.json・パッチ・ラッパーの検め・上の Node の試験を核ごとに流す)。ネイティブ (gcc/g++) の試験は `scripts/tests/test_fm_audio_ymfm_glue.py` (下)。

## FMP エンジン (`fmp`、F3)

PC-98 の FMP と PLAY6 の曲 (`.opi` `.ovi` `.ozi` と `.m26` `.m86`) を鳴らすエンジンです。上流は PMD のエンジンと同じ (98fmplayer と ymfm。固定したコミットも同じ) で、ドライバだけが `fmdriver/fmdriver_fmp.c` です。記録は [fm-music-viewer-f3-2026-11-15.md](AI/prs/fm-music-viewer-f3-2026-11-15.md)。

- **PMD と別の WASM にした (`fmp.wasm`・約 134 KB)**。同じ 98fmplayer・同じライセンス (BSD-2-Clause AND BSD-3-Clause) なので、1 つに束ねる案もあった。別にした理由: (1) 開く曲の形式のエンジンだけを読む (PMD の曲に FMP の約 45 KB は要らない)、(2) 2 つの WASM は別々の Worker で動き (Worker は形式ごとの `*.worker.ts`)、片方のドライバの不具合が片方の呼び出しに影響しない、(3) PMD のラッパーの作りを変えずに済む (束ねると、静的な状態・`make_sound`・`measure`・`state` の全部がドライバの種類で分かれる)。重複するのはビルドしたバイトだけ (libopna と ymfm のコードが両方に入る) で、ソースは重複しません。
- **共有のソースは `apps/fm-audio/common/`**。ymfm のホスト (`ymfm_host.{h,cpp}`) と、ドライバに依らない部分 (`fm98_common.{h,c}`: バッファの管理 `fm98_alloc`・`fm98_in_pool`、状態の並び、音色の記録と `fm98_tone_string`) です。`engines.json` の行の `shared_dirs` に挙げたディレクトリのファイルは、そのエンジンの**入力の digest とソースの束に入ります** (PMD と FMP の両方の行が `["common"]`)。
- **API** は PMD のエンジンと同じ形で、`fm98_pmd_*` が `fm98_fmp_*` になるだけです (`load` `unload` `set_core` `core` `pcm_name` `pcm_status` `load_pcm` `render` `skip` `set_mask` `measure` `text` `tone_count` `tone` `state` `ppz_digest`)。足したのは SSG の音色表 (`fm98_fmp_ssg_tone_count` `fm98_fmp_ssg_tone`)。外した (PMD だけのもの) のは `fm98_set_default_voldown`。**状態の並びは PMD と同じ** (704 語。ページの読み手 `pmdState.ts` が 1 つ)。FMP に語が無いもの (PMD のテンポ・小節の数・音量ダウン) は 0 です。
- **曲の読み方** (98fmplayer の `fmp_load`): 曲の先頭の 2 バイトが「FMC」(または PLAY6 の「ELF」) と版の印の場所。版で 3 つの形式 (FMC の版 0x29 以下: FM 3 + SSG 3・0x49 以下: FM 6・SSG 3・リズム・ADPCM・0x69 以下: FM3 の拡張 3 つも) と PLAY6 に分かれ、各部のアドレス・ループのアドレス・小節 (`bar`)・フラグ・FM 音色表の場所はヘッダにあります。**音色は FM 25 バイト** (PMD の 26 バイトから番号の 1 バイトを引いたものと同じ並び) で、番号は表の中の位置です。表に長さは無く、**次のブロック (パート・ADPCM の音色・SSG の音色・PCM 名の場所) の手前まで**を数えます (実在の曲 2 つで確かめた。コンパイラの違う曲は未確認)。SSG の音色は 6 バイト (開始レベル・AR・DR・SL・SR・RR)。曲名は印のブロックの後ろの 3 行 (改行区切り・Shift_JIS)。**ANSI のエスケープ (`ESC [ … 文字`・`ESC !` と 1 バイト) は取り除いて**返します。PCM の名前は印の 0x12 バイト前: 先頭 8 バイトが PPZ8 の PVI、次の 8 バイトが ADPCM の PVI。
- **付属ファイル**: スロット 0 = ADPCM の PVI (`fmp_adpcm_load` が RAM へそのまま書く。0x210 バイト以上・0x210 + 256 KiB 以下)、スロット 1 = PPZ8 のバンク (PVI か PZI。ヘッダで見分ける)。98fmplayer のプレイヤーは PPZ8 に PVI しか取らない。ページの行は 1 に `PVI`、`PZI` の順で探す。スロット 2・3 は `UNSUPPORTED`。
- **信用しない入力**: PMD のエンジンの検め (ポインタ・大きさ・64 KiB と零の尾のバッファ・上限の 3 段・累計の作業量の打ち切り) を、FMP の言葉で全部入れました。違い: (1) **パッチ `98fmplayer-fmp-safety.patch`** (`fmdriver_fmp.c` だけ)。1 tick が読むバイトの上限は **2048** (PMD の 1024 より大きい: FMP は曲が timer B を 16 フレームごとまで速くできる。PMD は 96 フレーム以上)。使い切ったパートはそのまま終わる (ループの先もなくなる)。ループの命令 (`0x64` `0x65`) が曲のデータに書く場所の添字を 16 ビットにした (ポインタが回り込むと負の添字になって、データの手前に書いていた)。リズムのパートの 7 つ目・8 つ目のドラムの命令は何も書かない (表は 6 つ。範囲の外に書いていた。UBSan が見つけた)。`0x65` が飛び先を読む添字が負になる (曲の先頭の `0x65`) のは、データの終わりを越えたときと同じにパートを終わらせる。PDZF のモードを持つ FM1〜FM6 (`ppz8_ch` が 0) が、PPZ8 のチャンネル -1 と ADPCM のトラックを書いていたのは、`ppz8_ch` を持つパートだけにした。LFO のランダム波の `% rate` は rate が 0 だと WASM の割り算の trap になるので、0 の余りは 0 にした。(2) 作業量の許し (基本 32768 + 1 フレームあたり **8**): timer B が速いと 1 フレームあたりの読みが増えるため。
- **曲の長さ** (`fm98_fmp_measure`): PMD と同じ作り (曲の写しとドライバの写しを、音もチップも無しに回す)。FMP のドライバは**割り込み 1 回で 1 tick** なので、呼び出しの回数も上限にしています。曲の全部のパートが終わった曲は、`status.stopped` で「終わった」と答える (ドライバは次の tick まで `playing` を下ろさず、`loop_cnt` を 255 にするので、順に読むと「ループに達した」になる)。
- **PMD との差 (ページ)**: チャンネルの並びは PMD と同じ (FM1〜6・FM3 の拡張 3 つ・SSG 3・リズム・ADPCM・PPZ8 の 8: PDZF が SSG と FM3 の拡張を PPZ8 で鳴らす)。曲のテキストは**3 行のコメント**で、1 行目を題・残りをメモにします (作曲者・編曲者の欄は作りません)。テンポは `null` (FMP の語は timer B の値だけ)。SSG のエンベロープは新しい形 (AR・DR・SR・RR と SL) で、開始レベルが `al`。音色の MML のコピーのボタンは PMD の形のまま (FMP の形 `fm98_tone_string(1, …)` は C にあるが、画面には出していない)。
- **試験**: `node --test scripts/fm-audio/fmp-test/fmp-engine.test.mjs` (核は `FM_AUDIO_PMD_CORE`、別のビルドは `FM_AUDIO_FMP_DIR`)。ゴールデンは `golden-fmp.json` (libopna) と `golden-fmp-ymfm.json` (ymfm・ymfm-ssg)。**libopna の核は、参照の実装 (w-dee/98fmplayer-webasm) の `CC0-FMP-55467-s16-5s.wav` と `CC0-PLAY6-55467-s16-5s.wav` の PCM と 1 バイトも違いません** (2 つは同じ音)。ネイティブの ASan+UBSan の fuzz は `scripts/fm-audio/fmp-test/native/` (PMD の `native/` と同じ作り。FMP の 4 つのヘッダの曲を作って壊す):
  ```bash
  ~/claude-heavy.sh -- scripts/fm-audio/fmp-test/native/build.sh ~/f3-work/fmp-asan -fsanitize=address,undefined -fno-sanitize=shift-base -fno-omit-frame-pointer -g -O1
  ASAN_OPTIONS=detect_leaks=0 UBSAN_OPTIONS=print_stacktrace=1:halt_on_error=1 ~/f3-work/fmp-asan fuzz --seed 101 --count 1000 --seeds <FMP の曲,…>
  ```
  `shift-base` (負の値の左シフト) は 98fmplayer の既知の未定義動作で、外しています (PMD のエンジンの fuzz は `halt_on_error=0` で流してそれを無視する。同じ)。
- **ライセンスの表示**: FMP の出どころは**エンジンの行の `provenance`** (`engines.json`) です。事実だけ: 98fmplayer の README は FMP の対応を「形式を解析 (reverse-engineering) したついでに作ったもの」と述べる・FMP の仕様書は見つからなかった・FMP は Guu 氏が作った形式だと公開の資料 (modland の fmp.txt) が述べる・**FMP の著作権者の配布条件・許諾は確認できなかった**。許諾の主張はしません (試験が、許諾を表す言葉が無いことを見張る)。FMP の作者には連絡していません。98fmplayer の既存の `provenance` (KAJA 氏と PMD) は PMD のエンジンの話なので、`provenance_engines: ["pmd"]` で PMD のエンジンの表示だけに出し、FMP のエンジンの表示には出しません (PMD の 4 つの文は 1 文字も変えていない)。「このプレイヤーについて」は `notices.json` の `fmp` の行を `noticesId: 'fmp'` で読みます。
- **ページ**: 行は `fmEngines.ts` の `fmp` (専有の拡張子 `opi` `ovi` `ozi` `m26` `m86`・`sniff` なし: ヘッダはエンジンが見る)・`fmpView.ts` (PMD の `pmdView.ts` の部品を共有)・`engines/fmp.worker.ts`・`fmpRuntime.ts` (環境の共通部分は `fmEnvironment.ts`)・`pmdCore.ts` は `fm98_pmd_*` か `fm98_fmp_*` かを作るときに受ける。画面 (F2c) は変えていません。

## KSS エンジン (`kss`、F7)

MSX の KSS の曲 (`.kss`) と、MGS (`.mgs`: **MGSDRV を無改造で含む**。F14b)、ドライバを要する MPK・MBM・OPX・MuSICA の `.bgm` (その 4 つのドライバは入っていない) を鳴らすエンジンです。上流は **libkss (ISC)** と、その音源のエミュレータ (emu2149 の PSG・emu2212 の SCC・emu2413 の OPLL (YM2413)・emu8950 の OPL (Y8950・MSX-AUDIO) と ADPCM・emu76489 の SN76489: どれも MIT)・Z80 の核 **kmz80** (作者の言葉は「License: PDS」の 1 行)。固定したコミットは `engines.json` の 7 つの行。記録は [fm-music-viewer-f7-2026-11-15.md](AI/prs/fm-music-viewer-f7-2026-11-15.md)。

- **別の WASM (`kss.wasm`・約 110 KB)**。98fmplayer と何も共有しません (`shared_dirs` なし・`common/` を使わない)。バッファの管理 (`fm98_alloc`) は `wrapper.c` に自前で持ちます。
- **kss-drivers のうち MGSDRV だけが入っている (F14b)**。libkss の README は、サブモジュール kss-drivers (MGSDRV・KINROU5・MPK・OPX4KSS (OPLLDriver を内蔵)・MoonBlaster のドライバ) は libkss のライセンスに従わないと述べ、kss-drivers の README に配布条件は無い。**MGSDRV だけは、公式のページ (https://gigamix.hatenablog.com/entry/mgsdrv/) に組み込みの条件が原文で書かれている**: ライセンス料金は無料・プログラムを改変しないこと・「MGSDRV (C) Ain./Gigamix」と表示すること (libkss が固定したバイナリデータにするのは改造に含まないとも書く)。ソースは配られない。利用者が MGSDRV だけを同梱すると決めた (2026-11-15)。**ほかの 4 つ (KINROU5・MPK・OPX4KSS・MoonBlaster) は条件が見つからないので入れない**: `kss/build.sh` は `-DEXCLUDE_DRIVER_ALL` でなく `-DEXCLUDE_DRIVER_KINROU -DEXCLUDE_DRIVER_OPX4KSS -DEXCLUDE_DRIVER_MBR143 -DEXCLUDE_DRIVER_MPK106` で外し、`kss/drivers/` には `mgsdrv.h` しか置かない (外す旗を 1 つ忘れるとビルドが通らない)。その 4 つの形式の曲は `fm98_kss_set_driver(kind, bytes)` でドライバを外から与えたときだけ鳴り、与えるまでは `FM98_ERR_UNSUPPORTED` (ページは与えない)。**MGSDRV は外から差し替えられない** (`set_driver(0, …)` は `FM98_ERR_ARG`)。`fm98_kss_drivers()` は最初から bit 0 (MGSDRV) が立つ。
- **MGSDRV の同梱** (`engines.json` の上流 `mgsdrv`): バイト列は kss-drivers (コミット `e8032da…`: libkss が drivers サブモジュールに固定しているもの) の `mgsdrv.h` (先頭の注記は「MGSDRV.COM (v3.18)」・8,083 バイト) の**ファイルそのもの** (`kss/drivers/mgsdrv.h`・sha256 `2e3a3f7f…`)。**加工も圧縮もしない**: ビルドはファイルの sha256 を確かめてから `-I` で libkss に読ませ、何も書き換えない (WASM のファイルは 0 の長い続きを省いて持つので `kss.wasm` の上では途切れて見えるが、読み込んだあとのメモリの中身は元のバイト列で、試験が数える)。kss-drivers の tarball は取らない (MGSDRV 以外の 4 つのヘッダが入っている)ので、上流の行は 1 ファイルを持つ形 (`vendored`: `fm_audio.py` の `is_vendored`・`license_source` に条件を読んだページの URL と日)。**配布条件の原文**は `licenses/LicenseRef-MGSDRV-gigamix.txt` (ページの該当の節をタグだけ除いて写し、URL・取得日 2026-11-15・ページの sha256 を頭に書く)。`THIRD_PARTY_NOTICES.txt`・`notices.json`・画面の「このプレイヤーについて」に「MGSDRV (C) Ain./Gigamix」・変更なし・出どころ (v3.18 であること・最新の公式は ver.3.20 で MGSDRV.COM が 8,220 バイトで libkss の 8,192 バイトの枠に入らないこと) を事実だけで出す。
- **API** は PMD のエンジンと同じ形で、`fm98_pmd_*` が `fm98_fmp_*` になるだけです (`load` `unload` `set_core` `core` `pcm_name` `pcm_status` `load_pcm` `render` `skip` `set_mask` `measure` `text` `tone_count` `tone` `state` `ppz_digest`)。足したのは SSG の音色表 (`fm98_fmp_ssg_tone_count` `fm98_fmp_ssg_tone`)。外した (PMD だけのもの) のは `fm98_set_default_voldown`。**状態の並びは PMD と同じ** (704 語。ページの読み手 `pmdState.ts` が 1 つ)。FMP に語が無いもの (PMD のテンポ・小節の数・音量ダウン) は 0 です。
- **曲の読み方** (98fmplayer の `fmp_load`): 曲の先頭の 2 バイトが「FMC」(または PLAY6 の「ELF」) と版の印の場所。版で 3 つの形式 (FMC の版 0x29 以下: FM 3 + SSG 3・0x49 以下: FM 6・SSG 3・リズム・ADPCM・0x69 以下: FM3 の拡張 3 つも) と PLAY6 に分かれ、各部のアドレス・ループのアドレス・小節 (`bar`)・フラグ・FM 音色表の場所はヘッダにあります。**音色は FM 25 バイト** (PMD の 26 バイトから番号の 1 バイトを引いたものと同じ並び) で、番号は表の中の位置です。表に長さは無く、**次のブロック (パート・ADPCM の音色・SSG の音色・PCM 名の場所) の手前まで**を数えます (実在の曲 2 つで確かめた。コンパイラの違う曲は未確認)。SSG の音色は 6 バイト (開始レベル・AR・DR・SL・SR・RR)。曲名は印のブロックの後ろの 3 行 (改行区切り・Shift_JIS)。**ANSI のエスケープ (`ESC [ … 文字`・`ESC !` と 1 バイト) は取り除いて**返します。PCM の名前は印の 0x12 バイト前: 先頭 8 バイトが PPZ8 の PVI、次の 8 バイトが ADPCM の PVI。
- **付属ファイル**: スロット 0 = ADPCM の PVI (`fmp_adpcm_load` が RAM へそのまま書く。0x210 バイト以上・0x210 + 256 KiB 以下)、スロット 1 = PPZ8 のバンク (PVI か PZI。ヘッダで見分ける)。98fmplayer のプレイヤーは PPZ8 に PVI しか取らない。ページの行は 1 に `PVI`、`PZI` の順で探す。スロット 2・3 は `UNSUPPORTED`。
- **信用しない入力**: PMD のエンジンの検め (ポインタ・大きさ・64 KiB と零の尾のバッファ・上限の 3 段・累計の作業量の打ち切り) を、FMP の言葉で全部入れました。違い: (1) **パッチ `98fmplayer-fmp-safety.patch`** (`fmdriver_fmp.c` だけ)。1 tick が読むバイトの上限は **2048** (PMD の 1024 より大きい: FMP は曲が timer B を 16 フレームごとまで速くできる。PMD は 96 フレーム以上)。使い切ったパートはそのまま終わる (ループの先もなくなる)。ループの命令 (`0x64` `0x65`) が曲のデータに書く場所の添字を 16 ビットにした (ポインタが回り込むと負の添字になって、データの手前に書いていた)。リズムのパートの 7 つ目・8 つ目のドラムの命令は何も書かない (表は 6 つ。範囲の外に書いていた。UBSan が見つけた)。`0x65` が飛び先を読む添字が負になる (曲の先頭の `0x65`) のは、データの終わりを越えたときと同じにパートを終わらせる。PDZF のモードを持つ FM1〜FM6 (`ppz8_ch` が 0) が、PPZ8 のチャンネル -1 と ADPCM のトラックを書いていたのは、`ppz8_ch` を持つパートだけにした。LFO のランダム波の `% rate` は rate が 0 だと WASM の割り算の trap になるので、0 の余りは 0 にした。(2) 作業量の許し (基本 32768 + 1 フレームあたり **8**): timer B が速いと 1 フレームあたりの読みが増えるため。
- **曲の長さ** (`fm98_fmp_measure`): PMD と同じ作り (曲の写しとドライバの写しを、音もチップも無しに回す)。FMP のドライバは**割り込み 1 回で 1 tick** なので、呼び出しの回数も上限にしています。曲の全部のパートが終わった曲は、`status.stopped` で「終わった」と答える (ドライバは次の tick まで `playing` を下ろさず、`loop_cnt` を 255 にするので、順に読むと「ループに達した」になる)。
- **PMD との差 (ページ)**: チャンネルの並びは PMD と同じ (FM1〜6・FM3 の拡張 3 つ・SSG 3・リズム・ADPCM・PPZ8 の 8: PDZF が SSG と FM3 の拡張を PPZ8 で鳴らす)。曲のテキストは**3 行のコメント**で、1 行目を題・残りをメモにします (作曲者・編曲者の欄は作りません)。テンポは `null` (FMP の語は timer B の値だけ)。SSG のエンベロープは新しい形 (AR・DR・SR・RR と SL) で、開始レベルが `al`。音色の MML のコピーのボタンは PMD の形のまま (FMP の形 `fm98_tone_string(1, …)` は C にあるが、画面には出していない)。
- **試験**: `node --test scripts/fm-audio/fmp-test/fmp-engine.test.mjs` (核は `FM_AUDIO_PMD_CORE`、別のビルドは `FM_AUDIO_FMP_DIR`)。ゴールデンは `golden-fmp.json` (libopna) と `golden-fmp-ymfm.json` (ymfm・ymfm-ssg)。**libopna の核は、参照の実装 (w-dee/98fmplayer-webasm) の `CC0-FMP-55467-s16-5s.wav` と `CC0-PLAY6-55467-s16-5s.wav` の PCM と 1 バイトも違いません** (2 つは同じ音)。ネイティブの ASan+UBSan の fuzz は `scripts/fm-audio/fmp-test/native/` (PMD の `native/` と同じ作り。FMP の 4 つのヘッダの曲を作って壊す):
  ```bash
  ~/claude-heavy.sh -- scripts/fm-audio/fmp-test/native/build.sh ~/f3-work/fmp-asan -fsanitize=address,undefined -fno-sanitize=shift-base -fno-omit-frame-pointer -g -O1
  ASAN_OPTIONS=detect_leaks=0 UBSAN_OPTIONS=print_stacktrace=1:halt_on_error=1 ~/f3-work/fmp-asan fuzz --seed 101 --count 1000 --seeds <FMP の曲,…>
  ```
  `shift-base` (負の値の左シフト) は 98fmplayer の既知の未定義動作で、外しています (PMD のエンジンの fuzz は `halt_on_error=0` で流してそれを無視する。同じ)。
- **ライセンスの表示**: FMP の出どころは**エンジンの行の `provenance`** (`engines.json`) です。事実だけ: 98fmplayer の README は FMP の対応を「形式を解析 (reverse-engineering) したついでに作ったもの」と述べる・FMP の仕様書は見つからなかった・FMP は Guu 氏が作った形式だと公開の資料 (modland の fmp.txt) が述べる・**FMP の著作権者の配布条件・許諾は確認できなかった**。許諾の主張はしません (試験が、許諾を表す言葉が無いことを見張る)。FMP の作者には連絡していません。98fmplayer の既存の `provenance` (KAJA 氏と PMD) は PMD のエンジンの話なので、`provenance_engines: ["pmd"]` で PMD のエンジンの表示だけに出し、FMP のエンジンの表示には出しません (PMD の 4 つの文は 1 文字も変えていない)。「このプレイヤーについて」は `notices.json` の `fmp` の行を `noticesId: 'fmp'` で読みます。
- **ページ**: 行は `fmEngines.ts` の `fmp` (専有の拡張子 `opi` `ovi` `ozi` `m26` `m86`・`sniff` なし: ヘッダはエンジンが見る)・`fmpView.ts` (PMD の `pmdView.ts` の部品を共有)・`engines/fmp.worker.ts`・`fmpRuntime.ts` (環境の共通部分は `fmEnvironment.ts`)・`pmdCore.ts` は `fm98_pmd_*` か `fm98_fmp_*` かを作るときに受ける。画面 (F2c) は変えていません。

## KSS エンジン (`kss`、F7)

MSX の KSS の曲 (`.kss`) と、MGS (`.mgs`: **MGSDRV を無改造で含む**。F14b)、ドライバを要する MPK・MBM・OPX・MuSICA の `.bgm` (その 4 つのドライバは入っていない) を鳴らすエンジンです。上流は **libkss (ISC)** と、その音源のエミュレータ (emu2149 の PSG・emu2212 の SCC・emu2413 の OPLL (YM2413)・emu8950 の OPL (Y8950・MSX-AUDIO) と ADPCM・emu76489 の SN76489: どれも MIT)・Z80 の核 **kmz80** (作者の言葉は「License: PDS」の 1 行)。固定したコミットは `engines.json` の 7 つの行。記録は [fm-music-viewer-f7-2026-11-15.md](AI/prs/fm-music-viewer-f7-2026-11-15.md)。

- **別の WASM (`kss.wasm`・約 110 KB)**。98fmplayer と何も共有しません (`shared_dirs` なし・`common/` を使わない)。バッファの管理 (`fm98_alloc`) は `wrapper.c` に自前で持ちます。
- **kss-drivers は入っていません (`-DEXCLUDE_DRIVER_ALL`)**。libkss の README は、サブモジュール kss-drivers (MGSDRV・KINROU5・MPK・OPX4KSS (OPLLDriver を内蔵)・MoonBlaster のドライバ) は libkss のライセンスに従わないと述べ、kss-drivers の README に配布条件は見つからない。**ライセンスの判断は親・利用者の側**にあり、この段では入れていない (入れる手順は下)。`.kss` はドライバを要しない。MGS・MPK・OPX・BGM・MBM の曲は、`fm98_kss_set_driver(kind, bytes)` でドライバを外から与えたときだけ鳴り、与えるまでは `FM98_ERR_UNSUPPORTED`。ページの行は、ドライバが束に入るまでそれらの拡張子を claim しない (`fmEngines.ts` の `KSS_DRIVERS_BUNDLED`)。
- **API** は PMD のエンジンと同じ形で `fm98_kss_*` (`load` `unload` `set_core` `core` `pcm_name` `pcm_status` `load_pcm` `render` `skip` `set_mask` `measure` `text` `tone_count` `tone` `state`)。足したのは `load_mbm` (MoonBlaster の曲は中に印が無い (libkss:「undecidable」)。拡張子 `.mbm` が言うので、ページは `.mbm` に別の行 `kss-mbm` と別の Worker を持たせ、その Worker が `load_mbm` を呼ぶ)・`set_driver`・`drivers`。ページの `PmdCore` が `fm98_kss_*` を話す (ドライバの名前 `kss` か `kss-mbm`)。`set_core` は (0, 0) だけを受ける (libkss は各チップに 1 つ)。曲の音色の表は無い (`tone_count` は 0): KSS の曲はレジスタを書くだけで、画面の音色はチップのレジスタから作り直す。
- **PCM**: 48000 Hz・ステレオ。PSG を左・SCC を右に振り、OPLL のチャンネルを分け、品質は高 (libkss の例 `kss2wav -n2 -r48000` と同じ設定): **ネイティブの libkss そのもの (パッチ無し) の PCM と 1 バイトも違わない** (ゴールデン `kss-test/golden-kss.json` は参照のネイティブ `ref` が作る。WASM が作ることはない)。
- **状態の並び** (464 語。`wrapper.c` が書き、`kssState.ts` が読む。2 つが同じことは `test_fm_audio_kss.py` が見張る): ヘッダ 32 語 (旗・ループ回数 (曲が止まったら 255)・曲の番号の範囲・`INFO` の数・PSG のノイズ・OPLL のリズムのモードなど)、そのあとに 36 チャンネル × 12 語 (鳴っているか・周期か f-number・ブロック・音量・音色・前に読んでからのピーク・音色の材料)。チャンネルの順: PSG 3・SCC 5・OPLL の FM 9・OPLL のリズム 5 (チップのマスクの順 HH CYM TOM SD BD)・OPL の FM 9・OPL の ADPCM・SN76489 の 3 音とノイズ。**音色の再構成**: OPLL は組み込み音色の番号とパッチ 8 バイト (カスタムは曲が書いたレジスタ 0〜7)、OPL は 2 つのオペレータと FB/CNT の 11 バイト。ページの `kssView.ts` が `FmTwoOpTone` (`kind: 'op2'`) にして、音色パネルが表で出す。音の高さは周期から (`hzOf`・`noteOfHz`)。
- **ミュート**: `set_mask(a, b)`。a の bit 0〜2 が PSG・3〜7 が SCC・8〜21 が OPLL (emu2413 のマスクの順: FM 9・HH・CYM・TOM・SD・BD)、b の bit 0〜14 が OPL (14 が ADPCM)・16〜18 が SN76489 の 3 音。**SN76489 のノイズは止められない** (チップに口が無い)。`FmMask` の 2 つの欄 (`opna` と `ppz8`) にこの 2 語を載せる (名前は PMD の都合)。
- **曲の長さ** (`fm98_kss_measure`): 2 つ目のプレイヤーを無音で回す (`KSSPLAY_calc_silent_accurate`: libkss のシークのための回し方・約 38 倍速)。1 tick は 1/60 秒、**上限は 90 秒分** (`FM98_MEASURE_TICKS_CAP`: 1 回の呼び出しをページの見張り時間 4 秒に収める)。ループは libkss の見方: `.kss` は書き込みの列に繰り返しを探す (過去 30 秒の書き込みの繰り返し。最短でも 35 秒ほどで見つかる) 、ドライバの曲は I/O ポート 0x42 のループの数。止まるのは I/O ポート 0x41 (曲が言う) か、**5 秒の無音** (これは音を作らないと数えられないので、測りでは見つからず、鳴らしているときに分かる: そのときループ回数が 255 になり、ページが曲を終える)。
- **シーク**: `skip` は `KSSPLAY_calc_silent_accurate`。**同じバイトにはならない** (出力のフィルタを回さないので、直後の数十ミリ秒に差が出る)。5 チップのレジスタは、そこまで鳴らしたときと同じ (試験が見る)。巻き戻しは曲を読み直す (ページのセッションの作り)。
- **kmz80 の表示 (M8、2026-11-21)**: kmz80.txt の「License: PDS」は、PDS が何の略かも条件も書いていない 1 行。表示は**その 1 行を引用し、「PDS」の意味も条件の有無も言わない** (`LicenseRef-PDS` は、その語をそのまま識別子にしただけで、条件の文があることを示すものではない、と書く)。PMD の出どころの表示と同じく事実の記述で、許諾は主張せず、作者に連絡したとも書かない (連絡したかどうかは確かめていない)。`test_fm_audio.py` の `TrimmedUpstream` が、表示に「public domain」などの語が無いことを見る。
- **信用しない入力**: (1) 曲は 0 のバイトが 0x20100 続く尾の付いた写しに入れる (libkss のパーサは、検めの無い所でファイルの終わりを少し越えて読む。`KSS_isBGMdata` は 64 KiB 先まで)。(2) **パッチ `libkss-safety.patch`** (`src/` の 12 ファイル。パーサの検め): KSS の画像にも同じ尾 (`KSS_DATA_TAIL`)、`KSSPLAY_set_data` が毎回 `realloc` して新しいメモリの中身が曲に混ざっていたのを `KSS_fit` が 1 回・0 で埋める形に、`INFO` の場所は 32 ビットの足し算が回り込んで 4 GB 先を読んでいた (64 ビットに) ・`INFO` の曲数が 65535 で 17 MB を確保していた (ファイルに入る数に切る)、ヘッダより短いファイルの `size - header_size` が回り込む、`msx_kanji_fix` が題の終わりを越える、**OPX の `load_size` が 16 ビットで回り込み、曲が大きいとバッファより大きく書いていた (ほかの 3 つの形式は直してあった。0x8000 に切る)**、MPK の `static extra[3][256]` が前の曲の文を残す、MGS のドライバの 13 バイト先を読む、MBM の変換が 0x200 バイトに満たない曲の 0xCF 先を読む・`KSS_set_mbmdrv` が新しい大きさでなく古い大きさを検める、`VM_init_bank` が 255 を越える番号の banks を置く、`MMAP_read_memory` のアドレスが 16 ビットを越える (MGS の `@m` の文字列が 0xFFFF の先まで読む)、`LPDETECT_update` の探索 (最悪 `match_length × match_size` ≒ 10^9 回の比較) に作業量の上限、`decoded_length * 1000` の int の溢れ (**約 45 秒 (48 kHz) を越えると時刻が負になり、ループの検出が止まる**)。(3) **パッチ `kmz80-safety.patch`**: Z80 の核のフラグ表 (512 個) の添字が 9 ビットを越える (プリフィクスの後の DAA の被演算子が前の命令の残りで、最大 64 KiB 先を読んでいた。UBSan が見つけた) のをマスクで切る。(4) **Z80 の暴走**は音の作業量を越えない: Z80 は 1 標本あたり数百サイクルしか走れないので、`JR $`・割り込みを止めた `HALT`・メモリ全部が `DD` の列・I/O の書き込みを続けるループは、鳴らす音の分の仕事しかしない (試験が時間を見る)。
- **ページ**: 行は `fmEngines.ts` の `kss` (拡張子 `kss` `mgs`。`mpk` `opx` と共有の `bgm`・`kss-mbm` の `mbm` は、ドライバが束に入ったとき (`KSS_DRIVERS_BUNDLED` はドライバごとの表で、`mgs` だけ true) に claim する。共有の `bgm` は `kssSniff.ts` の `looksLikeMusica`: libkss の `KSS_isBGMdata` (Kaens の検出) を同じ順・同じ数で TS に移したもの。`kss-test/sniff-cross.mjs` が C と答えを突き合わせる) と `kss-mbm` (`mbm`・付属ファイルのスロット 0 に `MBK`: 曲がヘッダの 0x140 に書く名前)。`kssView.ts`・`kssState.ts`・`engines/kss.worker.ts`・`engines/kssMbm.worker.ts`・`kssRuntime.ts`・`kssEngineView.ts`。**`.bgm` の `sniff` はできる** (BSAVE ファイルの形・17 本のチャンネルのポインタ・ブロックの終わりの印で、libkss と同じ判定)。誤判定は、ゲームの `.bgm` (音声・ほかの形式) がこの構造に当たること: 0xFE で始まり、17 本のポインタが範囲に収まり、終わりの印 0xFF が並ぶ偶然は小さい。実ファイルの束は手元に無く、**測っていない** (`sniff-measure.mjs` と同じ測りは未実施)。
- **試験**: `node --test scripts/fm-audio/kss-test/kss-engine.test.mjs` (別のビルドは `FM_AUDIO_KSS_DIR`。MGSDRV 以外のドライバを持っていれば `FM_AUDIO_KSS_DRIVERS=<ディレクトリ>` でそのドライバの曲の試験も流れる: ファイル名は `harness.c` の `driver_files`。展開した kss-drivers があれば `FM_AUDIO_KSS_DRIVER_HEADERS=<ディレクトリ>` で「MGSDRV 以外のドライバのバイトがメモリに無い」試験も流れる)。MGS の曲の PCM は、ネイティブの libkss (パッチ無し) に MGSDRV のバイト (ヘッダを別の道で読んで作ったファイル) を与えた出力と 1 バイトも違わない (ゴールデン `mgs-*`)。ネイティブの ASan+UBSan の fuzz は `scripts/fm-audio/kss-test/native/` (`build.sh`: パッチ済みの上流と、パッチ無しの参照 `ref` を作る):
  ```bash
  scripts/fm-audio/kss-test/native/build.sh ~/f7-work/asan -O1 -g -fsanitize=address,undefined -fno-sanitize=shift-base -fno-omit-frame-pointer
  ASAN_OPTIONS=detect_leaks=0 ~/f7-work/asan/harness fuzz --seed 1101 --count 850 --structured 85 --seeds <KSS の曲> [--drivers <ドライバのディレクトリ>]
  node scripts/fm-audio/kss-test/golden-from-reference.mjs ~/f7-work/plain/ref     # golden-kss.json を作り直す (参照の PCM)
  node scripts/fm-audio/kss-test/sniff-cross.mjs ~/f7-work/plain/harness            # .bgm の判定を libkss と突き合わせる
  ```
- **ほかのドライバを束に入れるとき** (条件が原文で見つかり、利用者が決めたあと): `engines.json` に上流の行 (1 ファイルだけを持つ `vendored` の形・`license_source`・出どころの `provenance` に事実だけ)・`kss/drivers/` にそのヘッダを**そのまま**・`kss/build.sh` の `driver_flags` から該当の旗を外して `build.sh` の sha256 の確かめを足し・`fmEngines.ts` の `KSS_DRIVERS_BUNDLED` の該当の欄を true に・同じ段の試験 (ゴールデン・fuzz・変異)。記録は [fm-music-viewer-f14b-2026-11-15.md](AI/prs/fm-music-viewer-f14b-2026-11-15.md)。

## MDX エンジン (`mdx`、F6)

X68000 の MXDRV の曲 (`.mdx`) と、その PCM (`.pdx`) を鳴らすエンジンです。上流は **mdxmini** (GPL-2.0-only。mistydemeo/mdxmini の固定したコミット) と **Nuked-OPM** (LGPL-2.1-or-later。YM2151 の核)。ドライバ (MXDRV の再実装)・PCM8 のミキサーが mdxmini で、**YM2151 は Nuked-OPM だけ** (mdxmini の YM2151 のエミュレータ `src/ym2151.c` は、MAME から移されたもので持ち主の文が確かめられないので、**ビルドも・ヘッダを読むことも・使うこともしない**: 利用者の判断 2026-11-15)。記録は [fm-music-viewer-f6-2026-11-15.md](AI/prs/fm-music-viewer-f6-2026-11-15.md)。

- **別の WASM (`mdx.wasm`)**。98fmplayer と上流が別で、共有するソースもない (`shared_dirs` なし)。ライセンスが GPL を含むので、PMD・FMP の WASM とは束ねない。**WASM の全体は GPL-2.0-only として表示**する (LGPL-2.1 の Nuked-OPM は GPL に載せられる)。
- **出どころの表示**は上流 `mdxmini` の `provenance` (`provenance_engines: ["mdx"]`)。事実だけ: mdxmini の COPYING と `mdxmini.txt` は GPL-2・mdxplay 由来のソースの先頭は GPL (版 2 かそれ以降)・MXDRV の原作者は AUTHORS が milk.K・K.MAEKAWA・Missy.M と述べ、**MXDRV そのものの配布条件は mdxmini の文書に無い**・mdxmini の YM2151 のエミュレータ (`src/ym2151.c`・`ym2151.h`) は AUTHORS によれば MAME から移した Jarek Burczynski 氏のもので、**ライセンス文が無く、元の配布条件は確かめられなかった**ので、この WASM は使わない。**ソースの束に入る mdxmini の tarball は、`src/ym2151.c` を除いたもの** (M6、2026-11-21。`engines.json` の `mdxmini` の `trimmed`: 元の tarball の sha256・除いたファイル・理由。`sha256` は除いた tarball のもの。`fetch` は元を取って、`trim_tarball` で同じバイトの除いた tarball を作る: メンバーの順序・名前・内容・コミットの pax ヘッダはそのまま、gzip は名前なし・時刻 0)。ヘッダ `src/ym2151.h` は残す。WASM は `ym2151.c` をビルドしない (`mdx/build.sh` の一覧に無い)・除いた tarball で作り直した `mdx.wasm`・`mdx.mjs` は、前の束と 1 バイトも違わない。許諾の主張はしません。作者には連絡していません。`engines.json` の行の `copyright_in_license: false` は、GPL・LGPL の文には持ち主の行が無く (FSF の行は文そのもの)、持ち主はソースにあるので、`copyright` にソースにある書き方をそのまま書く印です (`check_engines` は、印の無い行には「著作権の行がライセンス文にある」ことを求める)。
- **YM2151 の核は Nuked-OPM の 1 つだけ** (選ぶ口は無い)。62500 Hz (4 MHz の YM2151 の自然な出力。Nuked-OPM はこれしか作らない) なので、エンジンの標本化周波数は **62500 Hz** (再標本化なし)。`opm_glue.c` が mdxmini のドライバが YM2151 を呼ぶ名前 (`YM2151Init` `YM2151WriteReg` `YM2151UpdateOne` ほか 5 つ) に Nuked-OPM で答える。ドライバのうち `ym2151.h` を読んでいた 2 つのファイル (`mdx2151.c`・`pcm8.c`) は、パッチで `opm_glue.h` (16 ビットの標本の型と 5 つの呼び出しの宣言。自前) を読む形にした。Nuked-OPM は 1 つの書き込みにチップの時間 (32 クロックの busy) を使い、その間にできた音を待ち行列に取って次の呼び出しが先に使う (`opm_nuked.c`。PMD の ymfm の核と同じ考え)。**速さ**: WASM で実時間の約 4 倍 (Node。実ブラウザは `scripts/fm-audio/mdx-test/browser-speed.mjs` で測る。記録を見る)。
- **比較 (記録のみ)**: 以前、mdxmini 自前の核との比較を 45 場面で行った (42 場面でレベル差 0.3 dB 以内・相関 0.95 以上)。その核を外したので、比べる道具 (`opm-compare/`) は**測定のためだけ**に残してある: `native/build.sh opm-compare` が、固定した tarball の展開先 (キャッシュ) の `ym2151.c` をその道具にだけ入れる (リポジトリにも束にもエンジンにも入らない)。
- **API** は PMD のエンジンと同じ形で `fm98_mdx_*` (`load` `unload` `pcm_name` `pcm_status` `load_pcm` `render` `skip` `set_mask` `measure` `text` `tone_count` `tone` `state`)。付属ファイルはスロット 0 = PDX だけ。**状態の並びは MDX 専用** (`fm98_layout` が数を言う。ページの読み手は `mdxState.ts`): 16 語のヘッダ + 16 トラック × 16 語 (FM 8 + PCM 8) + FM 8 チャンネルの音色の記録 (PMD と同じ 44 語。最後の 1 語に DT2・AMS・PMS・「曲の音色」の印)。トラックの音は、FM が搬送波のエンベロープと TL から見積もった値 (Nuked-OPM はミックスしか出さない)・PCM は PCM8 のチャンネルのピーク。**ループ数**は、まだ続いているトラック (終わったもの・同期待ちのものを除く) の `infinite_loop_times` の最小 (ドライバのフェードアウトの数え方)。曲が終わる (全トラックが終わる・`$FO` のフェードが 0 になる) と 255 を返し、ページが曲を終える (FMP と同じ)。
- **曲の読み方** (mdxmini の `mdxfile.c`): 曲名 (Shift_JIS) の後ろに `0D 0A 1A`、PDX の名前と `0`、その次から (`base`) 声の場所 (16 ビット・big endian・`base` から)・トラックの場所 (9 本。先頭のトラックが `0xE8` なら PCM8 のモードで 16 本)、トラックのデータ、声 (1 つ 27 バイト: 番号・FL/CON・スロットのマスク・DT1/MUL・TL・KS/AR・AME/D1R・DT2/D2R・SL/RR を 4 つずつ)。**声のデータは声の場所からファイルの終わりまで**。MDX の音符の番号 0 は**ニ♯**に鳴る (測った: オクターブ 4 の 7 番目 = 54 が A4・440 Hz)。FMDSP の音名は `note + 3` 半音 (C0 から) で書く。
- **PDX**: PDX の名前は曲が書いたまま (`.pdx` は付けても付けなくてもよい)。エンジンは**拡張子を除いて**返し、ページが `PDX` の拡張子で `relative` の API へ頼む (`companions.ts` の綴りの試し方は PMD の付属ファイルと同じ: 書かれたまま・大文字・小文字・曲自身の名前)。見つからないときの表示も同じ。PDX は 96 個の音色 × 最大 16 バンク (768 バイトの表が並ぶ)。
- **パッチ `mdxmini-safety.patch`** (`src/` だけ): ファイルを読むのをやめ (曲は `mdx_open_memory`・PDX は `mdx_set_pdx`)、**曲・PDX の中身を信用しない**: 曲の終わりを越える読み・オフセットの検め・ループの深さの表を越える書き込み・同期のトラック番号 (255 まで)・1 tick に 1 トラックが走れるコマンドの上限 (4096。時間を使わないループで固まらない)・ソフト LFO の周期 0 か 1 での割り算 (WASM の trap)・PDX の音色が全部ファイルの中にあること・複号した ADPCM の合計の上限 (6 MiB。重なる音色で 1536 倍にできる)・ミキサーが 1024 サンプルのバッファに tick 全体 (最大 4000) を書いていたのを 1024 ずつに。ミキサーの**「終わった音色の最後の標本を呼び出しの終わりまで鳴らし続ける」**は、呼び出しの大きさで音が変わる不具合で、終わった後は無音にしました (参照の実装の側にも同じ 2 行を当てる: `reference-mixer.patch`)。
- **ラッパーの作業量の許し**: 基本 65536 + 1 フレームあたり **32** コマンド (FMP は 8)。16 トラックが毎 tick 4 コマンドずつ走って 1 フレームあたり 4 の見積りで、許しはその 8 倍。1 tick の 4096 × 16 トラックを毎 tick 使い続ける曲は、これが打ち切る (`FM98_ERR_STALLED`)。
- **曲の長さ** (`fm98_mdx_measure`): 曲の写しからもう 1 つのドライバ (`mdx_open_memory` の silent: チップも PCM も無し) を作り、tick だけ回す。再生中の曲には触れない。長さは、再生が数える標本の数と同じ (tick ごとに `標本化周波数 × 微秒 / 10^6` を整数で切り捨て: ライブラリの `mdx_calc_sample` の数え方)。
- **ミュート**: FM はトラックのキーを入れない (鳴っているものはキーオフ・聞こえるようになったら次の tick で入れ直す)。チャンネルごとの出力が無いので、リリースの尾が残る。PCM はミキサーがそのチャンネルを足さない。
- **ページ**: 行は `fmEngines.ts` の `mdx` (共有の拡張子 `mdx` と `sniff`: `mdxSniff.ts`。`.mdx` は Markdown + JSX でもある。テキストに `0x00` `0x1a` は出ない)・`mdxView.ts`・`mdxState.ts`・`mdxCore.ts`・`engines/mdx.worker.ts`・`mdxRuntime.ts`。`.pdx` は付属ファイルで、claim しない。音色は VOPM の形のコピーに DT2・AMS・PMS が入る (`fmView.ts` の `FmOperator.dt2`・`FmFourOpTone.ams/pms`)。画面 (F2c) は変えていません。
- **試験**: `node --test scripts/fm-audio/mdx-test/mdx-engine.test.mjs` (別のビルドは `FM_AUDIO_MDX_DIR`)。ゴールデンは `golden-mdx.json`。**ゴールデンは、固定したままの mdxmini のドライバとミキサー (+ `reference-mixer.patch` の 2 行) に同じ Nuked-OPM をつないだネイティブのビルドの PCM と 1 バイトも違いません** (`scripts/tests/test_fm_audio_mdx.py` が、ネイティブの参照・パッチ済みのハーネス (呼び出しの大きさ 4096・1000・16384)・WASM の 3 つを突き合わせる)。チップの音は、同じ書き込みの列を Nuked-OPM だけに流したもの (`native/` の `trace` と `opm-compare/opm-tool.c`) と 1 バイトも違いません。ネイティブの ASan+UBSan の fuzz は `scripts/fm-audio/mdx-test/native/` (構造を持つ曲と PDX を作る):
  ```bash
  ~/claude-heavy.sh -- scripts/fm-audio/mdx-test/native/build.sh harness ~/f6-work/mdx-asan -fsanitize=address,undefined -fno-sanitize=shift-base -fno-omit-frame-pointer -g -O1
  ASAN_OPTIONS=detect_leaks=1 UBSAN_OPTIONS=print_stacktrace=1 ~/f6-work/mdx-asan fuzz --seed 101 --count 1000 --structured 100
  ```

## SysEx の音色エンジン (`syx`、F14a)

`.syx` に入った Yamaha の FM シンセサイザーの音色 (DX7 の 6 オペレータ・DX21/DX100/TX81Z/DX11 の 4 オペレータ) を、画面の鍵盤のノートで鳴らすエンジンです。**曲が無い**ので、プレイヤーの骨組み (Worker・Worklet・`PlaybackAnchor`) は曲と同じに使い、渡すものが「バンク + 鍵」になります。上流は **msfa (Apache-2.0)** と **ymfm の OPZ (BSD-3-Clause)**、それに**表 1 つ (`kLowTl`: TX81Z の出力レベル 0〜19 の TL・20 要素) だけを取った vgm2syx (MIT)**。記録は [fm-music-viewer-f14a-2026-11-15.md](AI/prs/fm-music-viewer-f14a-2026-11-15.md)。

- **別の WASM (`syx.wasm`・約 35 KB)** に 2 つの合成器が入り、ページがどちらかを `fm98_syx_start(kind)` で選びます (Worker が 2 本: `syxDx7.worker.ts`・`syxTx81z.worker.ts`。オーディオコンテキストはエンジンの `ready` が言うサンプルレートで 1 つ作るので、レートの違う 2 つは別の Worker)。DX7 は **44,100 Hz** (msfa のエンベロープは 64 サンプルごとに決まった量だけ進むので、msfa の既定のレートでないと時間が合わない。DX7 実機の 49,096 Hz ではない)、4 オペレータは OPZ の **55,930 Hz** (3.579545 MHz の 1/64)。
- **msfa は 10 モジュールだけ** (`dx7note` `env` `exp2` `fm_core` `fm_op_kernel` `freqlut` `lfo` `patch` `pitchenv` `sin`)。msfa の `SynthUnit` (MIDI の扱い)・フィルタ・Android とデスクトップの組み込み・音の出力は使わず、**ノートの割り当ては `wrapper.cpp` の自前** (msfa の `synth_unit.cc` と同じ 16 音の巡回。17 音目は鳴らさない)。**パッチ `msfa-safety.patch`** は `freqlut.cc` の 1 か所: 高い音 (127 番・周波数比 31・ピッチ EG を最大) で `y >> (20 - hibits)` の移動量が負になる (言語が未定義にしている) のを、0 と 31 に切る。ネイティブの UBSan の fuzz が、パッチ無しの上流で必ず当てる (下)。msfa が自分で組み立てる表 (`sin` `exp2` `freqlut`) は `-fwrapv` を付けて、32 ビットの符号つきの足し算が回り込むことを言語どおりにしてある。
- **4 オペレータは ymfm の OPZ (YM2414)**。ymfm の `ymfm_host.cpp` (F2e-3、OPNA 専用) は使わず、`wrapper.cpp` が OPZ を直接呼ぶ (レジスタは ymfm の `ymfm_opz.h` の地図どおり: 波形・EG シフト・固定周波数は隠しレジスタ (0x40 の最上位ビット・0xC0 のビット 5) に書く)。**ymfm の OPZ は ymfm 自身が「固定周波数・fine・EG shift・rev は仕組みが分からない」と書いている**ので、これらの音は近似。キーベロシティ感度・LFO の遅れ・EG バイアス感度は OPZ にレジスタが無く、**ベロシティはオペレータごとの TL の減衰で近似** (`(127 - v) * KVS >> 4`)、遅れと EG バイアスは使わない。DX21 と DX100 の VMEM は TX81Z のものとして読む (その配置の資料は見つからなかった)。
- **API** は `fm98_syx_*` (`layout` `alloc` `free` `start` `set_voice` `note_on` `note_off` `all_off` `render` `state`)。**音色は 128 バイト** (バルクダンプの 1 音色そのまま) で渡し、モジュールが**バイトの最上位ビット (SysEx のデータは 7 ビット)・表の添字や移動量になる欄の範囲 (アルゴリズム 0〜31・フィードバック 0〜7・デチューン 0〜14・LFO の波形 0〜5 ほか)** を検めて、外れたものは `-5` / `-3` で断る (断った音色は前の音色を置き換えない)。DX7 の詰め形で使われないビットは、`UnpackPatch` が欄にそのまま取るので、検めの前にマスクで落とす。`fm98_free` は `fm98_alloc` が出した 16 個のうちのものだけを返し、ほかは断る。**状態は 8 語**: ループ回数 (鍵盤には無い: 常に 0)・鍵を押している 128 ビット (4 語)・押している数・左右のピーク (読むと 0 に戻る)。
- **ページの側**: `syxSniff.ts` (`F0 43 0n` の **`n` は任意**・上位 4 ビットは 0・形式 `09`・`00`・`04`)・`syxParse.ts` (メッセージの列・長さ・チェックサム・上限 64 メッセージ・2,048 音色・256 KiB)・`syxVoice.ts` (音色の読み。範囲を外れた欄は端に寄せて警告・使わないビットは落とす)・`syxCore.ts` (Worker のコア。ブロック 1,024 フレーム・先読み 0.1 秒: 鍵を押してから聞こえるまでを短く)・`FmVoiceViewer.tsx` (音色の一覧・オペレータの表・アルゴリズム・鍵盤: ポインタと、鍵にフォーカスがあるときの Enter・Space)。レジストリの行は `syx-dx7` と `syx-tx81z` (どちらも共有の拡張子 `syx` を sniff で取る)。`FmEngineView.voiceBank` を持つ行は、曲の画面 (`FmMusicViewer`) でなく音色の画面になる (`FmMusicSource` が分ける)。プレイヤーには `FmPlayer.input(...)` と `WorkerRequest` の `input` を足した (鍵と音色の選択。ほかのエンジンは無視する)。
- **サーバー**: `media_types::SHARED` に `syx` の行 (`song_text::looks_like_syx`: ページの sniff と同じ検め)。種類は `Kind::Song`。音色名は `song_text::syx_voice_names` が取り (先頭のメッセージの 10 文字ずつ・読むのは先頭 4,104 バイトまで)、`song_tags` がメモの行 (1 音色 1 行・空の名前は落とす) にして、メタデータと索引に出す。サムネイルは作らない。
- **試験**: `node --test scripts/fm-audio/syx-test/syx-engine.test.mjs` (39 件: WASM の PCM がネイティブのビルドの PCM と 1 バイトも違わない (`golden-syx.json`)・音の高さ・鍵・状態・断る呼び出し)。ネイティブの ASan+UBSan の fuzz は `scripts/fm-audio/syx-test/native/`:

  ```
  scripts/fm-audio/syx-test/native/build.sh ~/f14a-work/asan -O1 -g -fsanitize=address,undefined -fno-sanitize=shift-base -fno-sanitize-recover=undefined
  ~/f14a-work/asan/harness fuzz <0 (DX7) か 1 (OPZ)> <種> 900 structured
  FM_AUDIO_SYX_UNPATCHED=1 scripts/fm-audio/syx-test/native/build.sh ~/f14a-work/asan-unpatched ...   # パッチ無しの msfa: UBSan が freqlut.cc の移動量を指す
  node scripts/fm-audio/syx-test/golden-from-native.mjs ~/f14a-work/nat/harness   # golden-syx.json を作り直す (ネイティブの PCM)
  ```

  ページの側は `FmMusic/__tests__/` の `syxSniff` `syxParse` (構造を意識した fuzz) `syxCore` (本物の WASM) `FmVoiceViewer` `syxSource` `fmVoicesLocales`。実ブラウザは `source-probe.mjs` の節 `syx` (`--only syx`)。**耳では聞いていない** (F13)。

## Furnace エンジン (`furnace`、F10)

`.fur` (Furnace) と `.dmf` (DefleMask) の曲を、**Furnace 自身のエンジン (`DivEngine`)** で鳴らす別の WASM (`furnace.wasm`)。チップの核も曲の読み込みもプレイヤーも上流のもの。ラッパー (`apps/fm-audio/furnace/wrapper.cpp`) が足すのは、曲を 1 つメインスレッドで読むこと・`nextBuf` で PCM を出すこと・画面の状態 (チャンネルごとのレベルと鍵と楽器)・曲の長さとループ (`DivSubSong::ts`) ・信用しない入力の上限だけ。API は GME と同じ形 (`fmfur_*`)。

- **pthread 無し**: 本体のページは cross-origin isolated でないので、SharedArrayBuffer の WASM は使えない。エンジンは起動時にログのファイルのスレッドを作る (`DivEngine::preInit` の `startLogFile`) ので、`apps/fm-audio/patches/furnace-wasm.patch` がそれと設定ファイルの書き込みを WASM では行わない (2 か所)。そのほかの `std::thread` はビューアが呼ばない道 (音声の書き出し・サンプルのファイルのプレイヤー・ROM の書き出し・描画の作業プール = 既定でスレッド 0) にあり、`scripts/tests/test_fm_audio_furnace.py` が固定した tarball の中の生成の場所を数えて、増えたら気づく。
- **ビルド**: `emcmake cmake` の GUI なし (`BUILD_GUI=OFF`) の設定でエンジンの全ソースをコンパイルし、`main.cpp` と CLI を除いたオブジェクトをラッパーとリンクする。C++ 例外 (WebAssembly 例外・`-fwasm-exceptions`) と RTTI が要る (ローダーが例外で終わりを知らせる)。スタックは 8 MiB (既定の 256 KiB では曲の読み込みで落ちる)。tarball の submodule の 4 つ (fmt・adpcm・json・YM2414-LLE) は別の上流の行。**`.wasm` は約 3.5 MB (gzip でおよそ 1.2 MB)**。
- **信用しない曲**: エンジンは `.fur` `.dmf` のほか、トラッカーの形式 (MOD・IT・S3M・XM・FC・MIDI ほか) を読む。ラッパーは先頭 16 バイトの印 (zlib なら 1 つ開けたもの) を見て、`.fur` と `.dmf` 以外は断る。エンジンが投げる例外は C++ の `try` で受けて戻り値にする (出さないと WebAssembly の例外が JS に出る)。fuzz は構造を持たせた壊し方 (展開した曲の欄を端の値で書き換える・切る・複写する・戻す) 4 つの種 × 900 件。
- **PCM の正しさ**: 同じソースのネイティブ (`scripts/fm-audio/furnace-test/native/build.sh`) の CLI の `-output` の WAV と、WASM の PCM を `compare-native.mjs` で比べる (`reference.sh`): 3 つの曲の 3 秒 (132,300 フレーム) で、Genesis の `.fur` と `.dmf` は **1 サンプルも違わず**、Genesis と NES の曲は 264,600 サンプルのうち 132 が **1 だけ**違う。
- **曲の長さとループ**: 長さと、ループの始めの時刻は、エンジンが曲を読むときに出す `DivSubSong::ts` から。ループの回数は、曲の位置 (オーダーと行) が戻るのを数える (Furnace のループの数は書き出しのためのもので、再生にはない)。`measure` は 1 パスの長さ + (ループ - 1) × ループの本体。30 分を超えない。
- 状態の並びは GME と同じ形 (ヘッダ 16 語・チャンネル 8 語ずつ 64 本)。マスクは 64 ビット (低い 32 は `opna`、高い 32 は `ppz8`)。メーターは「ノートが鳴っているチャンネルの音量」で、実際の音の大きさではない。
- 詳しくは [fm-music-viewer-f10-2026-11-20.md](AI/prs/fm-music-viewer-f10-2026-11-20.md)。

## 音色ファイルのビューア (`.opm` `.tfi` `.dmp` `.y12`、F11)

エンジンを持たず、鳴らさず、表示だけをする (`FmVoiceFileViewer.tsx`・`voiceFileParse.ts`)。オペレータごとの表 (AR D1R D2R RR D1L TL KS MUL DT と、あれば DT2・SSG-EG)・アルゴリズムの図 (OP1〜OP4 として並べられるとき)・オペレータごとのエンベロープの略図を出す。**試聴はしない**: `syx.wasm` が受けるのは DX7 と TX81Z の音色だけで、OPN の SSG-EG や OPM の DT2 を載せるにはラッパー・ゴールデン・fuzz をやり直すことになる。

4 つとも中に印が無く、名前は他のファイルと共有する (`.dmp` は Windows のメモリダンプでもある)。ページの `voiceFileSniff.ts` とサーバーの `song_text.rs` (`looks_like_dmp` ほか 3 つ) が、**形式の長さと全欄の範囲**で見分け (`.tfi` は 42 バイト・`.y12` は 128・`.dmp` は 50 か 51・`.opm` は `@:` `CH:` `M1:` `C1:` `M2:` `C2:` の行)、同じ例を両方の試験が持つ。詳しくは [fm-music-viewer-f11-2026-11-20.md](AI/prs/fm-music-viewer-f11-2026-11-20.md)。

## MUCOM88 の MML (`muc`、F14c)

MUCOM88 の MML のテキスト (`.muc`) を、**自前のコンパイラとシーケンサ**で YM2608 のレジスタ書き込みの列にして、ymfm の YM2608 で鳴らします。**音は原本 (MUCOM88 のドライバ) と違う近似です**: クォンタイズ・ソフト LFO・SSG の包絡の刻み・音量表・音高の基準の数値は MML リファレンスに書かれていないので、自分で決めた値です (**SSG のプリセット 16 本とリバーブの式は、リファレンスの表・式の数値をそのまま使いました**。値ごとの表は記録)。`.mub` (コンパイル済み) は対象外 (claim しない)。記録は [fm-music-viewer-f14c-2026-11-15.md](AI/prs/fm-music-viewer-f14c-2026-11-15.md)、方針は [fm-compat-preview-2026-11-15.md](AI/plan/done/fm-compat-preview-2026-11-15.md) (利用者の決め)。

- **文法の出どころ**: Open MUCOM88 の wiki の「MML リファレンス」と「MUCOM88 Windows について」の文法の説明を読んで、構文を事実として取りました。**Open MUCOM88・mucomDotNET・MucomWeb.Play・mml2vgm のコードは、見ていません・写していません** (CC BY-NC-SA の原本のコードは使わない)。リファレンスのページ自体の権利は確かめられていません。表示 (`engines.json` の `muc` の行の `provenance`、`notices.json`・`THIRD_PARTY_NOTICES.txt`) は事実だけで、許諾を主張しません。作者には連絡していません。
- **WASM はチップだけ** (`muc.wasm`・約 37 KB)。上流は ymfm だけ (BSD-3-Clause)、`apps/fm-audio/common/ymfm_host.cpp` を PMD・FMP と共有 (`shared_dirs: ["common"]`)。`wrapper.cpp` は何も確保せず (ADPCM-B のメモリ・リズム ROM のイメージ・PCM のブロックは静的)、ページに取らせるポインタも無い (`fm98_muc_*`: `reset` `write` `render` `set_rom` `set_mask` `set_untimed` `level` ほか)。ホストの時計をそのまま使う (書き込みは 24 単位の busy)。リズムは**代替サンプルのイメージ (CC0)** (PMD・FMP と同じ口。ROM を渡さなければ無音)。ADPCM (K パート) は鳴らさない (`#pcm` のファイルの形式がリファレンスに無い)。
- **コンパイラとシーケンサは TypeScript** (Worker の中): `mucText.ts` (文字コード・行・`sniff`) → `mucCompile.ts` (タグ・音色の定義・マクロ・パートの命令列) → `mucPlayer.ts` (1 tick = 1 クロック = タイマー B の 1 周期 = `16 * (256 - t)` フレーム。レジスタ書き込み) → `mucCore.ts` (`FmEngineCore`: ページの時計はレンダーしたフレーム数で、tick の書き込みはそのフレームで行う)。`measure` はチップ無しで同じシーケンサを回す。
- **状態の並びは PMD と同じ** (`MUC_LAYOUT`): 画面は PMD の `decodePmdFrame` をそのまま使う (`mucView.ts`)。曲のテキストは UTF-8 (`info.text`: 0 題・1 作曲者・2 作者・3 コメント・4 以降 = コンパイラが言ったこと 1 件 1 行 `種類 TAB 行 TAB 桁 TAB コード TAB 引数`)。曲のヘッダの題の下に**常時 1 行** (`FmSongText.caveat`: 近似であること・未対応とエラーの件数)。メモの先頭は「これは近似」の文で、続けて各メッセージ (行・桁つき。未対応は「このコマンドは未対応」)。`.muc` は先頭 64 KiB で割り当て、ソースも同じ頭で判定する (256 KiB を超えるものは `size`)。
- **`.muc` は共有の拡張子**: `sniff` は厳しく、既知のタグ行 + MML のパート行 1 本、または MML のパート行 3 本以上 (`mucText.ts` の `looksLikeMuc`・サーバーの `song_text::looks_like_muc` と同じ判定)。通らなければ今のテキスト表示。サーバー側 (F12) は `SHARED` の行と、`#title` `#composer` `#author` `#comment` からの曲名などの取り出し (`song_text::muc_lines`・`song_tags`)。**タグの規則は TS (`readTags`) とサーバーで 1 つ**: 行頭の `#名前` はどこにあってもタグ・各名前の最初の 1 本が決まり (空でも)・コメントは最初の `#comment` だけ。sniff とタグは同じコーパス (`sniff-corpus.tsv`・`tags-corpus.tsv`) で TS と Rust が同じ答え。
- **信用しない入力**: ファイルは 256 KiB まで・20000 行・1 行 8192 まで。マクロは深さ 16・1 パート 262144 文字・全体 1 MiB (呼び出し 1 回も 1 文字の数)・開きっぱなしの `{` が読む量は全体で 1 MiB。`[ ]` は深さ 16・回数 1〜255。1 パートの命令は 15 万・全体 60 万。シーケンサは 1 tick に 1 パートが 20000 命令・曲全体で `100000 + 256 * tick` 命令・1 tick に 512 回の書き込みまで。長さが 0 の周回 (`L` の後ろに音符も休符も無い) は終わる。許しを超えると、そのパート (曲全体なら全部) が打ち切られる (状態の旗 64)。文字コードは UTF-8 でなければ Shift_JIS (混在のコメントは文字化けするだけ)、制御文字は空白にして言う。エラーは行・桁つきで、診断は 200 件まで。
- **試験**: `apps/frontend-web/src/components/FileExplorer/Viewers/Audio/FmMusic/__tests__/` の `mucCompile`・`mucPlayer`・`mucEngine` (本物の WASM)・`mucGolden` (書き込みの列と PCM のゴールデン `scripts/fm-audio/muc-test/golden-muc.json`)・`mucFuzz` (構造を意識した fuzz)・`mucView`。曲は `scripts/fm-audio/muc-test/songs/` (自作・CC0)。ゴールデンの更新は `UPDATE_MUC_GOLDEN=1`。参照の実装が無いので、PCM は「ページのコアが作るもの」と「ymfm 自身に同じ書き込みを同じフレームで流したもの」が 1 バイトも違わないことで固める。`scripts/tests/test_fm_audio_muc.py` が `engines.json` の行・出どころの表示・ラッパー・ビルドを見る。実ブラウザは `node scripts/fm-audio/source-probe.mjs --only muc`。

## GME エンジン (`gme`、F8)

ファミコン (`.nsf` `.nsfe`)・PC エンジン (`.hes`)・スーパーファミコン (`.spc`)・ゲームボーイ (`.gbs`)・ZX Spectrum と Amstrad CPC (`.ay`)・Atari (`.sap`) の曲を鳴らすエンジンです。上流は Game_Music_Emu (libgme。固定したコミットは `engines.json`。LGPL-2.1-or-later、拡張音源 VRC7 の `ext/emu2413` が MIT)。記録は [fm-music-viewer-f8-2026-11-15.md](AI/prs/fm-music-viewer-f8-2026-11-15.md)。

- **別の WASM (`gme.wasm`)**。PMD・FMP の 98fmplayer とは上流もライセンスも違うので、混ぜません。VGM・GYM・KSS は libgme にもありますが**含めません** (別のエンジンの段: libvgm・libkss)。ビルドするのは 7 つの形式の分だけ (`gme/build.sh` の一覧)。`GME_TYPE_LIST` で形式の表を 7 つに絞り (上流のチェックイン済みの `gme_types.h` は全部を挙げる)、YM2612・YM2413 のエミュレータは入りません。フラグは libgme の CMake のもの (`-fwrapv`・リトルエンディアン・RTTI と例外なし)、`-DNDEBUG`。
- **ラッパー** (`gme/wrapper.cpp`): `fmgme_*` の API。`load(ptr, len, track)` が先頭 4 バイトで形式を決め (`gme_identify_header`)、曲番号を始め、**長さは自分で決めます**: 曲に長さ (NSFE の time・SPC の秒・AY のフレーム数) があればそれ、無ければ**ループ 1 回につき 75 秒** (libgme 自身の既定 150 秒 = 2 ループ)。30 分を超えない (`MAX_PLAY_MS`)。終わりの 3 秒は libgme の `set_fade` で小さくする (フェードは呼び出しの大きさに揃って段が付くので、フェードの区間は呼び出しの大きさで 1 バイトずつは一致しません)。7 つの形式のどれも**ループの長さを持たない** (libgme が持つのは `.m3u` から読んだものだけで、ビューアは `.m3u` を読まない) ので、ループは「長さの無い曲の 1 パス 75 秒」だけです。`measure` は走査せず、ヘッダの数から計算します (`maxTicks` は検めるだけ)。
- **音と状態**: 古典的なエミュレータ (AY・GBS・HES・NSF・NSFE・SAP) は声ごとに自分の `Blip_Buffer` 3 つ (中央・左・右) へ書くので、`Voice_Buffer` (`Multi_Buffer` を継いだもの) がそれを**声ごとに持ち**、`Stereo_Buffer` の `mix_stereo` と同じやり方で足します (声の積分器の和を取ってから 16 ビットへ)。声ごとのピークがメーターの値、声ごとの波形 (呼び出しの間) の「中央を上へ抜ける回数」から音の高さ (半音: C0 から) を出します (ノイズ・DMC は鍵なし)。SPC は `Snes_Spc` が自分の DSP で混ぜるので、**DSP のレジスタ (128 バイト)** を 512 フレームごとに読んで、声ごとに ENVX・OUTX・音量でメーター、ピッチ・SRCN・音量を出します (SPC の鍵は pitch の `0x1000` を C4 とした見かけの値)。状態は 304 語 (`fmgme_layout`)。SPC の 64 KiB の RAM は `fmgme_spc_ram` で読めます (画面は使いません)。
- **音色の表は無い**: これらのチップに FM の音色は無く (矩形波・三角波・ノイズ・サンプル)、曲のファイルにも音色の表がありません。画面は音色のパネルに「音色の表がありません」と出し (`FmTonePanel` の `wave` 群)、チャンネルの表・メーター・鍵盤を出します。声は**最大 32** (全部の拡張音源を持つ NSF が 29)。名前は libgme の `voice_names` (`Square 1`・`Triangle`・`DSP 3` …) をエンジンのテキストの 16 行目から返し、`FmEngineView.channelLabels` が画面の名前にします。声は鳴らしてから一覧に出ます (`optional`)。
- **曲番号**: NSF・NSFE・HES・AY・SAP・GBS は 1 つのファイルに複数の曲を持ちます。`load` の `track` (0 から) で選び、`FmSongInfo.tracks` が個数と今の番号を返します。画面は送りの帯にトラックの ‹ › を出します (1 つしかない曲では出ない)。曲を替えると読み込み直しで、シークの巻き戻しは同じトラックを読み直します。**NSF の「最初の曲」の指定 (`first_track`) は使いません** (libgme が使わない。0 から)。
- **付属ファイルは無い** (`.m3u` を読まない)・リズム ROM も核の選びも無い。
- **拡張子**: 7 つとも専有 (`sniff` なし。ヘッダはエンジンが見る)。`.gbs` は Game Boy Sound、ゲームボーイの ROM は `.gb`/`.gbc` で、エミュレータの表 (`ROM_SYSTEMS`) は `gb`・`gbc` だけ (`fmEngines.test.ts` が見張る)。
- **信用しない入力**: 曲のバイト列は libgme のエミュレータ (6502・Z80・SM83・HuC6280・SPC700) に走らせる**他人のプログラム**です。(1) ラッパーの検め: ポインタは `fmgme_alloc` のバッファの中だけ・曲は 4 MiB まで・1 回の `render` は 8192 フレーム・`skip` は 5 秒・長さは 30 分まで。(2) パッチ `gme-safety.patch` (fuzz が見つけた穴): NSF の声の型の表が 16 個で、全部の拡張音源を持つ曲 (29 の声) が範囲の外を読む・NSFE の NEND が DATA なしで通り、読み込んでいない NSF のエミュレータが走る・AY の `get_data` の検めが `uint32_t` の引き算で回り込む (ファイルが表より小さいと何でも通る)・AY のデータブロックの指す先が 0 のときの `memcpy`・AY のレジスタの番号が未初期化・HES と GBS の `pc` が 16 ビットを越えて `code_map` の範囲の外へ・NSF の `pal_only` が未初期化。(3) `gme-spc-state.patch`: SPC の DSP とエミュレータを読むための 3 つの読み取りの関数だけ (動作は変えない)。
- **試験**: `node --test scripts/fm-audio/gme-test/gme-engine.test.mjs` (別のビルドは `FM_AUDIO_GME_DIR`)。ゴールデン `golden-gme.json` は 7 つの形式の曲 (`fixtures/`: 自作の小さなファイルで、`native/harness seeds` が作る) の 1 秒の PCM の sha256。**参照は libgme 自身の経路** (`gme_open_data` と `gme_play`・libgme の `Effects_Buffer`): `reference.sh` が各曲 (と上流の tarball の `test.nsf`) の PCM を作り、AY・GBS・HES・NSF・NSFE・SAP・SPC の自作の曲は**1 バイトも違わず**、実在の多声の曲 (`test.nsf`) は**差が 1 LSB 以内** (声ごとの積分器を別々に丸める差) でした。ネイティブの ASan+UBSan の fuzz:
  ```bash
  ~/claude-heavy.sh -- scripts/fm-audio/gme-test/native/build.sh ~/f8-work/h-asan -fsanitize=address,undefined -fno-sanitize=shift-base -g -O1 -DNDEBUG
  ASAN_OPTIONS=allocator_may_return_null=1:max_allocation_size_mb=512:detect_leaks=0 ~/f8-work/h-asan fuzz --seed 31 --count 1500 [--chaos 100] [--format 1..7]
  ```
  7 つの形式それぞれの**構造を持つ小さな正しいファイル** (`fuzz.inc`: ヘッダ・バンク・チャンク・ブロック・CPU が走るプログラム) を、ヘッダの項目の特別な値・切り詰め・プログラムの乱数・複写・延長で壊します。`--chaos` はプログラムが乱数の割合 (既定 40、100 で全部)。`--format` は 1 NSF・2 NSFE・3 HES・4 SPC・5 GBS・6 AY・7 SAP。
- **ページ**: 行は `fmEngines.ts` の `gme`・`gmeView.ts`・`gmeCore.ts` (`FmEngineCore`)・`gmeState.ts`・`engines/gme.worker.ts`・`gmeRuntime.ts`・`gmeEngineView.ts`。画面 (F2c) に足したのは 3 つだけ: チャンネルの群 `wave` の色、`FmEngineView.channelLabels` (曲が声に付ける名前)、トラックの送り (`FmTransport` の `tracks`・`onTrack`)。

## 記録のエンジン (`vgm`、F5)

VGM・VGZ・S98 (版 1 と 3)・GYM (生と GYMX)・DRO (0.1 と 2.0) を鳴らすエンジンです。これらは**チップへの書き込みの記録**で、曲の形式ではありません。**libvgm は使いません** (ファイルに許諾の表示が無い。経緯は設計の「決め」)。パーサ・プレイヤー・SN76489 と AY-3-8910 のエミュレータは自前で、FM のチップは ymfm (BSD-3-Clause)、DEFLATE の展開は **zlib の `contrib/puff` (`puff.c`・`puff.h`、zlib の許諾) を固定したコミットの tarball のまま**使います (上流 `zlib-puff`)。記録は [fm-music-viewer-f5-2026-11-20.md](AI/prs/fm-music-viewer-f5-2026-11-20.md)。

- **別の WASM (`vgm.wasm`)**。`vgm/`: `song.cpp` (5 つの形式のヘッダとコマンドを、どれも同じ操作の列 `Cursor` にする。ヘッダを読んだあと**全体を 1 回走査**して、長さ・ループ点・データのブロックを決める。読めないファイルはここで断る)、`chips.cpp` (チップ)、`inflate.cpp` (gzip と zlib の入れ物を読んで puff に渡す。展開後の大きさの上限は puff の外、渡す出力バッファの大きさ)、`wrapper.cpp` (`fmvgm_*` の API・プレイヤー・状態)。
- **チップ**: YM2612・YM2151・YM2413・YM2203・YM2608・YM2610/B・YM3812・YM3526・Y8950・YMF262 (ymfm、FM は `generate` した音を線形補間で 44100 Hz へ)、SN76489・AY-3-8910 (自前。チップのクロックで数えた値を出力 1 フレームぶん平均する)。**2 つ目のチップ** (VGM の二重チップ・DRO の二重 OPL2。後者は左右) も鳴ります。YM2608 のリズムは F4 の画像 (ページが `fmvgm_set_rhythm` で渡す)、YM2610 の ADPCM-A と YM2608・Y8950 の ADPCM-B はファイルのデータブロック (VGM の型 0x82・0x83・0x81・0x88)。YM2612 の PCM は型 0 のブロックと `0x8n`・`0xE0`・**DAC ストリーム** (`0x90`〜`0x95`、YM2612 の DAC だけ)。
- **鳴らさないもの**: 上のチップ以外 (Sega PCM・RF5C・PWM・Game Boy・NES・HuC6280・SCC・Pokey・QSound ほか)・T6W28・圧縮されたデータブロック・PCM RAM の書き込み・YM2612 以外への DAC ストリーム。**画面の曲の見出しの注意書き**に、チップの名前と事柄を出します (`vgmView.ts` の `vgmCaveat`、文は `preview.fmMusic.vgm`)。鳴るチップが 1 つも無いファイルは `unsupported` で断ります。
- **長さ**: VGM はヘッダの Loop base・Loop modifier を使い、`ループの前 + ループ × 回数` と、終わりの**1 秒の余韻** (リリースが鳴る)。30 分を超えない (走査がそこで止める)。VGM の音量補正 (ヘッダ 0x7C) は掛けます。曲の前の位置へ戻る (シーク) は読み直して `skip` (音を作って捨てる: チップの状態が進むため)。
- **声**: ファイルにあるチップの声を、FM のチップから順に最大 64 (`optional`: 鳴らしてから一覧に出る)。鍵はレジスタの書き込みから正確に、音の高さはクロックと周波数のレジスタから、メーターは「鍵と音量のレジスタ (FM はキャリアのトータルレベル)」から出した**目安**で、測った音量ではありません。**ミュートは 2 語** (声 0〜31 が `mask.opna`、32〜63 が `mask.ppz8`)。FM は鍵を切る書き込みを自分で入れ、以後のキーオンを落とす (外すとき、鳴っている音は戻らず次のキーオンから)。音色の表は出しません (「音色の表がありません」)。
- **信用しない入力**: (1) ファイル 16 MiB・展開後 24 MiB (爆弾は `ERR_SIZE`: `fixtures/bomb.vgz` が 30 MiB に展開される)・PCM のバンク 8 MiB・ADPCM のメモリ 16 MiB ずつ・チップ 16・FM のチップの出力レートの合計 100 万/秒・PSG のクロックは 8 MHz まで・DAC ストリームは同時に 8 本・レート 192 kHz まで・時間の進まない操作は 100 万まで (超えるファイルは `stalled`)。(2) 全体の走査が**コマンドの長さと範囲を全部検める** (定義の無いコマンドは `format`)。(3) ポインタは `fmvgm_alloc` のバッファの中だけ。
- **試験**: `node --test scripts/fm-audio/vgm-test/vgm-engine.test.mjs` (別のビルドは `FM_AUDIO_VGM_DIR`)。S98 は「S98V3仕様書」、GYM は vgmrips の「GYM File Format」を取り直して突き合わせた (GYMX の `packed_size` は**圧縮した大きさ**。展開後の大きさではない)。実物の VGZ・S98 v1・DRO で鳴ることを確かめた (記録 §4)。ゴールデン `golden-vgm.json` は 17 の曲 (`fixtures/`: `make_fixtures.py` が書き込みから作る) の 1 秒の PCM の sha256 で、**ネイティブのビルド (`native/harness pcm`) の PCM と全部同じ**。参照との比較 `reference.sh` と `reference.py` (YM2612 は ymfm と Nuked-OPN2 の波形の相関 1.0000・SN76489 と AY-3-8910 は emu76489・emu2149 との周波数と音量比)。ネイティブの ASan+UBSan の fuzz:
  ```bash
  ~/claude-heavy.sh -- scripts/fm-audio/vgm-test/native/build.sh ~/f5-work/h -fsanitize=address,undefined -g -O1
  ~/f5-work/h fuzz --seed 31 --count 1500 --seeds scripts/fm-audio/vgm-test/fixtures
  ```
  VGM のヘッダの数・コマンド (ブロック・DAC ストリーム・シーク・二重チップ・予約)・S98 のヘッダとデバイス表と可変長の待ち・GYM と GYMX・DRO のコードの表を、構造を意識して壊します (gzip は本物の deflate の 1 ビット反転・ヘッダのフラグも)。
- **ページ**: 行は `fmEngines.ts` の `vgm`・`vgmView.ts`・`vgmCore.ts`・`vgmState.ts`・`engines/vgm.worker.ts`・`vgmRuntime.ts`・`vgmEngineView.ts`。画面の殻は変えていません (見出しの注意書き `caveat` を使う)。

## リズム音源の代替サンプル (F4)

YM2608 のリズム 6 音 (BD・SD・TOP・HH・TOM・RIM) は、実機では ROM (`ym2608_adpcm_rom.bin`、8192 バイト、ADPCM-A) から鳴ります。**実機の ROM は同梱せず、持ち込みも要求しません。** 代わりに、**自作の波形から作った同じ配置のイメージ** (CC0) を束に入れます。記録 [fm-music-viewer-f4-2026-11-14.md](AI/prs/fm-music-viewer-f4-2026-11-14.md) に、作り方・パラメータ・誤差・試験があります。

| ファイル | 中身 |
| --- | --- |
| `apps/fm-audio/rhythm/synth.py` | 標準ライブラリだけ・整数の計算だけの script。同じ入力から同じバイトを作る (`python3 -I apps/fm-audio/rhythm/synth.py --out <ファイル>`・`--report` で sha256 と往復の誤差)。ファイルを読む呼び出しを持たない (実機の ROM が入り込む道が無い。試験が見張る) |
| `apps/fm-audio/rhythm/ym2608-rhythm-cc0.bin` | できたイメージ (8192 バイト)。束では `samples/ym2608-rhythm-cc0.bin` |
| `apps/fm-audio/licenses/CC0-1.0-rhythm-rom.txt` | CC0 1.0 Universal の原文 |

- **配置**: 1 バイトに ADPCM-A の 4 ビットが 2 つ (上位が先)。BD 0x0000・SD 0x01c0・TOP 0x0440・HH 0x1b80・TOM 0x1d00・RIM 0x1f80 から始まり、次の音の手前で終わる (libopna の `opnadrum.h`・ymfm の `ymfm_opn.cpp` と同じ区間)。エミュレータは BD〜HH を 3 倍、TOM と RIM を 6 倍に伸ばして 55467 Hz にするので、波形は 18489 Hz と 9244 Hz で作る (長さは BD 48 ms・SD 69 ms・TOP 644 ms・HH 41 ms・TOM 138 ms・RIM 28 ms)。
- **束に載せる形は別ファイル**。エンジン (`pmd.wasm`) に埋め込まない。理由: 実機の ROM に差し替える口がどちらも同じ `fm98_set_rhythm_rom` になる・WASM のライセンスに CC0 を混ぜない・FMP (F3) と共有できる。**既定では鳴らしません**: ROM を渡さなければリズムは無音のまま (F2a のゴールデンが変わらない)。ページがこの 8192 バイトを `fm98_set_rhythm_rom(ptr, 8192)` に渡します (`FmPlayer.load` の `options.rhythmRom`)。
- **利用者の ROM** (曲と同じフォルダの `ym2608_adpcm_rom.bin`) は、同じ口に渡して置き換えます。**ちょうど 8192 バイトのときだけ**渡し、それ以外は捨てて既定を使います。エンジンは、サイズが違うもの (`SIZE`)・バッファの外のポインタ (`ARG`)・**全部が同じ 1 バイトのもの** (`FORMAT`。0 で埋めた空のダンプは無音ではなく鋸波になる) を断り、断ったときは前の ROM を残します。ROM の中身は保存せず・ログにも出しません (WASM はファイルにもログにも書けない)。
- **差し替えの試験**: Python `scripts/tests/test_fm_audio_rhythm.py` (波形の作り方・往復・libopna の復号との一致・入り込む道が無いこと・表示と束)、Node `scripts/fm-audio/pmd-test/rhythm-rom.test.mjs` (エンジンが鳴らす 6 音がイメージを復号したものと一致・口が断るもの)。

## FM プレイヤー (ページの側。F2b)

エンジンの WASM を**ブラウザで鳴らす骨組み**です。画面 (F2c) はこの層だけを使います。ソースは `apps/frontend-web/src/components/FileExplorer/Viewers/Audio/FmMusic/`、設計の理由は記録 [fm-music-viewer-f2b-2026-11-14.md](AI/prs/fm-music-viewer-f2b-2026-11-14.md) にあります。

```
ページ ── postMessage ──▶ Worker ── MessageChannel ──▶ AudioWorklet ── node.port ──▶ ページ
                          Worker ◀── 'consumed' ──────  AudioWorklet
```

| ファイル | 役目 |
| --- | --- |
| `engine-protocol.ts` | 3 者の取り決め (型 1 つ)。ブロックの大きさ・先読み・監視の時計の値もここ |
| `engineCore.ts` `pmdCore.ts` | エンジンの契約 (`FmEngineCore`) と、PMD の WASM (`fm98_*`) をその形にするもの。エンジンを足すときは core を 1 つ足す |
| `engineSession.ts` | Worker の中身 (Worker から切り離してある)。小さな単位 (ブロック 1 つ・スキップ 2 秒) ずつ進め、間にメッセージを受ける。先読みは 0.5 秒まで |
| `engines/pmd.worker.ts` | Worker の殻。モジュールを読み、`EngineSession` につなぐ |
| `pcmQueue.ts` `fm.worklet.ts` | AudioWorklet が鳴らす列と、その殻。時計の結び目 (どのフレームをいつ鳴らし始めたか) はここ |
| `fmPlayer.ts` | **画面が使う 1 つのオブジェクト** (`load`・`play`・`pause`・`seek`・`positionSec`・`frameState`・`subscribe`/`getSnapshot`)。`PlaybackAnchor` 1 本・`epoch`・監視の時計 |
| `audioOutput.ts` `clock.ts` `fmRuntime.ts` | `AudioContext` と Worklet・音が出せるかの判定・本物の環境 (Vite の Worker とエンジンの URL) |
| `pmdState.ts` | 状態の語 (`Uint32Array`) をオブジェクトにする (画面の側) |

- **時計は `Viewers/Common/playbackClock.ts` の `PlaybackAnchor` 1 本** (MIDI プレイヤーと共有)。音が出る実行では、Worklet が「このフレームをこの時刻に鳴らし始めた」(`anchor`)・「列が尽きた」(`starved`、`rate: 0` で止める) を返してアンカーを置く。音の出ない実行 (平文 HTTP の dev) は `performance.now()` で同じアンカーを置く。画面は `positionSec()` だけを読む。
- **`AudioContext` はエンジンの周波数で作る** (PMD は 55467 Hz)。ページは再サンプルしない。ブラウザがその周波数で作らなければ (`ctx.sampleRate` が違う) 鳴らさず、音の無い実行に落ちる。
- **`epoch`** は `load` と `seek` ごとに上がる。古い `epoch` のブロック・アンカー・クレジットは、ページ・Worker・Worklet のどこでも捨てる。
- **監視の時計** (`WATCHDOG_MS` = 4 秒、モジュールの起動は 20 秒): Worker は仕事を始めるとき `busy`、何も無くなったとき `idle` を返す。`busy` のまま何も言わないまま限りを過ぎた Worker は、エンジンの中で止まったものとして `terminate` し、`stalled` で `load` を拒む。エンジンが `stalled` (曲が仕事をしすぎた) を返したときも同じ。新しい Worker は次の `load` が作る。
- **音が出ない実行**: `window.isSecureContext` が偽 (平文 HTTP)、`AudioWorklet` が無い、`AudioContext` が作れない、のとき `FmPlayer` は音の無い実行になる (`snapshot.mode === 'silent'`、`silentReason`)。状態 (メーター・鍵盤・音色) はそのまま進む。

### FM プレイヤーの実測 (`scripts/fm-audio/player-probe.mjs`)

```bash
node scripts/fm-audio/player-probe.mjs                 # dev サーバーと本番ビルド (本番の CSP の下) の両方。localhost (音あり) と fm.test (平文 HTTP)
node scripts/fm-audio/player-probe.mjs --only dev --quick
```

作業ツリーには何も書きません (Vite は一時ディレクトリで動き、アプリのソースを `@fm` として読みます)。要るのは、ビルドした束・Node 22・`google-chrome` です。ブラウザの中で `FmPlayer` を画面と同じ使い方で動かし、**Worker が送った全ブロックが、Node で作った参照の PCM (エンジンのゴールデンのハッシュと一致を確かめる) の、そのフレームのものと 1 サンプルも違わないこと**・隙間が無いこと・位置が時計の速さで進むこと・シーク (再生中・一時停止中・前後)・曲の終わり・止まる曲 (`stalled`) と止まる Worker (監視の時計) からの復帰・音の無い実行を確かめます。

## FM 音源ビューア (画面。F2c)

FM プレイヤー (F2b) の上に載る画面です。ソースは同じ `apps/frontend-web/src/components/FileExplorer/Viewers/Audio/FmMusic/`、設計の理由は記録 [fm-music-viewer-f2c-2026-11-14.md](AI/prs/fm-music-viewer-f2c-2026-11-14.md) にあります。レジストリ (`Registry.tsx` の行・`.m` の `sniff`・付属ファイルの取得・曲の隣の `ym2608_adpcm_rom.bin` を引くこと) は F2d で足した (下の「付属ファイルと Registry (F2d)」)。画面は「エンジンの view・曲のバイト列・付属ファイル・ROM」を props で受けます。

| ファイル | 役目 |
| --- | --- |
| `FmMusicViewer.tsx` | ビューア。形式を知らない。`useFmPlayer` でプレイヤーを持ち、ミュート/ソロ・選んだチャンネル・パネルの開閉を持つ。**`player.play()` を呼ぶのは再生ボタンのクリックとキー (Space・K) だけ** |
| `fmView.ts` `pmdView.ts` `pmdEngineView.ts` | エンジンの view (`FmEngineView`): チャンネルの一覧・状態の語から 1 フレーム分の表示を作る・ミュート/ソロからエンジンのマスクを作る・曲の文字と音色。**PMD のことを知っているのは `pmdView.ts` だけ**。レジストリの行 (`fmEngines.ts`) の `load()` が `pmdEngineView.ts` の既定の export を返す |
| `useFmPlayer.ts` | `FmPlayer` を持つフック。ホルダーが最初の購読者でプレイヤーを作り、最後の購読者が去ると `dispose` する。StrictMode の mount・unmount・mount でも、`dispose` 後のプレイヤーを使わない (2 回目は作り直す) |
| `FmChannelStage.tsx` | チャンネルの一覧。左は DOM のボタン (ミュート・ソロ・名前)、右は 1 枚の canvas (メーター・鍵盤・数値)。canvas は `requestAnimationFrame` で、プレイヤーの位置のブロックの状態から描く (React の再描画では描かない) |
| `fmDraw.ts` `fmMeter.ts` `dotFont.ts` `palette.ts` | 描画 (面を受け取るだけの関数)・メーターの目盛りと落ち方・5×7 のドット字形・描画データの色 (ここだけが色を書く) |
| `FmTonePanel.tsx` `FmAlgorithmDiagram.tsx` `fmAlgorithms.ts` `fmToneFormats.ts` | 音色パネル。選んだチャンネルが今鳴らしている音色 (チップの状態): アルゴリズム 0〜7 の図・OP1〜OP4 の表・MML・VOPM 形式のコピー。曲の音色の一覧 (どのチャンネルが使っているか)。`.opm` で保存 |
| `FmTransport.tsx` `FmSongHeader.tsx` `FmNotices.tsx` `FmSpectrum.tsx` | 再生・シーク・ループ回数・曲名とメモ・音が出ないことなどのお知らせ・スペクトラム |
| `rhythmRom.ts` `useRhythmChoice.ts` `sha256.ts` | リズムの ROM の選び方・検め・束の画像の取得 |
| `fmChannels.ts` `fmShortcuts.ts` `fmSongText.ts` `useFrameLoop.ts` | ミュート/ソロの規則・キー (`fm` スコープ)・曲の文字の整形 (Shift_JIS)・フレームの時計と「動きを減らす」 |

### 配置と色

- 広い幅: 曲の情報 → 再生・シーク・ループ回数 → お知らせ → チャンネル (左)・音色パネル (右、`ViewerPanel`) → スペクトラム。狭い幅 (コンテナの幅が `NARROW_BREAKPOINT` 未満。`isMobile` ではない): 音色パネルは引き出し (`ViewerPanel` の `drawer`)。canvas は幅に合わせて列を落とす (詳細の列を右から → 鍵盤の太さ → メーターの長さ。音名の列は残す)。
- **色は 3 種**: ビューアの枠 (バー・ボタン・音色パネル) は通常のトークンでテーマに追従する。チャンネルの表示面は固定の暗い地 (`--media-ground`、`STAGE.ground`) の上の灯った表示で、**ダークでもライトでも同じ**。その色は `palette.ts` の 1 か所で、FM・SSG・リズム・ADPCM・PPZ の系統ごとの色と、ミュートされたチャンネルの灰色・メーターの上端の警告色 (`viewerColors.test.ts` が「描画データ」として許す)。`data-theme="dark"` はビューアのどこにも書かない。
- ドット字形は自前の 5×7 (`dotFont.ts`)。FMDSP が使う東雲フォントの原文は確かめた (下の記録) が、使う字は 40 個ほどで、通知の仕組みを足さずに済むので自前にした。

### 動き

- メーター: エンジンが各チャンネルに渡す「前に読んでから」のピークを FMDSP の目盛り (満杯から 48 dB) に直し、上がるときは一気に・下がるときは画面の時計で落とす (毎秒 2.4 目盛り)。ピークの印は 0.6 秒保ってから落ちる。曲が止まっているときのメーターの目標は 0 (落ちて止まる)。
- **`prefers-reduced-motion`**: 描くのを 250 ms に 1 回までにし、メーターは落とさず (そのブロックの値のまま)、ピークの印も出さない。
- 何も動いていないとき (一時停止してメーターが落ちきった後) は描き直さない。
- canvas は毎フレーム、「CSS の大きさ × その時の `devicePixelRatio` (最大 2)」に合わせて作り直す (モニタの移動やズームで比だけが変わっても追う)。スペクトラムは、再生が止まって棒が落ちきると休み、再生が始まると起きる。
- 数値の列は FMDSP の列と順 (KN 音名・TN 音色・VL 音量・GT ゲート・DT デチューン)。音名は `o4C+`、休符は `R`、鳴っていないパートは `S`。

### 音が出ないとき

`snapshot.mode === 'silent'` なら、画面は理由を文で出す: 平文 HTTP (「再生には HTTPS (または localhost) が要る」)・`AudioWorklet` が無い・出力を作れなかった (ブラウザの言った理由を括弧で添える: Safari/iOS が 55467 Hz の出力を作れないときなど)。再生ボタンは「無音で再生 (状態だけ進める)」の名前になり、スペクトラムは「音が出ないのでスペクトラムはありません」(無音の曲に見える平らな線は描かない)。スペクトラムはアナライザーの周波数データを 48 本の棒 (40 Hz〜16 kHz を対数で等分) にして描く。アナライザーの範囲はブラウザの既定 (-100〜-30 dB) のまま。再生ボタンを押す前に `AudioContext` は作るが**動かさない** (ブラウザが動かすのは利用者の操作だけ)。押したあと、ブラウザが許すまでの間は「ブラウザが再生を許すのを待っています」と出る。

### キー

| キー | 動き |
| --- | --- |
| Space・K | 再生 / 一時停止 (`player` スコープ) |
| J・L | 10 秒戻る / 進む (`player`) |
| Home・End・0〜9 (`player`) | 先頭 / 末尾へ。**数字は FM ビューアでは下のミュートに取られる** (`fm` スコープが `player` の上にある) |
| 1〜6・7〜9・0・- | FM1〜6・SSG1〜3・リズム・ADPCM のミュート (FMDSP と同じ) |
| Shift+1〜0 | そのチャンネルのソロ |
| = (JIS 配列では ^)・\ | ミュートを反転 / ミュートとソロをすべて解除 |
| ↑・↓ | 音色パネルに出すチャンネルを前 / 次へ |
| P | 音色パネルの開閉 |
| ←・→ | ファイル送りのまま (シークにしない) |

チャンネルの行のボタン (M・S・名前) は、Tab の停止が開いているチャンネルの行の 3 つだけで、↑↓ はフォーカスも次の行の同じボタンへ動かす (←→ は使わない: ファイル送り専用)。

どれもフォーカスがビューアの中にあるときだけ答える。フォーカスのあるスライダーは ↑・↓ を自分で使う。

### リズムの ROM

YM2608 のリズムは 8192 バイトの ROM から鳴る。エンジンは ROM を持たず、ページが `load` のたびに渡す。**渡すのは「エンジンが断らない画像」か `null` だけ** (`undefined` は前の曲の画像が残り、空の配列は「外す」になってリズムが無音になる)。`rhythmRom.ts`:

- 渡された ROM (`FmMusicViewer` の `rhythmRom?`: 曲と同じフォルダの `ym2608_adpcm_rom.bin`。引くのは `FmMusicSource`) が **ちょうど 8192 バイトで、全バイトが同じ値でない**とき、それを使う。そうでなければ理由を注記に出して、束の `samples/ym2608-rhythm-cc0.bin` で鳴らす。エンジンの規則 (`wrapper.c`) と同じ 2 つを、`load` の前にページで当てる (エンジンが断ると曲の読み込み全体が失敗するため)。
- 束の画像は、`bundle.json` の `samples` の `rhythm-rom` の行 (`path`・`sha256`・`size`) を読み、**長さ 8192・SHA-256 が一覧と同じ**ときだけ使う。取れなければ `null` を渡し、リズムは無音と画面が言う。SHA-256 は `crypto.subtle` でなく自前の同期の実装 (`sha256.ts`。dev の平文 HTTP でも確かめる)。
- 曲の読み込みは束の画像が分かるまで待つ (`useRhythmChoice`)。 束の一覧と画像の取得は 10 秒で諦める (`fetchWithin.ts`。エンジンの URL の版を取る `bundle.json` も同じ)。諦めたときは画像なし (`null`) で開く。

注記は能動の文で、ライセンスの語 (CC0) は入れない。ja: 「ym2608_adpcm_rom.bin は 8192 バイトではないので使いません。代替のサンプルで鳴らします。」「ym2608_adpcm_rom.bin は中身がすべて同じ値で、ROM として使えません。代替のサンプルで鳴らします。」束の画像も無いときは後半を落とす。

### エンジンのファイルの URL

束を作り直したあとで、キャッシュの古い `pmd.mjs` と新しい `pmd.wasm` が混ざらないように、エンジンの URL には束の digest が付く。`fmRuntime.ts` の `resolvePmdEngine` が、Worker を作るたびに `/libs/fm-audio/bundle.json` を `cache: 'no-cache'` で取り、`pmd.mjs` と `pmd.wasm` の sha256 の先頭 16 字を `?v=` に付ける。`init` の `wasmUrl` が WASM の URL を運び、Worker は Emscripten の `locateFile` でそれを使う。`bundle.json` が読めないときは付けない URL のまま (ファイルは同じ)。

### 実測 (`scripts/fm-audio/viewer-probe.mjs`)

```bash
node scripts/fm-audio/viewer-probe.mjs                  # dev サーバーと本番ビルド (本番の CSP の下) の両方。localhost (音あり) と fm.test (平文 HTTP)
node scripts/fm-audio/viewer-probe.mjs --only dev --shots /tmp/fm-shots
```

アプリ自身の Vite の設定 (`apps/frontend-web/vite.config.ts`) と、アプリのスタイル・翻訳・キーの表で、ビューアを CC0 の曲 (LOFI3) で開き、**画面が何をするか**を測る: 曲名・チャンネルの一覧・音が出ないお知らせ・クリックの前は何も鳴らない・再生するとメーターと鍵盤が動き位置が進む・Worklet が鳴らす (underrun 0・gap 0)・ミュート/ソロの `aria-pressed` と Worker に送ったマスクと描画の灰色・キー (1・\・L)・音色パネル・一時停止で位置が止まりメーターが落ちる・360 px で何もはみ出さず引き出しが開く・ダーク/ライトで枠だけが変わる・動きを減らすと描画が毎秒数回になる・Worker が束の digest 付きの URL で起動し WASM をそのURLで取る・本番ビルドに `fm.worklet-<hash>.js` と `pmd.worker-<hash>.js` があり `eval(`・`new Function(` が無い。作業ツリーには何も書かない (Vite は一時ディレクトリにキャッシュ、画面は `viewer-probe/harness.tsx` を Vite の仮想モジュールとして読む)。**ブラウザの起動引数は `--autoplay-policy=document-user-activation-required` (ランチャーの既定は操作なしで鳴らせる)**: 「クリックの前は鳴らない」を実際のブラウザの規則で測る。

## 付属ファイルと Registry (F2d)

画面 (F2c) の前に、ファイルを開く側がある。設計の理由と実測は記録 [fm-music-viewer-f2d-2026-11-14.md](AI/prs/fm-music-viewer-f2d-2026-11-14.md) にあります。ソースは同じ `FmMusic/` と `Viewers/Registry.tsx`。

| ファイル | 役目 |
| --- | --- |
| `fmEngines.ts` | **レジストリ**: 1 行 = 1 実装 (今は PMD の 1 行)。`id`・`noticesId` (`notices.json` の `engines[].id`)・専有の拡張子 (PMD は無い。`.m2` は Macaulay2 のソース、`.mz` も PMD 専用と言い切れないので、`m` `m2` `mz` の 3 つとも共有で、`sniff` が通ったときだけ取る)・共有の拡張子と `sniff`・曲の最大の大きさ・付属ファイルの口 (`companionSlots`)・`load()` (view を動的 import)。`Registry.tsx` はこの表だけを見る。FMP (F3) は 1 行と view を足せば済む。**`.m26` `.m86` は FMP の系なので PMD の行に入れない** |
| `pmdSniff.ts` | `.m` が PMD の曲か: 先頭 1 バイトがチップ (0 か 1)・11 のパートのアドレスがファイルの中でヘッダの外・最初のパートがヘッダの直後 (か共有の終端の 1 バイト後)・音色表のアドレスの範囲・最後のパートの始まり以降に `0x80`。**先頭の 64 KiB だけを見て、65535 バイトを超えるものは見ない** |
| `FmMusicSource.tsx` | `Registry.tsx` が持つ部品。曲を読み、行を選び、曲の隣の `ym2608_adpcm_rom.bin` と曲が名指しするファイルを引いて、ビューアに曲・ファイル・ROM・行の `noticesId` を渡す (どれも state の同じ参照)。**要求は `AbortSignal` で取り消せる**: 曲を替えるか閉じると、探している最中の要求を止め、残りの名前を探さない |
| `companions.ts` | 名前の絞り・試す名前の並び・付属ファイルの探し方 (`resolveCompanions`)・ROM (`fetchUserRhythmRom`) |
| `relativeReader.ts` | サーバーの `relative` 経路 (と曲そのもの) を、大きさ・時間・本文の読みに上限をつけて読む |
| `aboutNotices.ts` `aboutLoader.ts` `FmAbout.tsx` | 「このプレイヤーについて」 (下) |

### 付属ファイル

曲が名指しするファイルの名前は**エンジンだけが知っている** (`FmSongInfo.companions` の `needed`)。そこで、名前を持つ曲は 2 回読み込まれる: 最初はそのまま、`needed` があれば `relative` で探して、見つかったものを `files` にして**もう 1 回**。1 つの曲で 2 回目は 1 度だけで、探すのも 1 度だけ。ファイルが替われば最初からやり直す。

- **`relative` は大文字小文字を区別する**: サーバーの名前の一致は `dir_entries.name = ?` の素の比較 (collation 無し。`apps/backend-rs/src/storage/tree/entries.rs` の `entry_child`、共有の `share_lookup` も同じ)。そこで 1 つの名前を、曲に書かれたまま (拡張子は大文字)・大文字・小文字・書かれたまま (拡張子は小文字)・(Mac で作った名前なら分解した形)・曲と同じ名前、の順に試す。`PPZ` は `.PZI` を先、`.PVI` を後。1 つの付属ファイルで最大 24 回、曲全体で `MAX_COMPANIONS` (4) 件まで。
- **名前の絞り**: `/` `\` `:` `*` `?` `"` `<` `>` `|`・制御文字 (タブと改行も)・NUL・DEL・向きを変える文字と見えない文字・ドット・先頭と末尾の空白・Shift_JIS で文字にならないバイト・DOS の名前より長い (12 バイト、12 文字) は**探さない**。画面は「ファイル名として使えないので、探しません」と言う。名前は NFC にし、分解した形も試す。
- **大きさ**: 先に `Content-Length` を見て、PPC は 264192 バイト (`FM98_PPC_MAX`)・バンクは 4 MiB (`FM98_BANK_MAX`) を超えるものは**読まず**に取り消す。長さの無い・嘘の応答も、上限を超えたところで読むのをやめる。1 回の要求は 30 秒まで (本文の読みを含む)。大きすぎる・読めない・共有リンクが 1 ファイルだけ、は理由を画面に出す。見つからないだけのときは、エンジンの「見つかりません」のままにする。
- **対応していない付属 (F2e-2)**: エンジンが `unsupported` と言った付属 (PPS・`#PCMFile` に書かれた P86 や PVI/PZI・音色表の無い曲の音色ファイル) は探さない (`needed` だけ探す)。画面は「付属ファイル `名前.P86` は、このプレイヤーが対応していない種類」(名前に拡張子が付く)、音色ファイルは名前を持たない固有の文を出す (`EXTERNAL_TONE_SLOT` = 4)。
- **共有リンク**: 共有の訪問者の URL は `useFileUrls` の `relativeAssetUrl` を通る。フォルダの共有は隣が読める。**1 ファイルの共有はサーバーが 400 で答える**ので、「この共有リンクは 1 つのファイルだけ」と言い、ほかの名前は探さない。Google Drive・ホストのフォルダは木の中のファイルなので、同じ `relative` が使える。

### リズムの ROM

曲と同じフォルダの `ym2608_adpcm_rom.bin` を**先に 1 回**引く (エンジンは `load` で受け取るため)。**要求が返事をしなければ 10 秒 (`FETCH_WITHIN_MS`。ほかの束の取得と同じ) で諦めて、ROM なしで開く** (届いたら読み込み直す形は、再生が `Play` に戻るので採らない)。読むのは**最大 8193 バイト**で、それを超えるファイルは頭だけ読んで取り消す。ちょうど 8192 バイトで中身が同じ値でないものだけがエンジンに渡る (F2c の `chooseRhythm`)。ほかの大きさのものは、読んだ分が画面に渡り、「8192 バイトではないので使いません」と言って束の代替サンプルで鳴らす。

### 「このプレイヤーについて」

ビューアの右の情報パネルの末尾の `<details>`。**開いたときに** `bundle.json` から `notices.json` の SHA-256 を取り、`?v=<digest の先頭 16 字>` で `notices.json` を取って**ダイジェストが一致するときだけ**表示する (256 KiB まで、10 秒まで)。取れない・違う・JSON でない・エンジンが無い、は「この情報を取得できませんでした」の 1 行で、ビューアは動く。出すのは: エンジンの名前とライセンス、上流ごとの名前・ライセンス・著作権・プロジェクトの URL・コミット・RAG-System による変更 (パッチ)・出どころの文 (日本語か英語)・ライセンス文へのリンク、同梱のデータ (リズムのイメージ: 作り方・SHA-256)、Emscripten の実行時の部品、ソースの入手先、`THIRD_PARTY_NOTICES.txt`。**ライセンスの語は `notices.json` の内容そのまま**で、画面の文言に自前では書かない (試験が `CC0` の語を画面の文言から締め出す)。

**`bundle.json` のダイジェストの確認は、版のずれ (古いキャッシュ・取り違え) を見つけるためのもので、改ざんを見つけるものではない** (`bundle.json` も `notices.json` も同じオリジンから来る)。`notices.json` は信用しない入力として扱う: 文字列は印字できる文字だけにして長さを切り、リストは 8 件まで、欠けた欄・型の違う欄は黙って省く。**HTML にはしない** (React の既定のエスケープだけ。`dangerouslySetInnerHTML` を使わない)。リンクは (1) 上流のプロジェクトは `https:` でユーザー名の無いもの、(2) コミットは github.com の 40 桁の 16 進、(3) Release は `owner/name` の形、(4) 束のファイルは `licenses/…` と `THIRD_PARTY_NOTICES.txt` の相対の道で束の一覧がダイジェストを持つものだけ、で、`target="_blank" rel="noopener noreferrer"`。

### 実測 (`scripts/fm-audio/source-probe.mjs`) と sniff の実測

```bash
node scripts/fm-audio/source-probe.mjs                          # アプリの dev サーバー 1 つに、secure (127.0.0.1) と plain (fm.test) の 2 相
node scripts/fm-audio/source-probe.mjs --run secure --only layout --shots ~/some-dir
node scripts/fm-audio/sniff-measure.mjs --ext m ~/some/source/tree   # `.m` の実ファイルで誤判定を数える
```

`source-probe` は e2e の模擬 API (`apps/frontend-web/e2e/lib.mjs` の `mockApi`) の上で、**ファイル一覧から曲を開く**: 付属ファイルの 3 つの綴り・見つからない・名前が不正・大きすぎる・ROM の 5 通り・`.m` の判別・「このプレイヤーについて」(ふつう・取れない・別のファイル・敵意のある `notices.json`)・短い窓と狭い窓の配置・次のファイルへ進む・共有 (フォルダと 1 ファイル)。書き込みはなく、`relative` の経路はサーバーと同じ大文字小文字の区別で答える。メモリ上の tmpfs でなく、ディスクに置いた写しで流すこと。

## チップの核の比較 (F2e-1)

PMD・FMP が使うチップの核 (今は 98fmplayer の libopna) を、同じレジスタ列で ymfm と、基準の Nuked-OPN2 (FM だけ) と比べる道具。**エンジンの WASM は変えない**。何が分かったかは [調査](AI/research/done/fm-chip-cores-2026-11-15.md)、核をどう選ぶかは [方針](AI/plan/done/fm-chip-core-choice-2026-11-15.md)、何を作ったかは [記録](AI/prs/fm-music-viewer-f2e1-2026-11-14.md)。置き場は `scripts/fm-audio/chip-compare/`。

### 手で流す (CI には載せない)

```bash
python3 -I scripts/fm-audio/chip-compare/chipcompare.py prepare    # 固定した上流 3 つ (98fmplayer・ymfm はリポジトリの tarball、Nuked-OPN2 は nuked.json の commit を GitHub から) の sha256 を検めて展開・パッチ・gcc/g++ で 3 つの道具を作る
python3 -I scripts/fm-audio/chip-compare/chipcompare.py selftest   # ドライバが golden.json の PCM になる・ymfm でリズム ROM が復号どおりに鳴る
python3 -I scripts/fm-audio/chip-compare/chipcompare.py check      # libopna と ymfm の全場面 (約 1 分半) を expected/summary.json と突き合わせる
python3 -I scripts/fm-audio/chip-compare/chipcompare.py check3     # FM だけを Nuked も入れた 3 つで (約 1 分半) expected/nuked-summary.json と
python3 -I scripts/fm-audio/chip-compare/chipcompare.py check --metrics-only   # PCM のハッシュの違いを差にしない (別の CPU・libm・NumPy で)
python3 -I scripts/fm-audio/chip-compare/chipcompare.py run --case lofi3 --out /somewhere/lofi3.json   # 1 つだけ。`cases` が名前の一覧
python3 -I scripts/fm-audio/chip-compare/chipcompare.py versions   # 期待値を作ったツールの版 (gcc・g++・node・python・libc・NumPy)
python3 -I -m unittest discover -s scripts/tests -p "test_fm_chip_compare.py"
```

- **作業の場所**: 上流の展開・ビルド・PCM は `$FM_CHIP_COMPARE_WORK` (既定 `~/.cache/fm-chip-compare`。**ディスク**に置く。`/tmp` はメモリ上の tmpfs の機械がある) に作る。ツリーに入るのは道具・場面・期待値 (PCM のハッシュと数値の JSON) だけ。Nuked-OPN2 (LGPL-2.1+) は**ツリーにも束にも入れない** (`nuked.json` が commit・tarball の sha256・ライセンス文の sha256 だけを持ち、作業の場所に取る)。
- **流れ**: 曲は `libopna-tool dump` が PMD のドライバを libopna の上で回し、書いたレジスタ (フレーム・レジスタ・値) を `fm-rtrace 1` のテキストに書く。場面は `scenes.py` が手書きする。同じ列を `libopna-tool render`・`ymfm-tool`・`nuked-tool` が PCM にし、`analyze.py` (NumPy) が数値にする。ミュートの代わりに、トレースから他のパート・他のチャンネルのキー ON を除く (どの核にも同じ物が渡る)。
- **ymfm の設定**: `OPN_FIDELITY_MAX`・FM は 18 回の繰り返しの先頭・SSG は 249.6 kHz の源を Kaiser の sinc で 55466.67 Hz へ・SSG の利得 0.2・**書き込みごとに 24 出力サンプル (24 µs: ymfm の busy の長さ) chip を進める**。**Nuked の設定**: YM3438 のモード・OPNA のレジスタを OPN2 のポート 0/1 に写す (0x100 以降はポート 2/3。FM のレジスタだけ)・24 サイクルが 1 フレーム (7987200 Hz なら 55466.67 Hz。変換なし)・書き込みごとに 32 サイクル (同じ 24 µs)・利得 16/3 (9 ビットの DAC を libopna の大きさに)。書き込みの時間を外す (`FM_CHIP_COMPARE_GAP=0`・`FM_CHIP_COMPARE_NUKED_GAP=4`) と、キー OFF の直後に同じフレームでキー ON を書く曲 (LOFI3) の音が ymfm でも Nuked でも欠ける。
- **試験**: `scripts/tests/test_fm_chip_compare.py`。トレースの形式・フィルタ・場面の同一性・`analyze.py` の指標ごとの値 (NumPy があれば)・3 つの道具が要る確認 (ツールをビルドしてあれば)。**CI の `unittest discover` には NumPy も道具も無いので、そのぶんは skip され、実行の最初に標準エラーへ「skip した・理由」を 1 行出す**。CI に `prepare` と NumPy の段を足さない理由: 3 つの上流の取得 (Nuked は GitHub から) と gcc・g++ が要り、`check` と `check3` で約 3 分、PCM のハッシュは SSG の経路が `sin`・`sqrt`・`lrint` を使うので CPU と libm で変わりうる。道具の目的は核を選ぶ判断の証拠で、日々の回帰の番ではない (GitHub Actions は課金で動かないので、上の手順を手で流す)。

## チップの核 (F2e-3)

PMD エンジンは、チップの核を **libopna** (98fmplayer の YM2608。参照ポートの WAV と 1 バイトも違わない) と **ymfm** (BSD-3。LFO・SSG-EG・FM の遅いアタック・FM3 拡張を持つ) から、**実行時に選べます**。選びの理由と事実は [方針](AI/plan/done/fm-chip-core-choice-2026-11-15.md) の冒頭 (親の決め)・[調査](AI/research/done/fm-chip-cores-2026-11-15.md)、作ったものは [記録](AI/prs/fm-music-viewer-f2e3-2026-11-15.md)。

| 核 | `fm98_pmd_set_core(chip, ssg)` | FM・ADPCM・リズム | SSG |
| --- | --- | --- | --- |
| `libopna` | `(0, 0)` | libopna | libopna |
| `ymfm` (**既定**: ハイブリッド) | `(1, 0)` | **ymfm** | libopna (PC-9801-86 相当の水準・YMF288 の実測の音量表) |
| `ymfm-ssg` | `(1, 1)` | ymfm | ymfm (利得 0.2: libopna と同じ大きさ) |

- **`load` の前にだけ**変えられます (`FM98_ERR_STATE`: 曲の途中で核を替えない。`fm98_pmd_unload` の後なら良い)。数が核の外 (2 以上)、`libopna` の chip に ymfm の SSG は `FM98_ERR_ARG`。選びは次の `load` から (曲を替えても残る)。`fm98_pmd_core(0)` が chip・`(1)` が ssg。状態の先頭の flags の bit 7 (128) が ymfm の chip・bit 8 (256) が ymfm の SSG。**ページ側** (`pmdCore.ts`・`engine-protocol.ts`): `load` の要求に `core?: { chip?: 'libopna' | 'ymfm'; ssg?: 'libopna' | 'ymfm' }` を足せて、`FmSongInfo.core` と `snapshot.info.core` に曲が鳴る核が載る。**画面に選択肢は無い** (別の段)。
- **グルー**: ドライバ (C。`fmdriver.h` は C++ から include できない) と ymfm (C++) の間は、**ドライバの 4 つの関数ポインタ** (`opna_writereg`・`opna_readreg`・`opna_status`・割り込み) を `wrapper.c` が ymfm のホスト `ymfm_host.cpp` の C の API (`ymfm_host.h`) に結ぶ形です。ホストは ymfm の上に自前の時計を持ちます: **単位は ymfm の最高のフィデリティの出力 1 つ (8 マスタークロック。FM の 1 フレームが 18)**。
  - **書き込みごとに 24 単位 (192 クロック = 24 µs: ymfm 自身の busy の長さ) チップを進めます**: 実機のドライバは busy の間待つ。これが無いと、キー OFF・周波数・キー ON を同じ瞬間に書く曲 (LOFI3) の次の音が鳴らない (ymfm は FM の 1 サンプルに 1 回しかキーを見ない)。
  - **ドライバの初期化 (`pmd_init`。LOFI3 で 16 回) と PPC の読み込み (最大約 26 万回: ADPCM の RAM をレジスタ 0x108 で 1 バイトずつ書く) は時間を進めずに書きます** (`ymfmh_set_untimed`)。進めると、初期化は 22 フレーム、PPC は約 6 秒 (35 万フレーム) チップが進んでしまい、曲が遅れて始まる。libopna は書き込みに時間が無いので、同じ形です。(F2e-1 の試作は「初期化の約 600 回の書き込みで 832 フレーム遅れる」と見積もったが、`pmd_init` では再現しなかった: 600 回前後は**最初の tick** の書き込み (LOFI3 で 177 回) と取り違えたと思われる【推】。最初の tick の書き込みは時間を進めるのが正しい: 実機のドライバは待つ。)
  - タイマー A/B は ymfm の `ymfm_set_timer` を受けてホストが回し、満了でドライバの割り込みを呼びます。**割り込みの中の書き込みが時間を進めるので、割り込みは自分の中に入りません**(旗だけ立つ)。ハンドラが周期より長く続けば、FIFO (65536 フレーム) が一杯になった所で曲を打ち切ります (`FM98_ERR_STALLED`)。
  - **ymfm のタイマー B は、周期の値 (0x26) を書き換えても今の周期を作り直しません** (実機と同じ。libopna は数え直す)。PMD は最初の tick でテンポを書くので、**ymfm の核の曲の時間は libopna の核より (曲のテンポの周期 − 初期の周期 896 フレーム) だけ早い** (周期が短いテンポの速い曲では遅い。LOFI3 で 910 フレーム = 16 ms・大きさは最大でも 58 ms)。`measure` の長さ (tick の数 × 名目の周期) とはそのぶんずれる。
  - 出力は FM のフレーム (55467 Hz) のまま。**FM・ADPCM・リズムは ymfm の `generate()` でなく、`ym2608` を継承したクラスが 1 フレームずつ**(FM エンジンを 1 回・ADPCM-A を 3 回に 1 回・ADPCM-B を毎回・チャンネルごとに出力して足し 16 ビットに丸める)進めます。**メーターとミュートのため** (`generate()` は全部の和を 1 つ返す)。同じ和なので、ymfm の上でレジスタ列を流した結果と 1 バイトも違いません (下)。
  - **ymfm のコードは写さず、パッチも当てません**。`ymfm_host.cpp` が `ymfm_opn.cpp` を `#include` します (FM エンジンのテンプレートの実体がそこにあり、1 チャンネルずつ出力する呼び出しに要るため。ymfm_opn.cpp は単独でビルドしません)。
  - **ymfm のチップは電源を入れた状態を覚えておき、`load` のたびにそれに戻します** (`save_restore`)。ymfm の `reset()` はエンベロープの数・LFO・クロックの数を戻さないので、前の曲の後で同じ曲の音が変わった。
  - プリスケーラ (0x2d〜0x2f) への書き込みは受けません (時間の模型を PC-98 の固定にしているため。PMD は書かない)。
  - 確保は起動のときだけです (チップ・FIFO・SSG の生の標本はすべて静的): 呼び出しの途中で `FM98_ERR_NOMEM` になる所が無い。
  - ymfm の SSG (`ymfm-ssg`) は、ymfm の `ssg_engine` を自分で回し (4 出力サンプルに 1 回: 249.6 kHz)、**128 点先を見る Kaiser の sinc** で 55467 Hz に落とすので、PCM はチップより `YMFMH_SSG_LAG` (32 フレーム = 0.6 ms) 遅れます (PPZ8 だけは 32 フレーム早く混ざる)。
- **状態の読み出し元**: libopna の核は構造体を直に読みます。ymfm の核は、**メーター** (FM のチャンネル・ADPCM・リズム 6 つ) はホストがフレームごとに出す各部の出力のピーク (libopna の `leveldata` と同じ「前に読んでからのピーク」・単位も同じ)・**パン**とドラムの左右はレジスタの控え・**ドラムの `playing`** は自前 (0x10 の書き込みで立て、ADPCM-A の `clock()` が返す終わりで下ろす。**ROM が無いときも、サンプルの長さが済めば消える**: libopna は ROM が無いと点きっぱなし)・**ライブの音色**は FM のレジスタの控えから (LFO の AM ビットは `am` に入る: libopna は 0)・SSG のレジスタはホストの控え。FM のレベルは**パンの後**の値 (ymfm はチャンネルの出力にパンを掛けて返す。パンが両方切のチャンネルは 0)。
- **試験**: Node の試験を核ごとに流す (上)。`scripts/tests/test_fm_audio_ymfm_glue.py` は、エンジンの `wrapper.c`・`ymfm_host.cpp` を gcc/g++ で上流とビルドし (`scripts/fm-audio/pmd-test/native/harness.c`)、(1) エンジンが ymfm に書いた**レジスタの列を時刻つきで記録して** (`harness pcm --trace`)、`scripts/fm-audio/chip-compare/ymfm-tool.cpp` (`--trace-unit output`) でエンジンの外の ymfm に流し、**PCM が 1 バイトも違わない**こと (LOFI3・LOFI5 + リズムのイメージ・ymfm の SSG の曲)・(2) ネイティブの PCM が WASM の golden (`golden-ymfm.json`) と同じこと・(3) libopna の核が参照ポートの WAV と `golden.json` のとおりであること・(4) ブロックの大きさで音が変わらないこと・(5) 壊れた曲の短い fuzz を確かめる。上流の tarball のキャッシュと gcc/g++ と node が無ければ skip し、理由を標準エラーに 1 行出す。**長い fuzz (ASan と UBSan) は手で**: `harness fuzz` (下)。

```bash
# 上流 (パッチ済み) を ~/.cache/fm-audio-native (ディスク) に展開して harness を作り、ASan と UBSan で fuzz する (重いので包む)
flock /tmp/claude-heavy.lock systemd-run --user --scope -q -p MemoryMax=6G -p MemorySwapMax=0 -- \
  scripts/fm-audio/pmd-test/native/build.sh ~/.cache/fm-audio-native/h-asan -fsanitize=address,undefined -fno-omit-frame-pointer -g -O1
UBSAN_OPTIONS=print_stacktrace=0:halt_on_error=0 ASAN_OPTIONS=detect_leaks=0 ~/.cache/fm-audio-native/h-asan fuzz --seed 101 --count 1500 \
  --seeds scripts/fm-audio/pmd-test/fixtures/LOFI3.M2,scripts/fm-audio/pmd-test/fixtures/LOFI5.M2
# --structured 80 を足すと、その割合の件が「形式の構造を持つ曲」になる (F3b: ヘッダ・パート・LFO・PPZ8・ADPCM・リズムの表・ループを、効く値で書く。PPC/PVI/PZI も作る)
```

UBSan が出す `left shift of negative value` (`opnafm.c`・`opnadrum.c`・`fmdriver_pmd.c`・`ppz8.c`) は 98fmplayer の既知の未定義動作で、直していません (F2a の記録)。それ以外の報告・ASan のエラー・assert の失敗・ハングは不具合です。

**PPZ8 の `ppz8_loop` (`ppz8.c`) の割り算** (F3b): ループの長さは 2 つの 64 ビットの場所の差の下位 32 ビットで、PZI の声の開始と長さが 32 ビットで回り込み、ループの開始がその 2^32 ブロック先にあると 0 になる。余りの 0 は WASM の trap。`98fmplayer-safety.patch` の 3 つ目の変更で、長さ 0 のループは「声が終わる」(2 つの場所が同じときと同じ) にした。PMD と FMP の両方が使う `ppz8.c` なので、`pmd.wasm` と `fmp.wasm` の両方が変わる (PCM は変わらない)。

### ビルド

`apps/fm-audio/pmd/build.sh` は、C (`-std=gnu11`) と C++ (`-std=c++17 -fno-exceptions -fno-rtti -DNDEBUG`) を 1 つずつコンパイルしてリンクします。オブジェクトは固定の名前の場所 (`/tmp/fm-audio-work/pmd-obj`。ビルドのコンテナの中) に作るので、同じ入力から同じバイトになります (2 回ビルドして `pmd.wasm` の sha256 が同じことを確かめた)。`-DNDEBUG` は ymfm の assert (WASM の中では trap でモジュールが終わる) を外す: ホストが ymfm のレジスタの添字を範囲に保つ。ソースの束には ymfm の固定したコミットの tarball・`ymfm_host.cpp`/`.h`・`wrapper.c`・`build.sh` が入ります (`engines.json` の `pmd` の `upstreams` に `ymfm` を足した)。`pmd.wasm` は 132,907 から 170,611 バイト (+28%) に増えました (ymfm の FM エンジン・ADPCM・SSG・ホスト)。
