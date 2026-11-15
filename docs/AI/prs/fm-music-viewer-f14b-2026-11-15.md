# FM 音源ビューア F14b: `.mgs` に MGSDRV を同梱した (2026-11-15)

方針: [fm-compat-preview-2026-11-15.md](../plan/open/fm-compat-preview-2026-11-15.md) の F14b (利用者の決め: **MGSDRV だけ原本のバイナリを同梱する。ほかの `.mpk` `.mbm` `.opx` `.bgm` は条件が見つからないので同梱しない**)・調査 [fm-compat-preview-2026-11-15.md](../research/open/fm-compat-preview-2026-11-15.md) の §5.1。前: [F7](fm-music-viewer-f7-2026-11-15.md) (`KSS_DRIVERS_BUNDLED = false` で `.kss` だけ claim していた)。
**実装・検証まで。耳での確認は F13 (聴いていない)。Release・タグは作っていない。**

## 配布条件を原文で確かめた

`https://gigamix.hatenablog.com/entry/mgsdrv/` (MSX Club Gigamix の MGSDRV のページ。2026-11-15 に取得・ページの表示は 2026-10-25) の「MGSDRVの組み込みライセンス」を読んだ。条件は原文で書かれている:

- 「ライセンス料金は無料です」(販売でも無償でも)。
- 「プログラムを改造した形で組み込むことは禁じます」(MGSDRV.COM を改変しない)。「ROMカートリッジ化のような『DOS用のファイルから何からの固定化されたバイナリデータへの変換作業』は改造に含まない」。**「libkss の実装についても『固定化されたバイナリデータへの変換作業』とみなしますので、libkss を改変なしにそのままご利用の場合については改造に含まない」**。
- テキストの同梱か、クレジット・ヘルプ・Web・マニュアルなどに「MGSDRV (C) Ain./Gigamix」(または Ⓒ) を 1 か所以上表示する。
- ソースは配らない。「新規ドライバの開発は問題ない」(オリジナルのファイルを流用・改造して新しいバイナリを作らないこと。**逆アセンブルや AI の学習・解析は認めないと書く**: この段はドライバのバイトを一切解析していない。曲の形式は第三者の公開の解析資料 mgs-format.md と MGSC の MML の文書だけから、自作の曲を書いた)。
- `*.MGS` のデータだけを配る場合はこのライセンスの対象外。

原文は `apps/fm-audio/licenses/LicenseRef-MGSDRV-gigamix.txt` に、ページの該当の節 (転載・配布 → 組み込みライセンス → ソース・機能追加 → AI のご注意) をタグだけ除いて写し、頭に URL・取得日・ページ (HTML) の sha256 (`d8681443…`) を書いた。許諾は主張しない (通知の文は事実だけで、試験が許諾を表す語を見張る)。

### 親・利用者に知らせたい事実 (止めるほどではないと判断したもの)

1. **同梱したのは kss-drivers の `mgsdrv.h` (ヘッダが「MGSDRV.COM (v3.18)」と書く 8,083 バイト) で、公式の現行 (ver.3.20・`MGSDR320.ZIP` の `MGSDRV.COM` は 8,220 バイト) ではない**。公式の ver.3.18 の配布物は今のページに無く、kss-drivers のバイトを公式のものと突き合わせて確かめることはできなかった (3.20 とは 7,354 バイトだけが並びで一致: 版が違うので当然)。libkss は MGS 用の枠が 8,192 バイトで (`KSS_set_mgsdrv` が 8192 超を断る)、8,220 バイトの 3.20 はそのままでは入らない。利用者の指示 (kss-drivers の MGSDRV のバイナリ) のとおり 3.18 にした。「原本」が kss-drivers の写しである、という前提。
2. **libkss のパッチ版を使っている**。ページが「改造に含まない」と書くのは「libkss を改変なしにそのまま」使う場合。この束の libkss は F7 の `libkss-safety.patch` (パーサの検め) を当ててある。パッチは MGSDRV のバイト列には触れない (MGS の枠の読みの上限 `0x2000 - 0x0D` と 0 埋めだけ) が、「libkss 無改造」の文言そのものには当たらない。**ドライバのバイトは 1 つも変えていない** (下の検証)。気になるなら、MGS の部分だけパッチを外す道もある (信用しない曲の穴が戻る)。
3. 条件は「MSX 向けのデジタルコンテンツ」への組み込みとして書かれている。ブラウザで MGS を鳴らす用途 (MSXplay の例が同じページに載る) は条件の文言の外ではないが、このビューアの用途を原文が名指ししているわけではない。

## 決め

| 決め | 内容 |
| --- | --- |
| 同梱の形 | libkss の `drivers/mgsdrv.h` の位置に、**kss-drivers の `mgsdrv.h` をそのまま** (`apps/fm-audio/kss/drivers/mgsdrv.h`・41,520 バイト・sha256 `2e3a3f7f…`・CRLF のまま。`.gitattributes` の `-text` で git が行末を変えない)。バイト列はそのヘッダの配列 (8,083 バイト・sha256 `6199414d…`)。kss-drivers の tarball は取らない (MGSDRV 以外の 4 つのヘッダが入っていて、ソースの束に載って Release に出る) |
| ほかのドライバ | **入れない**。`kss/build.sh` は `-DEXCLUDE_DRIVER_ALL` をやめて libkss の旗を個別に (`-DEXCLUDE_DRIVER_KINROU`・`OPX4KSS`・`MBR143`・`MPK106` (MPK 1.03 も同じ旗))。`kss/drivers/` には `mgsdrv.h` しか無いので、旗を 1 つ忘れるとヘッダが見つからずビルドが落ちる。その 4 つの形式の曲は `UNSUPPORTED` のまま (ページは外から与えない) |
| 外から差し替えない | `fm98_kss_set_driver(0, …)` は `FM98_ERR_ARG`。`fm98_kss_drivers()` は最初から bit 0 が立つ。MGSDRV が入っているかは wrapper が libkss と同じ旗 (`EXCLUDE_DRIVER_ALL`・`EXCLUDE_DRIVER_MGSDRV`) から決める (ネイティブの試験の build も同じ) |
| 無改造の証し | (1) ヘッダ・sha256 を `engines.json` (`upstreams.mgsdrv.vendored`) と `build.sh` の 2 か所に持ち、`build.sh` は読ませる前に `sha256sum --check` (ずれたらビルドが落ちる)・2 つが同じことは `test_fm_audio_kss.py`。(2) **`kss.wasm` のメモリの中に 8,083 バイトが 1 つ・元のまま**ある (`kss-engine.test.mjs`: 読み込み直後のメモリを数える。WASM のファイルは 0 の長い続きを省いて持つので、ファイルの上では途切れて見えるが、読み込んだあとは元のバイト列: `kss.wasm` を grep しても見つからないのはそのため)。(3) PCM が、ヘッダを**別の読み方**で読んだ `mgsdrv.bin` を与えた、パッチ無しのネイティブの libkss と 1 バイトも違わない |
| `fm_audio.py` の足し (`vendored`) | 上流の行に「1 ファイルをそのまま持つ」形を足した (`is_vendored`・`check_vendored`): tarball・`sha256`・`license_file`・`patches` を持たず、`vendored` (ファイルの位置・sha256・大きさ・元の repo の中の名前・取り出した commit の tarball の sha256 (記録)) と、条件を読んだページの URL と日 (`license_source`) を持つ。ファイルはエンジンのディレクトリの中なので、入力の digest とソースの束には自動で入る (tarball の取得・計画の行・ソースの束の tarball の確かめは飛ばす)。既存の上流の動きは変えていない (`test_fm_audio.py` の `VendoredUpstream` 9 件) |
| 通知 | `engines.json` に上流 `mgsdrv` (名前 MGSDRV・著作権 `MGSDRV (C) Ain./Gigamix`・ライセンス `LicenseRef-MGSDRV`・変更なし・出どころ 5 文: 何が入っているか・ファイルの由来 (kss-drivers のコミット)・配布条件と取得日・MGSDRV 以外は入っていないこと・v3.18 と最新 ver.3.20 の違い・許諾は主張しない)。libkss の出どころの文は「MGSDRV だけ含む」に直した。`THIRD_PARTY_NOTICES.txt`・`notices.json` を作り直し、**「このプレーヤーについて」に自動で出る** (実ブラウザで確かめた: 「MGSDRV (C) Ain./Gigamix」・`LicenseRef-MGSDRV`・出どころの文・原文へのリンクが開いて本文が返る) |
| ページ | `fmEngines.ts` の `KSS_DRIVERS_BUNDLED` を**ドライバごとの表** (`mgs` だけ true・`mpk` `opx` `bgm` `mbm` は false) に。`kss` の行は `['kss', 'mgs']` を claim。`.mbm` `.mpk` `.opx` `.bgm` は claim しない (`.bgm` の `sniff` は F7 のまま) |
| サーバー | `.mgs` の `FORMATS` の行 (`song("mgs")`) は F12 で入っていた。足したのは**曲名の読み**: `rag_core::song_text` に `looks_like_mgs` (`MGS`・3 文字の版・CR LF・題・CR LF・0x1A) と `mgs_lines` (題。libkss と同じく最初の CR まで)・`reads_text` が `mgs` を含む・`song_tags::read` が拡張子で PMD と MGS を分ける (メタデータの説明と全文検索に題が出る)。`fmSongRows.test.ts` の `NOT_YET_SNIFFED` は**変えない** (`mgs` は `.bgm` などと違い、拡張子が自分のものなので表の `song` の行で足りる。試験が通る) |

## 自作の MGS の曲

MGSDRV の曲は作者の MML コンパイラ (MGSC.COM) で作るが、MGSC は使わず (配布物の著作権は Ain/GIGAMIX)、公開の解析資料 mgs-format.md (digital-sound-antiques/mgsc) の構造から `song-builder.mjs` の `buildMgs` で手書きした: テキストのブロック・バイナリのヘッダ (0 の印・旗・テンポ・18 本のトラックの位置)・トラック 0 (SCC の波)・トラック (1〜3 が PSG・4〜8 が SCC・9 以降が FM。MGSC の文書の割り当て)。曲は `mgsThreeTracks` (PSG・SCC・FM の 3 本の旋律)・`mgsRhythm` (OPLL のリズム・モード 1)。**どのチップが鳴るかは、ミュートで音が変わることで確かめた** (PSG・SCC・OPLL のそれぞれを止めると別の音になる)。誰の曲でもない。

## 検証

- **PCM は参照と同じバイト**: MGS の自作の曲 4 つ (PSG・SCC・FM の 3 本 (4 秒)・PSG を止めた 2 秒・SCC と OPLL を止めた 2 秒・OPLL のリズムの 3 秒) の WASM の PCM が、**パッチ無しのネイティブの libkss そのもの** (`ref`) に MGSDRV のバイトを**ファイルで**与えた出力と 1 バイトも違わない (`golden-kss.json` の `mgs-*` 4 行。`ref` は MGSDRV を持たず、ヘッダを別の道 (`mgsdrv-bytes.mjs`) で読んだ `mgsdrv.bin` を渡される。WASM は組み込みのバイトで鳴らす: 2 つが同じ PCM になるのは、組み込みのバイトがそのバイトのとき)。ゴールデンは `ref` が作り、WASM が作ることはない。7 つの既存のゴールデンは 1 バイトも変わらない。
- **ページのコアとセッションも同じ**: vitest の `kssEngine.test.ts` が、`PmdCore` の描いた 4 秒の sha256 がゴールデンと同じこと・`EngineSession` のブロックがその先頭と同じことを見る (MGS の曲は曲が止まったと言うので、セッションは 4 秒より手前で終わる)。
- **MGSDRV 以外の 4 つのドライバが入っていないこと**: (a) `fm98_kss_drivers()` が 1 (bit 0 だけ)・MPK と MBM の曲は `UNSUPPORTED`。(b) 展開した kss-drivers があれば (`FM_AUDIO_KSS_DRIVER_HEADERS`)、KINROU5・MBR143・MPK 1.03/1.06・OPX4KSS のバイト (32 バイトを 256 ごと) が WASM のメモリのどこにも無い。(c) 旗を 1 つ外すとビルドが落ちる (4 つとも `gcc -fsyntax-only` で確かめた: `drivers/kinrou5.h` などが見つからない)。
- **無改造**: `kss.wasm` のメモリの中に 8,083 バイトが 1 つ・元のまま (試験が数える)・`kss/build.sh` の sha256 の確かめ・`engines.json` の `vendored.sha256`・`fm_audio.py check`。ヘッダを 1 ビット変えると (`0x9d` → `0x9c`): `fm_audio.py check` が「vendored のファイルの sha256 が違います」・`build.sh` の `sha256sum --check` が落ち・`test_fm_audio_kss.py` の 4 件と `kss-engine.test.mjs` の「メモリに元のバイトが 1 つ」の 1 件が落ちる (変異 M3)。
- **試験の件数**: `kss-engine.test.mjs` **61 件 (60 通過・1 件 skip = `FM_AUDIO_KSS_DRIVERS` が無いと流れない MGS 以外のドライバの曲)**・Python `test_fm_audio_kss.py` 24 件 (新しい 5 件: 旗とヘッダの置き場・無改造のファイルとその sha256・条件の原文・MGSDRV の出どころの文・同梱は外から差し替えない)・`test_fm_audio.py` に `VendoredUpstream` 9 件 (`test_fm_audio*.py` 278 件のうち、**この写しの束が KSS だけのため落ちる 2 件** (`test_fm_audio.RealEngines.test_the_built_bundle_and_its_sources_pass`・`test_fm_audio_rhythm.TheBuiltBundle`: 束に ymfm-probe・pmd・fmp・mdx・サンプルが無い。F7 と同じ) 以外は通る)・Rust `rag-core` 306 件・`fs` 1,503 件 (新しい試験 4 件: `song_text` の MGS の題・MGS でない形・panic も増加も無い・`song_tags` の MGS。`metadata_extractor` の試験に `.mgs` の説明を追記) 通過・**frontend-web の vitest は全体を 1 回: 295 ファイル 2,637 件通過 (4 ファイル 36 件は元から skip)・`tsc` 0 件・eslint は変えた所に 0 件**。前の段で一部だけ流して取り込み後に落ちたのと同じ形を避けるため、**vitest は最後に全体で流し直した** (途中の 2 回は `fmEngines.test.ts`・`kssEngine.test.ts` の「mgs は claim しない・ドライバが無いと unsupported」が落ちた (その 2 件を直した) のと、機械が忙しいときの 5 秒の時間切れ (`chatMount`・`breakpoints`・`voxParser`) で、流し直すと通る)。もう 1 件は自分の試験の誤り: 曲が止まったと言う MGS はセッションが 4 秒より手前で終わるので、4 秒のゴールデンと比べていた。コアの 4 秒がゴールデン・セッションがその先頭、に直した)。
- **fuzz (ネイティブ・ASan+UBSan・`shift-base` だけ外す・MGSDRV は組み込み)**: **構造を持つ MGS の生成** (`fuzz.inc` の `make_mgs` を作り直した: テキストのブロック (版・題・CR LF・0x1A の欠け)・バイナリのヘッダ (印・旗 (圧縮のビット)・テンポ 57〜2047 の外・18 本の位置を「ヘッダの中・ほかの位置・ファイルの外・0」に)・トラック 0 (`@v` `@#` `@e` `@r` `@s` 調律 `@m` を、長さが正しいものと壊れたもので)・トラック 1〜17 (音符・休符・ループの `57`/`58`/`59` の位置を中・ファイル・どこでも・テンポの 48 バイトの表・`y` の登録・音量・デチューン・リズムの bit)・尾と切り) と `--only mgs`。**種 4101・4202・4303・4404 (`--only mgs`)・各 900 件 (3,600 件) と、種 5101 (`--structured 85`・MGS 2 曲と KSS 1 曲のシード・MPK・OPX・BGM・MBM も混ぜる) の 900 件**。読めた曲は 898・897・899・900・578 件・呼び出しは 1 種あたり 9,000〜14,000 回・**サニタイザの報告 0・ハング 0**。構造を持つ MGS の曲のうち音を出すものは約 44% (別の plain の build で 300 件ずつ 2 種: 134 と 129 件。ASan の run のあとに足した数え方)。「0」は流した件数の下限で、穴が無い証明ではない。最初に流した 7 種の run は、`measure` の長い呼び出し (90 秒分) が 1 件あたり 1.2 秒かかって 1 種が 20 分を越えるので止め、**長い `measure` を稀にした** (`fuzz.inc` の 2 行) 上で流し直した (止めた run は 1 つも終わっていない: 報告は無し)。
- **変異 (穴に効くもの 5 件)**: **M1** `driver_given[DRV_MGS]` の初期値を 0 に (MGS を組み込んでいないと言う) → WASM を作り直して `kss-engine.test.mjs`: **13 件落ちる** (drivers が 1 でない・メモリの検め・外から差し替えの試験・MGS のゴールデン 4 件ほか)。**M2** `set_driver(0, …)` を断る 1 行を消す → **1 件落ちる** (外から差し替えられない試験)。**M3** ヘッダを 1 ビット変える (上の「無改造」の行) → 落ちる (Python 4 件・Node 2 件・`fm_audio.py check`・`build.sh`)。**M4** `-DEXCLUDE_DRIVER_…` を 1 つ外す (4 つとも) → 該当のヘッダが無くてビルドが落ちる。**M5** F7 の `libkss-safety.patch` の MGS の枠の読みの上限 (`0x2000 - 0x0D`) を戻す (13 バイト先まで読む) → **ASan の fuzz が 1 件目で `global-buffer-overflow` (READ of size 8192・`MGSDRV` の 0 バイト先) を報告する** (F7 ではドライバを与えたときだけ届いた穴で、いま MGS は組み込みなので既定の fuzz が届く)。M1・M2 は WASM を `build.sh` で作り直して確かめ、そのあと元に戻して作り直した。
- **同じバイト (2 回ビルド)**: `build.sh kss` を 2 回流して `kss.wasm` (117,894 バイト) **`9eb05b8609159493a98ef547848df57810d5abcea6c7c5f8bad581e5c2022a64`**・`kss.mjs` `07e84815…`・`bundle.json`・`THIRD_PARTY_NOTICES.txt`・`notices.json` が 1 バイトも違わない。`fm_audio.py check kss`・`notices --check` OK。`assets-dist.py verify` は NG のまま (最初の Release の前で F0・F3・F7 と同じ)。
- **実ブラウザ** (`source-probe.mjs --only kss`): secure・plain とも **14/14**: `.mgs` が FM ビューアで開く (KSS・PSG1・SCC5・題がバーに)・ファイルも ドライバも頼まない (`__loads` に 1 回・付属 0・`relative` 0)・「このプレイヤーについて」に **「MGSDRV (C) Ain./Gigamix」・`LicenseRef-MGSDRV`・改造しないまま・kss-drivers のコミット・「KINROU5・MPK・OPX4KSS・MoonBlaster」**・原文のリンクが開いて「MGSDRVの組み込みライセンス」の本文が返る・テキストの `.mgs` は「形式として読めませんでした」・`.mpk` `.opx` `.mbm` `.bgm` は FM ビューアで開かない (従来どおり)。コンソールのエラー 0。
- 構造: `kss/wrapper.c` は MGSDRV を組み込む旗 (`FM98_MGSDRV_BUNDLED`) を libkss と同じ旗から決めるので、ネイティブの試験の build (`native/build.sh`) も同じ旗で同じ形になる。

## 見つけた穴

**MGS の曲の読みに新しい穴は見つからなかった** (F7 で直した 3 つ (`0x2000 - 0x0D`・`KSS_DATA_TAIL`・アドレスの 16 ビット) が、MGS を 900 件 ×4 種で踏む形のまま効く。M5 はその 1 つ)。MGSDRV (Z80) は音の作業量を越えて走れない (F7 の読みのまま)。

## 見られなかったこと

- **耳の確認は F13**: 聴いていない。自作の曲 (3 本の旋律・リズム) は鳴ることをミュートで確かめただけ。**実在の `.mgs` の曲は 1 つも手元に無い** (MGSC の配布物は使っていない)。MGS の MML の機能のうち自作の曲が通っていないもの (ループ・マクロ・エンベロープ・`@e`・ビブラート・SCC の波形の多様さ・MGS の圧縮版 `A13` など) は、構造だけの fuzz でしか触れていない。
- **公式の MGSDRV (v3.18) との突き合わせ**: v3.18 の公式の配布物が今は無く、kss-drivers のバイトが公式のものと同じかは確かめていない (上の 1)。
- `ref` と WASM を同じ MGSDRV で比べているので、「MGSDRV が正しく鳴らしているか」は libkss の正しさに寄る (F7 の 7 つの曲と同じ前提)。
- 通知の文面・条件の読み方・上の 3 つの事実が許諾の範囲かは、利用者が決めること (この文書は事実を書くだけで、許されたと言わない)。作者・Gigamix への連絡はしていない。
- フロントの細かい見た目 (「このプレイヤーについて」の文面の置き方) は後から。
