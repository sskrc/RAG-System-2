# FM 音源ビューア F0: ビルドの足場と CSP の実測 (2026-11-14)

方針: [fm-music-viewer-2026-11-14.md](../plan/open/fm-music-viewer-2026-11-14.md) の F0 (★)。調査: [fm-music-viewer-2026-11-14.md](../research/open/fm-music-viewer-2026-11-14.md)。
手順の本体は利用者向けの `docs/fm-audio.md`。この文書は「何をしたか・何が決まったか・何が残ったか」の記録です。**Release は切っていません** (利用者の決め。方針の §10)。方針の進捗表の F0 の ✅ は付けていません (レビューのあとで親が付ける)。

## やったこと

| 作ったもの | 場所 |
| --- | --- |
| ビルドの足場。固定した Emscripten のイメージの `docker run --rm` (ネットワーク無し・root は読み取り専用・ソースは読み取り専用)。上流の tarball を sha256・コミット・ライセンス文で検めてから展開する | `scripts/fm-audio/build.sh`・`build-in-container.sh` |
| エンジンの表 (正本)。ツールチェーン・上流・エンジン・ROM の表の署名・ソースの入手先 | `apps/fm-audio/engines.json` |
| 上流の取得・固定 (`pin`)・表示の生成・束づくり・検査 (6 つの番人) | `scripts/fm-audio/fm_audio.py` |
| ライセンスの表示。`engines.json` から `THIRD_PARTY_NOTICES.txt` と `notices.json` (画面のライセンス欄の元データ) を作る。リポジトリにも束にも同じものを入れ、生成物の食い違いを試験が見張る | `apps/fm-audio/THIRD_PARTY_NOTICES.txt`・`notices.json` |
| 束 `fm-audio.tar.gz` (成果物・表示・ライセンス文・目録 `bundle.json`) と、ソースの束 `fm-audio-sources.tar.gz` (上流の tarball・ラッパー・パッチ・ビルドの道具・目録 `SOURCES.json`) | `apps/frontend-web/public/libs/fm-audio/`・`apps/fm-audio/sources/` (どちらも git 管理外) |
| 配る manifest (`assets-dist.py` の既存の形。束 2 つ) | `apps/fm-audio/fm-audio-assets.manifest.json` |
| 試験用のエンジン `ymfm-probe` (ymfm の YM2203 で 440 Hz の FM の音を 1 つ出す。WASM は約 15 KB) | `apps/fm-audio/ymfm-probe/` |
| CSP の実測 (使い捨ての Caddy + headless Chrome) | `scripts/fm-audio/csp-probe.mjs`・`csp-probe/` |
| 試験 86 件 (最初の 45 件 + レビュー後の 41 件) | `scripts/tests/test_fm_audio.py` |
| 文書 | `docs/fm-audio.md`・`docs/assets-distribution.md` (1 段落)・`.gitignore` (3 行) |

方針からの違いと、その理由:

- **manifest を `web-assets.manifest.json` の行にせず、別の `fm-audio-assets.manifest.json` にした。** `pack` は manifest の全部の束を固め直す (EmulatorJS は 300 MB)。束とソースの束を同じ Release に置くには、1 つの manifest に束 2 つが入る形がよい。`assets-dist.py` は変えていない (「同じ形」)。
- **その manifest は、最初の Release までは `apps/fm-audio/` に置いた。** 直下に置くと、セットアップ (`asset_manifests`) が全部取りにいき、Release が無いので取れなくなる。Release のときに直下へ `mv` する手順を `docs/fm-audio.md` に書いた。
- **ソースの束を、`web-assets` の束と同じ「ディレクトリ 1 つの束」にした** (`apps/fm-audio/sources/`)。インストール先にも同じものが展開される (GPL・LGPL のソースが、バイナリと同じ場所にある)。数百 KB なので、取らせない印 (`--select`) は付けていない。
- ツールは `apps/fm-audio/` (データ) と `scripts/fm-audio/` (道具) に分けた。方針の §3.4 の `notices.py` は、`fm_audio.py` の `notices` サブコマンドにした (取得・検査と同じ検査の関数を使うため)。

## 固定した上流

| 上流 | コミット | tarball の sha256 | ライセンス |
| --- | --- | --- | --- |
| [ymfm](https://github.com/aaronsgiles/ymfm) (Aaron Giles) | `81aec25ccbb98f4873a255f7551ac4dadac59b4a` (2026-07-27 の main の先頭) | `9bcf001b30f53754c49cf2fb864792a64702b8aeebb105baa908ad5dd33f443f` (134,878 バイト。2 回取って同じ) | BSD-3-Clause。`LICENSE` の sha256 `2d2e9213c170a9866c616fa85b6da993a6724e10befc61f468ed9bfb84c4691c`、「Copyright (c) 2021, Aaron Giles」。`src/` の全ファイルに同じ BSD-3 の表示がある。パッチなし |

ツールチェーン: Emscripten 4.0.10 (`emscripten/emsdk@sha256:90b757eb11fa9a0e3ce4d2d9f76d932a56018e4accc37b5a28b2783751e60eb7`)、Caddy 2.8 (`caddy@sha256:226d1f059b75399fe19182893c7184591c07b97afc8dfcf44eeb80c9a77a530f`。実測のみ)。
共通のフラグは `engines.json` の 1 か所: `-O2 -fno-exceptions -fno-rtti --no-entry -sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=web,worker -sDYNAMIC_EXECUTION=0 -sFILESYSTEM=0 -sNO_EXIT_RUNTIME=1 -sMALLOC=emmalloc -sSTACK_SIZE=262144 -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=8388608 -sMAXIMUM_MEMORY=268435456`。
**メモリの上限は 256 MiB** (方針 §3.2 が「F0 で決める」とした値。F2a が曲を読む実測のあとで見直す)。

取れない・確かめられない上流はありませんでした (F0 で使ったのは ymfm だけ)。

## ビルドの結果

- ビルドは約 5 秒 (Emscripten のキャッシュのコピーを含む)。成果物は `ymfm-probe.wasm` 14,826 バイト・`ymfm-probe.mjs` 8,959 バイト。束は gzip で 15,776 バイト、ソースの束は 154,088 バイト。
- **ビルドは再現する**: 同じ入力で 2 回作って WASM の sha256 が同じ。最初は違った。コンパイラが作業ディレクトリの絶対パス (assert のメッセージ) を WASM に書くので、`mktemp` の名前が毎回変わっていた。作業ディレクトリを固定して直した。
- 成果物の `.mjs` に `eval(`・`new Function` は無い (`-sDYNAMIC_EXECUTION=0`)。
- 束 → `assets-dist.py pack` → `unpack` → `fm_audio.py check` を、本物の束で往復した (scratchpad で。manifest は書き換えていない)。`.bundle-sha256` の印は検査が無視する。

## CSP の実測の結果

`node scripts/fm-audio/csp-probe.mjs` が 13 項目を測り (レビュー後に 1 項目足した)、全部 OK です (Chrome 139・Caddy 2.8・2026-11-14)。サーバーは `setup/container/80-caddy.sh` の「アプリの handle」と同じ形 (どの応答にも `SPA_CONTENT_SECURITY_POLICY` と `nosniff`)。

| 測ったこと | 結果 |
| --- | --- |
| `/libs/fm-audio/` の応答の CSP | アプリの CSP がそのまま付く (Worker・glue・WASM・Worklet の 4 つとも)。型は `.mjs`・`.js` が `text/javascript`、`.wasm` が `application/wasm` |
| ページと Worker で WASM をコンパイルできるか | **できる。`'wasm-unsafe-eval'` だけで足りる** |
| Emscripten の ES モジュールが module Worker で動くか | 動く (`-sDYNAMIC_EXECUTION=0`)。440 Hz の PCM を作る (ピーク 0.062) |
| ページ・Worker の `new Function`・`eval` | 止まる (`EvalError`)。ビルドが `eval` を出さないことが必須 |
| AudioWorklet のモジュール (`addModule`) | `script-src 'self'` の下で読め、Worker が MessageChannel で渡した PCM を鳴らす (`localhost` の secure context、24,320 フレームを再生) |
| SharedArrayBuffer・COOP/COEP | 要らない。`crossOriginIsolated` は偽のまま全部動く。RAG-System の Caddy は COOP/COEP を出さない (リポジトリを grep しても無い) |
| 対照: Worker の応答の CSP から `'wasm-unsafe-eval'` を抜く | Worker の WASM が `Refused to compile or instantiate WebAssembly module` で止まる。測定が CSP を見ている証拠 |
| 平文 HTTP の別名 (`fm.test` → 127.0.0.1。dev と同じ非 secure context) | `isSecureContext` は偽・`AudioContext.prototype.audioWorklet` が無い。Worker と WASM は動き、状態 (ピーク) は出る (方針 §3.3 の dev の表示の根拠) |

**方針の前提と違った点** (方針 §3.3 と §8 に書き足した): 非 secure context でも `AudioWorkletNode` というグローバルは**定義されている**。再生の可否は `isSecureContext` で決める (TrackerPlayer と同じ。「`AudioWorkletNode` が無ければ」だけでは足りない)。

Caddy の規則を足す必要は無い、という方針 §8 の見込みどおりです (STEP のような Worker だけ別の CSP を付ける道は要らない)。

## 検査・試験・変異

`fm_audio.py check` の 7 つの番人は `docs/fm-audio.md` にあります。試験は `scripts/tests/test_fm_audio.py` の 86 件です (最初は 45 件。レビュー後の分は下の「レビュー後の直し」)。全体の `python3 -m unittest discover -s scripts/tests` は 112 件で全部通ります。

- engines.json の変異 13 件 (40 桁でないコミット・URL とコミットの食い違い・sha256 の欠け・ライセンス文を消す・ライセンス文を変える・著作権の行が無い・許さない SPDX (CC-BY-NC-SA-4.0・AGPL)・エンジンの表示が上流のライセンスを欠く・固定されていないイメージ・`DYNAMIC_EXECUTION` と `MAXIMUM_MEMORY` の欠け・上流の欠け・`../` のファイル名・変えられたパッチ)。
- 取得の 5 件 (sha256 の違う tarball・別のコミットを名乗る tarball・ライセンス文の違う tarball は拒まれ、残らない。悪くなったキャッシュは捨てられる。GitHub 以外は取らない)。
- 束の変異 13 件 (pinned sha256 を 1 字変える・ファイルを変える・ライセンス文を消す・notices の中身を変える・ライセンス表示が違う・目録にないファイル・エンジンが束にない・`eval`/`new Function`/`Function('…')` の 3 通り・ROM の表・WASM でないもの・別の Emscripten・ビルドのあとにラッパーを変える・「eval に似た語」で誤って落ちない)。
- ソースの束の変異 8 件 (tarball を抜く・ラッパーを抜く・ラッパーを変える・tarball を変える・別のコミットの tarball に差し替える・目録にないファイル・レシピの中身・パッチ)。
- `assets-dist.py` の往復 1 件 (pack → unpack → check、ソースの束から 1 つ抜く)。表示 1 件。リポジトリの実物 4 件 (engines.json・生成した表示・manifest・作ってあれば本物の束)。

本物のファイルでも 7 つの変異を 1 つずつ入れて `check` が落ちることを確かめ、戻して通ることを確かめた:
(1) `engines.json` の sha256 を 1 字変える (3 つの NG)。(2) リポジトリのライセンス文を消す。(3) 束のライセンス文を消す。(4) ソースの束のラッパーを抜く (バイナリとソースが対応しない)。(5) ソースの束の上流の tarball を抜く。(6) 束の WASM の 1 バイトを変える。(7) 束の glue に `eval("1");` を足す。

## F2 に送ること

- 98fmplayer・再サンプルのライブラリ・libopna を `engines.json` の上流に足すときは、`pin` で固定し、**サブディレクトリごとのライセンス**を原文で確かめる (§8 の「各サブディレクトリのライセンス」)。複数のライセンスの上流なら、`license_expression` に全部入れる (検査が欠けを拒む)。ライセンス文が複数あるときは `license_path` が 1 つなので、上流の行を分ける。
- `FILE_NAME` は英数字・`.`・`_`・`-` だけの名前を通す。エンジンが付属ファイル用のサブディレクトリを持つなら、`outputs`・`assets` の表記 (今はファイル名のみ) を F2a が広げる。
- 状態 API を持つ WASM の `-sEXPORTED_RUNTIME_METHODS=HEAP16` の書き方を `ymfm-probe/build.sh` に例として置いた (`module.HEAP16` で読める)。
- 上流の C が `assert` を使うと、作業ディレクトリの絶対パスが WASM に入る (再現しなくなる)。`build-in-container.sh` は作業ディレクトリを `/tmp/fm-audio-work` に固定している。変えない。
- メモリの上限 (`-sMAXIMUM_MEMORY`) は全エンジン共通の 256 MiB。曲を読む F2a が実測してから、エンジンごとに絞るか決める。
- 束の Worker・Worklet の JS は、エンジンの `assets` に書いて、`apps/fm-audio/<id>/` に置くと束に入る。TS が正本になる F2b では、ビルドの段で生成するか、`assets` を別の置き場から引くかを決める (今は `.js` の手書き)。

## 確かめられなかったこと

- 実機 (HTTPS) の聴き取り。headless Chrome の AudioWorklet が PCM を受け取って `process()` で出力した量と大きさは測ったが、スピーカーからの音は聞いていない。
- Firefox・Safari での module Worker・AudioWorklet・`wasm-unsafe-eval` (Chrome 139 だけで測った。Safari の `wasm-unsafe-eval` の扱いは未確認)。
- 本物の Caddy (インストーラが入れる版) ではなく、同じ設定の Caddy 2.8 で測った。応答のヘッダは `80-caddy.sh` の「アプリの handle」と同じだが、`caddy_proxy_handle` 経由の経路は通していない。
- 他のエンジン (libvgm・mdxmini など) のビルド。F0 の範囲は ymfm の 1 つだけ。
- ソースの束の「同じバイトの tar+gz」の再現。入力は再現するが、`pack` の gzip は同じバイトにならない。Release のたびに sha256 が変わる (manifest が持つ)。
- 配布の実際 (Release の作成・`ensure` での取得・セットアップ・dev へ展開)。Release を切っていないので、`unpack` までをローカルの往復で確かめた。

## 親に聞きたいこと

1. manifest を最初は `apps/fm-audio/` に置き、Release の手順の中で直下に移す、で良いか。あるいは Release の許可が出てから、直下に置く 1 つのコミットに分けるか (どちらでも手順は `docs/fm-audio.md` にある)。
2. `ymfm-probe` を利用者の配る束に入れたままでよいか (15 KB)。F13 の再測定に使える利点と、使い道のないファイルを配る欠点がある。外すなら `engines.json` の `role: probe` を束から外す形にする (`assemble` に 1 行)。
3. ソースの束にビルドの道具 (`scripts/fm-audio/{fm_audio.py,build.sh,build-in-container.sh}`) のコピーを入れた。道具を直すたびにソースの束が変わる (入力の digest には入れていない)。これで良いか。

## レビュー役に特に見てほしい点

- `fm_audio.py` の `check_engines`・`check_bundle`・`check_sources`・`verify_tarball`: **sha256 とコミットとライセンス文の検めが、展開より前**になっているか (取得・コンテナの中の二重の検め)。`tarball_member` が tarball を**展開せず読むだけ**で、パスの穴が無いか。
- `build.sh` の `docker run` の隔離 (`--network none`・`--read-only`・`--cap-drop ALL`・`--user`・`/src` と `/upstream` が読み取り専用・`/out` だけが書ける) が足りているか。コンテナの中の `tar -xzf` は検めた tarball だけを `--no-same-owner --no-same-permissions` で展開する。
- `csp-probe.mjs` の Caddy が `--network host` (127.0.0.1 だけに `bind`) と `NET_BIND_SERVICE` だけを足す点。Caddy のバイナリがファイルのケイパビリティを持つので、`--cap-drop ALL` だけでは `exec` が通らない。
- ライセンスの表示 (`THIRD_PARTY_NOTICES.txt`) の文言が、BSD-3 の「バイナリの再配布では表示を載せる」を満たしているか。ソースの入手先は Release の資産の名前 (tag は manifest が持つ) で、Release が無いうちは入手先が実在しない (F0 の完了後の Release で実在する)。
- 検査の `EVAL_USE` の正規表現が、Emscripten のほかの出力 (`-sDYNAMIC_EXECUTION=0` でも残りうる語) で誤って落ちないか。今の glue では出ない。F2 以降で誤判定が出たら、検査を直す。

## レビュー後の直し (2026-11-14)

読むだけのレビュー役 (供給網・隔離・CSP を自分で再現) の指摘のうち、コミットを止めるものは 0 件でした。次を直しました (A = 直す、B = 好みの範囲のうち直したもの)。

| 指摘 | 直したこと | 確かめ方 |
| --- | --- | --- |
| A1 ソースの束が単独で作り直せない | 束の配置を**リポジトリと同じ**にした (`apps/fm-audio/` に `engines.json`・`<id>/`・`licenses/`・`.cache/upstream/` の検めた tarball・表示、`scripts/fm-audio/` にビルドの道具、直下に `BUILD.txt`・`SOURCES.json`)。`fm_audio.py` の `REPO` は自分の位置から決まるので、展開した場所でそのまま `build.sh` が通る。tarball は `.cache/upstream/` に入れたので、取得は束の中のキャッシュから (ネットワーク不要) | **実機で 1 回**: 本物の束を `assets-dist.py pack` → `unpack` し、展開した木で `bash scripts/fm-audio/build.sh` を流して、`ymfm-probe.wasm` が束のものと**同じバイト**、`bundle.json` も同じになった (最終の束で再確認)。試験 5 件 (展開した木で engines.json・表示・`check`・束との突き合わせが通る。記録だけの docker で build.sh が展開した木の `/src`・`/build-in-container.sh` をマウントする。ビルドの道具が束から抜けた・変わったら落ちる) |
| A2 部分ビルドが 2 エンジンで落ちる | `check`・`check_bundle` に対象のエンジンの id (`only`) を渡せる。部分ビルドの束・表示・ライセンス文・ソースの束はその id だけ。`build.sh <id>…` の最後の `check` はその id だけを求める。id なしの全体の `check` は足りないエンジンで落ちる | 試験 5 件 (2 エンジンの fixture で 1 つだけビルドして通る・全体の `check` は「束に engine second-engine がありません」・指定していないエンジンを求めると落ちる・`engines.json` にない id を拒む) |
| A3 Emscripten の実行時の表示が無い | 取り込まれる部分を、リンカの map (`-Wl,-Map`) で確かめた: `libc.a` (`abort`・`emscripten_get_heap_size`・`__errno_location`)・`libemmalloc.a`・`libcompiler_rt.a` の `stack_ops`・`libc++-noexcept.a` の `new`・`libc++abi-noexcept.a` の `cxa_handlers`・`libnoexit.a`。グルー (`.mjs`) は Emscripten が作る JS。**個別には確かめず、5 つ (emscripten・musl・libc++・libc++abi・compiler-rt) を入るものとして**、`engines.json` の `toolchain.runtime` に名前・ライセンス (SPDX)・著作権・イメージの中の位置・原文・sha256 を持たせ、`notices` の「Emscripten の実行時の部品」の節に載せた。原文は Emscripten 4.0.10 のイメージのファイルそのもの (`/emsdk/upstream/emscripten/LICENSE` ・`system/lib/libc/musl/COPYRIGHT`・`libcxx`・`libcxxabi`・`compiler-rt` の `LICENSE.TXT`)。**ビルドのたびにコンテナの中で、イメージのファイルの sha256 が `engines.json` と同じことを検める** (plan の `runtime` 行) | 実機で `build.sh` が 5 行とも `OK`。`check` が runtime の欠け・原文の欠け/変更・許さないライセンス・束のライセンス文の欠けを拒む (試験 7 件) |
| A4 通知の文言が成り立たない | 「Release に、資産 … として置きます」「セットアップがその束を展開した場所にも同じ内容があります」と、Release 後に真になる書き方にした。最初の Release の手順に**文面が真になったことの確認** (資産がある・`ensure` が通る・展開した木で `build.sh` が通り `bundle.json` が同じ・F5 の前にソース提供の道を決める) を足した | `docs/fm-audio.md` |
| A5 方針が実装と食い違う | 方針の §3.4 (配置・`notices.py` → `fm_audio.py`・manifest・`fm-audio-sources-*.tar.gz` → `fm-audio-sources.tar.gz`・番人 ③)・§5 の F0 の行・§6 の F0 の骨子を実装に合わせた。実行時の部品の 1 項目を足した | 方針 |
| A6 隔離の旗が試験で守られていない | `fm_audio.py` に静的な検査 `check_build_isolation` (必須の旗・書き込めるマウントが `/out` だけ・`:ro` の 4 つ・`--pids-limit`・docker.sock など禁止) と `check_container_script` (sha256 の検めが展開・パッチ・実行の前・plan の 3 種の行・作業ディレクトリの固定・`</dev/null`) を足し、`check` の 7 つ目の番人にした | 試験 9 件 + **本物の `build.sh` に 1 つずつ変異を入れて落ちることを確かめ、戻して通る**: `--network none`・`--read-only`・`--cap-drop ALL`・`--security-opt`・`--pids-limit`・`--user` を外す・`/src` から `:ro` を外す・tarball の sha256 の検めを消す・作業ディレクトリを `mktemp` にする |
| A7 `assemble` がリンクをたどる | `reject_links` が `/out` 以下を `lstat` で全部調べ、シンボリックリンク (ファイルもディレクトリも)・特殊ファイルを拒む | 試験 5 件 (出力の位置のリンク・ディレクトリのリンク・出力の外れのリンク・FIFO・通常のファイルは通る。拒んだとき秘密のファイルの中身が束に無い) |
| B1 取得の上限 | `download` は https と `github.com`・`codeload.github.com`・`objects.githubusercontent.com` だけ (リダイレクト先も。実物の流れは `github.com` → `codeload.github.com` の 302)・64 MiB・300 秒。`pin` のライセンス読みは 1 MiB まで。失敗したときの `.partial` を消す | 試験 8 件 |
| B2 | `--pids-limit 512`。コンテナ名は `fm-audio-build-$$` にして 2 本の同時でも衝突しない (固定名を保つ理由が無いので一意にした) | 静的な検査・文書 |
| B4 | `bash build.sh </dev/null` | 静的な検査 |
| B5 | 入力の digest に `build-in-container.sh` を入れた (作業ディレクトリ・キャッシュがバイトを左右する) | 試験 2 件 |
| B7 | CSP の実測に 1 項目: 非 secure context で `typeof AudioWorkletNode` は定義されたまま、`'audioWorklet' in AudioContext.prototype` だけが偽 (secure context では両方真) | `csp-probe.mjs` 13 項目 OK |
| B10 | `docs/fm-audio.md` の「次を足す」に `test_assets_dist.py` の `test_the_manifests_at_the_root_are_the_four` の更新を足した。「書けるのは出力の 1 つだけ」を事実 (コンテナの中の `/tmp` の tmpfs 2 GiB も書ける) に直した | 文書 |

最終の確かめ (コミット前): `unittest discover -s scripts/tests`・`check-shell.sh`・`check-settings-registry.sh`・doc-links・code-doc-refs・`assets-dist.py verify` (4 つの manifest)・`fm_audio.py check`・`notices --check`・`csp-probe.mjs` (13 項目)・ビルドを 2 回流して WASM と `bundle.json` が同じバイト・ソースの束の単独の再ビルド。

## 次の段へ (直さず、記録)

- **B3** `cmd_pin` は `engines.json` を整形し直して書く (キーの順は保つが、手で書いた整形は失われる)。F2 で上流を足すときは差分を見る。
- **B6** `EVAL_USE` の網は粗い (`(0,eval)`・`window['eval']`・`Function(変数)`・`.constructor('…')`・`setTimeout('…')`・`import(blob:…)`・`importScripts(…)` は見逃す)。**便利な早期警告**と位置づけ、文書に書いた。実際の防御は CSP で、`'unsafe-eval'` が無いことは実測で確かめている。
- **B8** CSP の実測の Caddy は `--network host` (127.0.0.1 にだけ `bind`)。文書に書いた。
- **B9** `pack` した tar はユーザー名・mtime を持ち、再 pack で sha256 が変わる (manifest が持つ値は pack のたびに変わる)。
- **F2 以降へ**:
  - 複数ライセンスの上流 (98fmplayer のサブディレクトリごと) は上流の行を分ける。分けても `check` が全部を拒むかを、実物で確かめる。
  - 再ビルドして `bundle.json` の sha256 と比べる再現の検証 (`build.sh --verify`) を、F5 の GPL の前に入れる (今は手で確かめた)。
  - **F5 の libvgm (GPL) の前に、ソース提供の経路を決める**: `sskrc/RAG-System-2` の公開状態の確認・GPL のバイナリの受け手がソースを取れる経路・書面による申し出。
  - メモリ上限 256 MiB を F2a で実測し直す。
  - Safari と Firefox は未確認。
  - `role: probe` のエンジンをビューアの本番の一覧に出さない仕掛け (F2)。
  - 実行時の MIT などの表示 (A3) は今のビルドで取り込まれる 5 つ。エンジンが使う libc の関数が増えたら、map を取り直して `covers` を直す。
  - 部分ビルドの `check` (A2) は部分ビルドのソースの束も部分にする (全エンジンの `check_engines` は、展開した木で全エンジンのディレクトリを求めるので、Release の束は全部を作った束にする)。
