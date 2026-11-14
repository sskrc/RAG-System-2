# FM 音源ビューア F4: リズムの代替サンプル (2026-11-14)

方針: [fm-music-viewer-2026-11-14.md](../plan/open/fm-music-viewer-2026-11-14.md) の F4 (★)・§3.5・§10。前の段: [F2a](fm-music-viewer-f2a-2026-11-14.md) (口 `fm98_set_rhythm_rom` を作った)・[F2b](fm-music-viewer-f2b-2026-11-14.md) (`FmPlayer.load` の `options.rhythmRom`)・[F0](fm-music-viewer-f0-2026-11-14.md) (束・表示・検査)。
手順の本体は利用者向けの `docs/fm-audio.md` の「リズム音源の代替サンプル (F4)」の節。この文書は「何を作ったか・何が決まったか・何が残ったか」の記録です。
**Release は切っていません。** ★の段なので、実装のあと読むだけのレビュー役が見て、指摘 (下の「レビュー後の直し」) を直してからコミットした。方針の進捗表の F4 の ✅ は付けていません (親が付ける)。

## 作ったもの

| 場所 | 中身 |
| --- | --- |
| `apps/fm-audio/rhythm/synth.py` | リズム 6 音の合成と ADPCM-A のエンコード。標準ライブラリだけ・整数の計算だけ。ファイルを読む呼び出しを持たない。CC0 の宣言が冒頭にある |
| `apps/fm-audio/rhythm/ym2608-rhythm-cc0.bin` | できた 8192 バイトのイメージ。sha256 `75bbaec5aff714a1239541e6b50a73325ea391c4e69350bd936334c154ec8bfc` |
| `apps/fm-audio/licenses/CC0-1.0-rhythm-rom.txt` | CC0 1.0 Universal の原文 (Debian の `/usr/share/common-licenses/CC0-1.0` と同じバイト。sha256 `a2010f343487d3f7618affe54f789f5487602331c0a8d03f49e9a7c547cf0499`) |
| `apps/fm-audio/engines.json` | 新しい表 `samples` に行 `rhythm-rom` (ライセンス・イメージと script の sha256・大きさ・束での置き場・使うエンジン `pmd`) |
| `scripts/fm-audio/fm_audio.py` | `samples` の検査・表示 (`THIRD_PARTY_NOTICES.txt` と `notices.json` の `samples`)・束 (`samples/`)・ソースの束 (script・イメージ・原文) への載せ方と検査 (最小の拡張。下の「`fm_audio.py` の変更」) |
| `apps/fm-audio/THIRD_PARTY_NOTICES.txt` `notices.json` | `fm_audio.py notices` で作り直した。**PMD・98fmplayer の項には触れていない** (差分は新しい節の挿入だけ) |
| `apps/fm-audio/pmd/wrapper.c` | `fm98_set_rhythm_rom` が、**全部が同じ 1 バイトのファイル**を `FORMAT` で断る (`rom_is_blank`)。WASM は 132,850 → 132,907 バイト。ほかは変えていない |
| `scripts/tests/test_fm_audio_rhythm.py` | Python の試験 64 件 |
| `scripts/fm-audio/pmd-test/rhythm-rom.test.mjs` `rhythm-golden.json` | Node の試験 40 件と、PCM の hash 2 つ |
| `scripts/tests/test_fm_audio_pmd.py` | 上の Node の試験を流す 1 件と、口の検めの順序 (断る→写す) を見張る 1 件を足した |
| `docs/fm-audio.md` | 「リズム音源の代替サンプル (F4)」の節・場所の表・ライセンスの扱いの 1 項目 |

## 利用者の確認の状況 (CC0 について)

- **利用者が確認したのは「リズム ROM は代替サンプルを自作する」(設計 §10.1) まで**。設計 §10.2 の 3 行目 (リズム ROM の 3 つの案 — 合成で作る・ROM 互換のイメージにする・曲と同じフォルダの `ym2608_adpcm_rom.bin` を任意で読む — を F4 の前に利用者に確かめる) の確認は、この記録の時点で見当たらない。3 つの案は、方針 §3.5 の既定の案のままこの段が採った。
- **CC0 は設計 §3.5 の案で、利用者が CC0 を望んだ記録は無い**。`synth.py` の冒頭・`engines.json` の行・`CC0-1.0-rhythm-rom.txt`・表示に CC0 の宣言があるが、**CC0 の宣言は撤回できない行為なので、このままにするかは、親が利用者に確認する** (確認が取れるまで、Release にこのイメージを載せない)。別のライセンスや宣言に替える場合は、`engines.json` の行の `license`・`license_path`・`copyright`、`licenses/` の原文、`synth.py` の冒頭、試験 (`test_fm_audio_rhythm.py` の `Notices`・`EnginesJson`・`NothingGetsIn.test_it_says_it_is_cc0…`) を同時に直す。

## 決めたこと

### 1. イメージは別ファイルで束に入れる (エンジンに内蔵しない)

方針 §3.4 の束 (`fm-audio.tar.gz`) の `samples/ym2608-rhythm-cc0.bin` に置く。`pmd.wasm` には埋め込まない。理由:

1. **口が 1 つで済む**。利用者の ROM を置くときも、既定のイメージを使うときも、ページが 8192 バイトを `fm98_set_rhythm_rom` に渡す (F2b がすでに `options.rhythmRom` を持つ)。内蔵にすると「内蔵を使う」「利用者のを使う」の 2 つの口と状態が要る。
2. **ライセンスが混ざらない**。WASM は BSD-2-Clause (98fmplayer)・イメージは CC0 で、別々に表示できる。内蔵すると `pmd` の `license_expression` に CC0 を足す。
3. **F2a のゴールデンが変わらない**。ROM を渡さなければリズムは無音のまま (F2a の取り決め)。内蔵を既定にすると LOFI5 のゴールデンが変わる。
4. **FMP (F3) のエンジンと共有できる** (FMP も同じ `fmplayer_drum_rom_load` を呼ぶ)。

`engines.json` の表の名前は **`samples`** にした (方針 §3.5 は「`assets` の行」と書いた)。エンジンの行に `assets` (エンジンのディレクトリの Worker など) がすでにあり、同じ語が 2 つの意味になるのを避けた。

### 2. 利用者の ROM への置き換えの口

- 口は `fm98_set_rhythm_rom(ptr, 8192)` の 1 つ。**エンジンは出どころを区別しない**。ページが「既定のイメージ」か「曲と同じフォルダの `ym2608_adpcm_rom.bin`」のどちらかを渡す。
- **ページの規則** (F2c の人への引き継ぎ。ここでは実装していない): (a) 曲ごとに、曲と同じフォルダの `ym2608_adpcm_rom.bin` を `relative` API で引く。(b) **ちょうど 8192 バイトのときだけ**渡す。それ以外 (空・サイズ違い) は**捨てて既定を使う** (エンジンの `len == 0` は「外す」で、空のファイルを渡すと既定まで外れて無音になるため)。(c) **`load` のたびに ROM を渡す** (F2b の `rhythmRom` は最初の `load` だけが言い、`undefined` なら前のままなので、曲を替えて利用者の ROM が無くなったときは既定を渡し直さないと前の曲の利用者の ROM が残る)。(d) エンジンが `FORMAT`・`SIZE` を返したら、既定を渡し直して注記を出す。
- **エンジンの検め** (`wrapper.c`。順序は試験が見張る): サイズが 8192 でない → `SIZE` (`len` 0 は「外す」で成功)・ポインタがバッファの外・バッファからはみ出す → `ARG`・**全部が同じ 1 バイト → `FORMAT`**。**断ったときは前の ROM が残る** (写す前に断る)。
  「形式」の検めを 1 バイト値の一様に絞った理由: 実機の ROM に見出しも署名も無い (4 ビットの値が並ぶだけ) ので、見出しで「別の種類のファイル」を見分けられない (WAV・Ogg・zip の見出しを持つ 8192 バイトも、ノイズとして復号される。試験で固定した)。ただ、**0 で埋めた空のダンプは無音でなく鋸波になる** (F2a の実測: 同じ値が続くと復号が増え続ける) ので、ここだけは ROM として扱わない。
- **実物のファイルの内容を repo に持たない・ログに出さない**: repo に実機の ROM のバイトは無い (試験は合成の ROM だけを使う)。エンジンの WASM はファイルにもログにも書けない (Node の試験が WASM の import に `fd_write` などが無いことを確かめる)。ページのエラー表示には**バイト列を出さない**こと (サイズと理由だけ) を F2c に引き継ぐ。

### 3. 実機の ROM のバイト・録音・機械的な写しを入力にしていない (著作権)

- 波形は**計算だけ**で作る (下の「波形の作り方」)。入力はパラメータと乱数の種だけ。
- `synth.py` は**ファイルを読まず、引数は書き出す先だけ**。試験 (`NothingGetsIn`) が AST で見張る: import は標準ライブラリの許す一覧だけ・`open`/`read*`/`run`/`eval` などの呼び出しが無い・書き出しが 1 か所・8 バイト以上の bytes リテラルが無い・64 個を超える数の表が無い・実機のファイル名 (`ym2608_adpcm_rom`) を script もイメージも含まない。
- ADPCM-A の**エンコーダは自分で書いた** (ビーム探索)。**復号の式と 49 個の step の表は、チップの仕様そのもの**で、ymfm (BSD-3-Clause)・libopna (BSD-2-Clause) の両方が同じ数を持つ (表と STEP_INC は仕様の数で、`synth.py` に必要な分だけを書いた。上流のコードは写していない)。
- **実機の ROM の sha256 との突き合わせはしていない** (既知の値が無い)。代わりに、イメージが script だけから決まること (再生成と一致する・script に入力が無い) で、実物が入り込まないことを示す。

## ROM のフォーマットの事実 (上流のソースで確かめたもの)

固定した 98fmplayer (`4fa914e4…`) の `libopna/opnadrum.{h,c}`・固定した ymfm (`81aec25c…`) の `src/ymfm_opn.cpp` `src/ymfm_adpcm.cpp` を読んで確かめた。

- **大きさ**: 8192 バイト (`OPNA_ROM_SIZE 0x2000`)。1 バイトに ADPCM-A の 4 ビットが 2 つで、**上位が先** (`if (!(addr&1)) data >>= 4`)。
- **区間 (バイト)**: BD 0x0000〜0x01bf・SD 0x01c0〜0x043f・TOP 0x0440〜0x1b7f・HH 0x1b80〜0x1cff・TOM 0x1d00〜0x1f7f・RIM 0x1f80〜0x1fff。libopna の `OPNA_ROM_*_START` と、ymfm の `set_start_end` (`ymfm_opn.cpp` の 1002〜1007・1460〜1465 行) が**同じ 6 つの数**。区間は隙間なく 8192 バイトを埋める。
- **端の扱いの違い**: libopna は `(addr>>1) == end` (end = 次の始まり − 1) で止めるので**各区間の最後の 1 バイトを読まない**。ymfm は「end は inclusive」とコメントして `end + 1` で止めるので**最後の 1 バイトも読む**。→ 区間の**全部をエンコードし、最後を 0 近くに落とす**ことで、どちらのエンジンでも切れ目で鳴らない (試験: 復号の最後の 16 サンプルが ±24 以内)。
- **復号**: 区間の初めに和 = 0・step 番号 = 0 (libopna は `acc = 0; step = 0`、ymfm は発音時に 0)。`diff = (((n & 7) * 2 + 1) * STEPS[step]) >> 3` (ymfm は `/ 8` で、符号を付ける前の値なので同じ)・`n & 8` なら引く・**和は 12 ビットで折り返す** (飽和しない。ymfm のコメント "the 12-bit accumulator wraps on the ym2610 and ym2608")・`step += STEP_INC[n & 7]` を 0〜48 に収める。STEPS は 16・17・19 … 1552 の 49 個、STEP_INC は −1 −1 −1 −1 +2 +5 +7 +9。
- **再生**: libopna は `out = acc & 0xfff` の符号付き 12 ビットを 16 倍して保持し、BD・SD・TOP・HH は**各サンプルを 3 回**・TOM・RIM は**6 回**繰り返して 55467 Hz にする (つまり ROM のサンプル周波数は 18489 Hz と 9244 Hz)。ymfm は ADPCM-A を envelope 周期ごとに回し、**チャンネル 4・5 (TOM・RIM) は 2 回に 1 回** (`ymfm_opn.cpp` 1397 行付近) で、**2 つのエンジンが同じ**。→ 波形は 18489 Hz (BD〜HH)・9244 Hz (TOM・RIM) で作る。
- **音量**: PMD の既定の設定 (リズムの TL 0x30・各ドラムの音量 0x0f) で、エンジンの出力は復号した 12 ビットの値の **ちょうど 1/2** (`opna_drum_mix` の `level = (音量 ^ 0x1f) + (TL ^ 0x3f) = 31`・`co *= 15 - (level & 7)` = ×8・`co >>= 1 + (level >> 3)` = ÷16)。Node の試験が、6 音すべてでゲイン 0.5000・遅れ 0・相関 1.0000 を確かめた。
- **部屋の大きさ** (区間 = 部屋、ニブル数 = バイト × 2): BD 896 (48.5 ms)・SD 1280 (69.2 ms)・TOP 11904 (643.8 ms)・HH 768 (41.5 ms)・TOM 1280 (138.5 ms)・RIM 256 (27.7 ms)。**BD・HH・RIM は 50 ms 前後と短い** (実機のリズムがこの短さであり、区間の長さが決める)。

## 波形の作り方 (式・種・パラメータ)

**整数だけ**で作る (浮動小数点の丸めが機械で違ってバイトが変わることを防ぐ)。部品:

- **正弦**: 位相は 2³² で 1 周。4 分の 1 周に折り返し、`sin(πx/2) ≈ x·(A + x²·(B + x²·C))` (x は 0〜1、Q15)・A = π/2・C = A − 3/2・B = 5/2 − 2A で、0 と 1 で正確 (傾きも)。係数は Q14 で **A = 25736・B = −10512・C = 1160**。`math.sin` との差は最大 0.0006 以内 (試験)。
- **雑音**: xorshift32 (`x ^= x << 13; x ^= x >> 17; x ^= x << 5`)。**種 `NOISE_SEED = 0x2545F491`**。6 音は種 `NOISE_SEED + 0…5` をそれぞれ使う (1 音を変えても、ほかの音は変わらない)。
- **減衰**: Q24 の数に毎サンプル `k = 65536 − 65536 // τ` (Q16) を掛ける (τ はサンプル数 = `周波数 × ミリ秒 // 1000`)。
- **フィルタ**: 1 極の LPF `y += (x − y)·a >> 16`、HPF は `x − LPF`。`a = x/(1+x)`・`x = 2π·fc/rate` (Q16、整数で計算。π は 3.14159)。
- **掃引**: 周波数が `f_end + (f_start − f_end)·減衰` で落ちる正弦。
- 仕上げは `to_peak` (そのピークに正規化)・`attack` (最初の数サンプルを直線で立ち上げる)・`fade_out` (最後を直線で 0 に落とす: 区間の終わりで鳴らし切る)。ピークは 12 ビット (±2047) の中。

| 音 | 作り | ピーク | 立ち上げ・終わり |
| --- | --- | --- | --- |
| BD (18489 Hz・896) | 正弦 190 Hz → 48 Hz (掃引 τ 9 ms)・振幅 τ 14 ms + HPF 900 Hz の雑音のクリック (τ 1 ms、0.13 倍) | 1900 | 3・96 |
| SD (18489 Hz・1280) | 正弦 225 → 170 Hz (掃引 τ 12 ms・τ 13 ms、0.45 倍) + HPF 900 Hz の雑音 (τ 15 ms) | 1850 | 2・160 |
| TOP (18489 Hz・11904) | 雑音を HPF 2800 Hz で 2 回 → τ 30 ms (0.56) と τ 190 ms (0.44) の 2 つの減衰を足す + 非整数倍の正弦 6 つ (3350・4310・5170・6290・7480・8630 Hz、τ 150 ms、0.07 倍) | 1500 | 3・1500 |
| HH (18489 Hz・768) | 雑音を HPF 5200 Hz で 2 回 → τ 5 ms + 正弦 6900・8100 Hz (τ 4 ms、0.06・0.045 倍) | 1400 | 2・128 |
| TOM (9244 Hz・1280) | 正弦 215 → 112 Hz (掃引 τ 45 ms・τ 38 ms) + 雑音のクリック (τ 2 ms、0.06 倍) | 1850 | 2・256 |
| RIM (9244 Hz・256) | 正弦 1000 Hz と 1700 Hz (0.6 倍) (τ 3 ms) + 雑音のクリック (τ 1 ms、0.12 倍) | 1750 | 6・40 |

数値は「実機に似せる」ためでなく、**各音の役割 (低い・太鼓・金属・高い・短い)** が出るように決めた味付け。**耳での調整は F13 で行う** (FM との音量の釣り合いも含む。この段では聴いていない)。RIM は最初 1480 Hz + 2150 Hz だったが、9244 Hz のサンプリングでは 4 ビットの ADPCM が追えず SNR 6.6 dB だった (ニブル 256 個では step が育たない) ので、周波数を下げて 15.9 dB にした。

## ADPCM-A のエンコーダ

状態は (和, step 番号)。1 サンプルごとに、保持している状態のそれぞれから 16 個の符号をすべて試し、(和, step) が同じ状態は誤差の小さい方だけ残し、**誤差の 2 乗和が小さい上位 16 状態 (`BEAM = 16`)** を残す (同点は状態の値の順で決める: 決定的)。最後に最良の状態から符号を逆にたどる。12 ビットの折り返しは**復号と同じ式**で数えるので、折り返す符号は誤差が大きくなって自然に選ばれない。
ビーム幅 16・64・256 で SNR は 0.2 dB 以内しか変わらなかった (BD 38.8・SD 17.7→17.9→18.0・TOP 15.4→15.6)。誤差を決めているのは**符号化の方式 (4 ビット)** で、探索ではない。全部で 2.3 秒。

### 往復の誤差 (`synth.py --report`)

| 音 | 復号のピーク | SNR (波形との) | 最大の差 |
| --- | --- | --- | --- |
| BD | 1902 | 38.8 dB | 147 |
| SD | 1993 | 17.7 dB | 628 |
| TOP | 1543 | 15.4 dB | 517 |
| HH | 1340 | 16.0 dB | 183 |
| TOM | 1840 | 27.7 dB | 560 |
| RIM | 1296 | 15.9 dB | 401 |

雑音の音 (SD・TOP・HH・RIM) は 4 ビットの ADPCM で 15〜18 dB (雑音は予測できない)。**この差は ADPCM-A という方式の限界**で、実機のリズムも同じ方式の粗さを持つ。試験の下限は、BD 18・SD 14・TOP 8・HH 6・TOM 20・RIM 12 dB (測った値から余裕を取った)。RIM のピークが目標 1750 に届かない (1296) のは、短い立ち上がりに step が追いつかないため。

## 束とビルド

- 束の `samples/ym2608-rhythm-cc0.bin` (束の目録 `bundle.json` の `files` と `samples` に載る)・`licenses/CC0-1.0-rhythm-rom.txt`。`used_by` が `pmd` なので、`pmd` を含まない部分ビルドには入らない。
- ソースの束 (`apps/fm-audio/sources/`) に `rhythm/synth.py`・`rhythm/ym2608-rhythm-cc0.bin`・`licenses/CC0-1.0-rhythm-rom.txt`。展開した場所で `python3 -I apps/fm-audio/rhythm/synth.py --out <ファイル>` が同じバイトを作る。
- **WASM を作り直した** (`wrapper.c` を変えたため)。`apps/fm-audio/pmd/build.sh` と他のエンジンは変えていない。

### 再ビルドが同じバイトか (確かめた)

`scripts/fm-audio/build.sh` (全エンジン。docker の emsdk・使い捨て) を、**入力が同じで 4 回**流した: 作業用の 2 回 (別の出力先)・**ソースの束を別の場所に展開した木での `build.sh`**・最後の本番 (`apps/frontend-web/public/libs/fm-audio/`)。結果:

| 確かめたこと | 結果 |
| --- | --- |
| `pmd.wasm` の sha256 | 4 回とも `4468d64f01d59e3f5f80167ac80a2912273acee57bb67639b64dbb3cba615156` (132,907 バイト。F2a の 132,850 から +57。`rom_is_blank` の分) |
| `pmd.mjs` の sha256 | 4 回とも `e27ff298e4c0b610122ae30dab9c2522ff5988d60d1f077751e83398d69b3154` |
| `bundle.json` | 4 回とも同じバイト (束は 17 ファイル。`diff -r` で束の全体が同じ) |
| ソースの束 | 作業用の 2 回で `diff -r` が同じ。展開した木で `bundle.json` が元と同じ |
| `fm_audio.py check` (全体)・`notices --check` | OK。本番の束と、作業用の束と、ソースの束を展開した木のそれぞれで |
| ソースの束の中の `synth.py` | 展開した木で `python3 -I apps/fm-audio/rhythm/synth.py --out …` を流すと、リポジトリのイメージと同じバイト |
| F2a の PCM のゴールデン (`golden.json`) | **1 文字も変わっていない** (`git diff` が空)。Node の PMD の試験 50 件が新しい WASM で全部通る |

**注意**: 本番の束 (`public/libs/fm-audio/`) とソースの束 (`apps/fm-audio/sources/`) は、最後の本番のビルドで**入れ替わっている** (git 管理外。F2c が同じ束を見ていた場合、その間の数秒だけ中身が無かった)。この段で変わった WASM を使うのは、拒否の追加だけなので、画面の動きは変わらない。
`scripts/assets-dist.py verify apps/fm-audio/fm-audio-assets.manifest.json` は NG のまま (束の sha256 が manifest に無く、展開の印も無い。**最初の Release の前の状態で、F0 から変わらない**。この段で Release は切っていない)。`scripts/check-doc-links.py`・`scripts/check-code-doc-refs.py` は OK。

### ASan + UBSan の fuzz (口を巡る入力)

`wrapper.c` を gcc で上流のコード (パッチ後) と一緒に作り (`-fsanitize=address,undefined`・上流の既知の未定義動作の `shift` だけ外した。F2a と同じ)、**口を巡る入力を 16,000 回** (seed 61〜64 × 4000) 呼んだ。**エラー 0**。1 回に: 大きさ 1〜20000 のバッファ (6 通りの中身: 一様・乱数・一様で 1 ビットだけ違う・**自作のイメージ**・F2a の試験用の矩形・ほぼ 0x80) を `fm98_alloc` し、ポインタをバッファの途中・外・NULL に、長さを 8192・8192±2・乱数・バッファの残り・0・0xffffffff 近くに振って `fm98_set_rhythm_rom` を呼ぶ。半分は LOFI5 または 6 音を叩く曲を読み、`skip`・`render`・`state` を呼びながら ROM を差す。ROM を外す・自作のイメージを入れ直す呼び出しも混ぜ、契約 (「外す」のあとは ROM が無い・成功のあとは ROM がある・自作のイメージは必ず通る) も見張る。受け入れ 4,150・断り 11,850。
**fuzz が効くことの確かめ**: 大きさの検めを `len < 8192` に変えた変異 (大きいものが通って 8192 バイトのバッファにあふれる) では、同じ fuzz が `buffer overflow detected` で落ちた (終了状態 134)。fuzz の駆動は repo に置いていない (F2a と同じく作業用。口の呼び方は上に書いた)。


## `fm_audio.py` の変更 (最小)

仕組みの改修が要った。いずれも `samples` が無い `engines.json` (既存の試験の偽の束) では何も変わらない。

- `check_engines` に `check_samples` を足した: 行の欄 (`id` `title` `license` `copyright` `license_path` `license_sha256` `path` `sha256` `size` `generator` `generator_sha256` `bundle_path` `used_by`)・許さないライセンスでないこと・ライセンス文・イメージ・script の sha256 と大きさ・パスが `apps/fm-audio` の外に出ないこと・`bundle_path` が `samples/<名前>` で重ならないこと・`used_by` が実在のエンジンであること。ライセンス文の名前の重なりも見る。
- `render_notices`: `samples_for(data, engines)` の行を、上流の節のあと・Emscripten の節の前に載せる (`notices.json` にも `samples`。空のときは `[]`)。
- `assemble`: 束に `samples/…`・ライセンス文を入れ、目録に `samples` を書く。ソースの束に script・イメージ・原文を入れる。`BUILD.txt` に作り直し方を足した。
- `check_bundle`・`check_sources`: 束の `samples/` が行どおり (sha256・大きさ・目録)・行にないファイルが無い・ソースの束に script・イメージ・原文がある。

## 試験

**先に書いて落ちることを確かめた** (Python は `apps/fm-audio/rhythm/synth.py` が無くて全部落ちた。Node は、`wrapper.c` を変える前の WASM で、断る試験 2 つ (一様な 1 バイト値・断った後に前のものが残る) と、まだ無かった PCM の hash が落ちた。ほかは通り、音が出る試験は初めから相関 1.0000 だった)。

**Python** (`scripts/tests/test_fm_audio_rhythm.py`、64 件、約 10 秒): 復号の手計算 (nibble 0・8・7・15 の系列。12 ビットの折り返し・step の上下限・ニブルの順序)・正弦の近似・エンコーダ (正弦の往復・無音・端の信号・同じ結果)・イメージ (8192 バイト・区間が隙間なく libopna の始まりと一致・繰り返し・各音のニブル数と最後の静けさ・ピーク・往復の SNR・低音と高音の順・長さ)・決定性 (2 回・固定した sha256・リポジトリのファイルと一致・別プロセスで同じ・種)・**libopna の復号との一致** (固定した tarball の `opnadrum.c` を gcc で作り、イメージとランダムな 8192 バイトで、復号が 1 サンプルも違わない)・**入り込む道が無い**・`engines.json` の行の検め 11 件・表示・束とソースの束 (偽の束を `assemble` して、ファイルを抜く・変える・目録を合わせても `engines.json` と違えば見つける・余分なファイル・部分ビルド)。
**Node** (`scripts/fm-audio/pmd-test/rhythm-rom.test.mjs`、40 件): イメージを渡すと 8192 バイトを受ける・sha256 が `engines.json` と束と同じ・**6 音を 1 つずつ鳴らす曲 (FM1 のコマンド 0xeb で叩く) で、6 つの音が出て、それぞれがイメージを復号して 3 倍・6 倍に伸ばしたものと相関 1.0000 (遅れ 0・ゲイン 0.500)**・長さ・低音の BD と TOM は 500〜600 Hz 以下・HH は 3 kHz 以上 (FFT)・PCM の hash の固定・ROM 無しでは無音・LOFI5 (ROM 有りで 15 秒の最初のドラムから鳴る・それより前は ROM 無しと同じ)・**ROM 無しの LOFI5 が F2a のゴールデンのまま**・利用者の ROM が既定を置き換える (F2a の試験用 ROM の hash と一致する)・外して戻す・再生中に差す・断る (1・2・100・4096・8191・8193・16384・1 MiB・4 MiB のサイズ、長さだけ大きい呼び出し 6 通り、バッファの外のポインタ 5 通り・はみ出し、一様な 7 つの値、1 バイトだけ違う 5 通りは受ける)・断っても前の ROM が残って**同じ音**・WASM の import にファイルへの書き込みが無い。
**F2a の Node の試験 50 件**は、新しい WASM で全部通る (ゴールデン `golden.json` は 1 文字も変わっていない)。

### 変異 (43 件。直した所ごとに入れて、落ちることを確かめた)

落ちなかった変異は、**最後に残った 1 件**だけ (下)。

**`synth.py` (25 件、`FM_RHYTHM_SYNTH` に変えた写しを渡して Python の試験を流す)**: 全部落ちた。

| 所 | 変異 | 落ちた試験 (主なもの) |
| --- | --- | --- |
| 復号・符号化 | STEPS の 1 つを変える・STEP_INC の 1 つを変える・符号の向きを逆にする・折り返しを飽和にする・`>> 3` を `>> 2`・ニブルの順序を逆・step の上限を 47 に | libopna の復号との一致 (2 件)・手計算の復号・折り返しの試験・端の信号の試験・往復の SNR |
| 符号化 | 最後の状態に最悪を選ぶ・ビーム幅 1・正の符号しか試さない | 無音の試験・「状態を 1 つより多く持つ」・正弦の往復・端の信号・ピーク・SNR |
| 配置 | TOM の始まりを 0x1d40 に・TOM の繰り返しを 3 に・RIM の終わりを 0x1fff に・SD と TOP の作り方を入れ替える・イメージを 1 バイト削る | 区間の試験・libopna の復号との一致・「シンバルは鳴り続け、スネアとハットは消える」・8192 バイトの試験 |
| 決定性 | 雑音の種・xorshift の 17 を 16・6 音が同じ種・BD の fade_out を外す・正弦の係数を 1 つ変える | 固定した sha256・「種が書いてある」・SNR・正弦の近似・終わりの静けさ |
| 入り込む道 | `import time`・`open()` で読む・100 個の数の表・実機のファイル名を書く・2 つ目の書き出し | 入り込む道が無いことの試験 5 件 (それぞれ別の 1 件) |

**落ちたのが固定した sha256 の試験だけ (最後に 1 件残る)**: 「6 音が同じ雑音の種を使う」。この 1 件は**聞こえ方の味付け**の変異で、意味の試験が見張る性質が無い (固定した sha256 が見張る)。最初は「ビーム幅 1」と「SD と TOP の作り方の入れ替え」も sha256 だけが落とす変異だったので、`test_the_encoder_keeps_more_than_one_state` と `test_the_cymbal_rings_and_the_snare_and_the_hat_die_away` を足して、意味の試験で落ちるようにした。

**`wrapper.c` (6 件。使い捨てのコピーのリポジトリで WASM を作り直し、`rhythm-rom.test.mjs` を流す)**: 全部落ちた。

| 変異 | 落ちた試験 |
| --- | --- |
| 一様な 1 バイトの検めを外す | 「一様な値を断る」・「断っても前の ROM が残る」 |
| 検めを前半だけにする (`i < len / 2`) | 「1 バイトだけ違うものは受ける」 |
| 検めが 1 バイト目を飛ばす (`i = 2`) | 「1 バイトだけ違うものは受ける」(違う場所が 1 番目) |
| サイズの検めを `len > 8192` に (小さいものが通る) | 「8192 でないサイズを断る」の 5 件・「断っても前の ROM が残る」 |
| バッファの検め (`in_pool`) を外す | 「バッファの外のポインタを断る」・「断っても前の ROM が残る」 |
| 一様の検めの**前に**写す (断ったのに ROM が書き換わる) | 「一様な値を断る」・「断っても前の ROM が残る」(曲を読み直して鳴らすと音が変わる) |

加えて、Python の `WrapperGuards` (ソースを読む試験) が、検めの**順序** (サイズ → ポインタ → 一様 → 写す) を見張る。

**`fm_audio.py` (12 件。使い捨てのコピーのリポジトリで、Python の試験の全体を流す)**: 全部落ちた。最初は 2 件が落ちず、足した試験で落とした。
- `check_samples`: データの sha256 を比べない・generator の sha256 を比べない・許さないライセンスを通す・`used_by` に無いエンジンを通す・**`apps/fm-audio` の外へ出るパス (リンク経由) を通す** (最初に生き残った。リンクで外を指す行の試験 `test_a_path_that_reaches_outside_through_a_link_is_refused` を足した。`..` の検めとは別の守り)。
- `render_notices`: 表示の節を落とす。`assemble`: 束にサンプルを入れない・ソースの束に script とイメージを入れない。
- `check_bundle`: `samples/` の余分なファイルを見つけない・**束のサンプルの sha256 を `engines.json` と比べない** (最初に生き残った。「目録のファイル一覧だけが合っているとき」の試験 `test_an_image_that_changed_in_the_bundle_is_found_when_only_the_file_list_of_the_index_agrees` を足した)。
- `samples_for`: すべてのサンプルをすべてのエンジンに付ける。`check_sources`: ソースの束のサンプルを見ない。
(最初の版では、変異の置き換えが文を消して**構文エラー**にしたものが 2 つあり、それは「落ちた」とは数えず、`pass` に置き換えてやり直した。)


## 画面の注記の文言の案 (i18n のキーは F2c が持つ。ここは案だけ)

注記は**曲がリズムのパートを使うときだけ**出す。ROM の状態は 4 通り。文は能動に揃え、**注記に「CC0」は入れない** (ライセンスは「このプレイヤーについて」の欄に出す)。

| 状態 | ja | en |
| --- | --- | --- |
| 既定 (代替サンプル) | このプレイヤーは、実機の ROM ではなく代替のサンプルでリズム音源を鳴らします。実機とは音色が異なります。 | This player plays the rhythm section with substitute samples instead of the original YM2608 ROM, so it sounds different from the original. |
| 利用者の ROM | このプレイヤーは、曲と同じフォルダの ym2608_adpcm_rom.bin でリズム音源を鳴らします。 | This player plays the rhythm section with the ym2608_adpcm_rom.bin next to the song. |
| 置いた ROM が 8192 バイトでない | ym2608_adpcm_rom.bin は 8192 バイトではないので使いません。代替のサンプルで鳴らします。 | This player does not use ym2608_adpcm_rom.bin because it is not exactly 8192 bytes. It plays the substitute samples. |
| 中身がすべて同じ値 | ym2608_adpcm_rom.bin は中身がすべて同じ値で、ROM として使えません。代替のサンプルで鳴らします。 | This player cannot use ym2608_adpcm_rom.bin as a ROM because every byte has the same value. It plays the substitute samples. |

「このプレイヤーについて」(`notices.json`) の欄には、`samples` の行 (タイトル「リズム音源の代替サンプル (YM2608 のリズム ROM 互換イメージ)」・ライセンス・作り方 `rhythm/synth.py`・sha256) をそのまま出せる。**原音に近くないことを隠さない** (方針 §3.5)。

**ページの配線 (F2c の人へ)**: 既定のイメージは同じオリジンの `/libs/fm-audio/samples/ym2608-rhythm-cc0.bin` (長さが 8192 であることと、`bundle.json` の sha256 を確かめてから使う)。`FmPlayer.load(song, files, { rhythmRom })` に **毎回**渡す (上の「ページの規則」)。`pmdState` の `drums[d].playing` は ROM が無いと真のまま張り付くので使わず `level` を使う (F2a)。

## 設計との食い違い・決めたこと

- **方針 §3.5 は「ymfm の読み出しの口の区間に合わせる」と書いた**。実際は、ymfm と libopna が同じ 6 つの始まりを持ち、**端の扱いだけが違う** (ymfm は最後の 1 バイトも読み、libopna は読まない)。区間の全部をエンコードして最後を 0 に落とすことで両方に合わせた (上の「事実」)。方針の文の変更は要らないが、F5 (libvgm の MAME の `fmopn.c` の ROM の表の差し替え) は、**MAME の表の区間と終端**を同じ目で確かめること。
- **`engines.json` の表の名前は `assets` でなく `samples`** (上の「決めたこと」1)。
- **「実物の ROM の sha256 との突き合わせ」はしていない**。既知の値が無いため、構造で守った (「決めたこと」3)。

## 見られなかったこと

- **聴き取り**: 6 音を耳で聴いていない (HTTPS のブラウザでの再生・スペクトルの図の目視も)。確かめたのは、エンジンが出す PCM がイメージを復号したものと一致すること、周波数の重心の順 (BD < SD < TOP・HH が高い) と長さ。**音の良し悪し・FM や SSG との音量の釣り合い・実機のリズム音源との聴き比べは F13 の手順に残る**。波形の味付けのパラメータ (上の表) は、耳で見て直すことになる (直したらイメージの sha256 と試験の固定値を書き換え、この文書に差を書く)。
- **実機の ROM との比較**: 実機の ROM を持たないので、スペクトルや包絡の比較もしていない (する必要も、してよい形でもない)。
- **ブラウザでの実行**: Node の WASM だけ。ブラウザでの再生・Worker からの引き渡し (`FmPlayer.load` の `rhythmRom`) は F2b の試験が空の ROM で見ているだけで、**この段のイメージを渡しての実機確認はしていない** (F2c が配線したあと、F13 の聴き取りで見る)。
- **ページの規則 (8192 だけ渡す・毎回渡す)** は、この段では実装していない (画面は F2c)。仕様は上に書いた。
- **ymfm でこのイメージを鳴らすこと** (F2e・F5)。区間・復号・折り返しは ymfm の表と式を読んで合わせたが、ymfm のエンジンには通していない (libopna の復号とは gcc で一致を確かめた)。

## 引き継ぎ (次の段へ)

### F2c (画面) へ

- **R1**: `pmdCore.ts` の `#setRhythmRom` は、エンジンが負を返すと `fail()` で**曲の読み込み全体を失敗**させる。ページは、渡す前に「ちょうど 8192 バイト」「全バイトが同じでない」を確かめ、**エンジンが断らない形**にして渡す (断る条件を満たすものは、ページが捨てて既定を渡す。上の注記の 3・4 行目)。
- **R2**: `FmPlayer.load` の `options.rhythmRom` は、`undefined` だと**前の ROM が残り**、**空の配列を渡すと「外す」になってリズムが無音**になる。F2c は、**既定のイメージを毎回渡し、空の配列を渡さない**。既定のイメージは `/libs/fm-audio/samples/ym2608-rhythm-cc0.bin` で、長さ 8192 と `bundle.json` の sha256 を確かめてから使う。
- 利用者の ROM は、曲と同じフォルダの `ym2608_adpcm_rom.bin` を `relative` API で引く。エラー表示にバイト列を出さない (サイズと理由だけ)。`pmdState` の `drums[d].playing` は ROM が無いと真のまま張り付くので使わず、`level` を使う (F2a)。
- 画面の注記の文言は上の表。

### F13 (耳での調整) へ

- **6 音を耳で聴いて、波形の味付け (`synth.py` の 6 つの関数の数) と、FM・SSG との音量の釣り合いを見直す**。直したら `engines.json` の行 (sha256・generator_sha256)・`IMAGE_SHA256` (Python の試験)・`rhythm-golden.json` (`FM_AUDIO_UPDATE_GOLDEN=1`) を書き直す。
- **イメージのピークは復号で 1.3〜2.0k (12 ビットの満点 2047) で、ROM としては余裕がない** (BD 1902・SD 1993・TOP 1543・HH 1340・TOM 1840・RIM 1296)。大きくはできないので、FM との釣り合いは **`fm98_set_default_voldown` のリズム (ラッパーの `default_voldown[3]`) か、ページのゲイン**で取る。

### F2e / F5 へ

- **F2e**: レビュー役が ymfm で確かめた (`ymfm::ym2608` の `ymfm_external_read(ACCESS_ADPCM_A, addr)` にイメージを返し、レジスタ 0x11 に 0x3f・0x18+d に 0xdf・0x10 に `1<<d` を書き、`OPN_FIDELITY_MIN` で 1 サンプルずつ `generate`): **イメージは自作のデコーダと全サンプルで一致し、TOM と RIM は BD〜HH の 2 倍の長さになる**。F2e の比較では、この手順で ymfm にイメージを通せばよい。
- **F5**: libvgm の MAME `fmopn.c` の ROM の表の**区間と終端**を、同じ目 (libopna は最後の 1 バイトを読まず、ymfm は読む) で確かめる。

## レビュー後の直し

読むだけのレビュー役が、著作権 (305 個の数値を上流 2 つと照合)・`wrapper.c` のメモリ安全 (ASan+UBSan の fuzz 約 2 万回でエラー 0)・再現性・ymfm 側の端の扱いを確かめ、コミットを止める指摘は無かった。次の指摘を直した。

| 項目 | 直し |
| --- | --- |
| P1 断った呼び出しが、ROM の無い状態を変えない | Node に 2 件: ROM を外した状態で 8 通りの断り (一様な値 2・8191・8193・長さだけ巨大・バッファ外・NULL・小さいバッファ) を渡して `has_rhythm_rom()==0` と無音 (曲を読み直しても)・断りの前後で `has_rhythm_rom` が同じ (ROM の有る無し両方)。Python の `WrapperGuards` に、フラグを立てるのは最後の断りのあとの 1 か所・断りの経路でクリアしない、の検めを足した |
| P2 ROM を外すと、読んだ曲の鳴っているドラムが無音になる | Node に 3 件 (読んだ曲で外す→読み直さずに残りのドラムを render して無音・何も鳴らす前に外す・戻すと次の叩きから鳴る)。**`wrapper.c` は正しかった (古い音は残らない)**: 直していない。Python に、外す枝の中身 (`g.loaded` のとき復号済みのドラムを空にする) を見張る検めを足した |
| P3 `NothingGetsIn` の穴 | 属性の `open`・`fromhex`・`readinto`・`read1`・`readline`・`stdin`・`buffer`・名前の `__file__` ほか、64 字を超える文字列定数 (docstring を除く) を禁止に足した |
| P4 `wrapper.c` のコメント | 実際の保持 (静的な 8192 バイトと、曲を読んだあと `g.opna.drum` の中の復号済みの int16。外すと両方を空にする) に直した |
| P5 `fm_audio.py` の検めの穴 | 目録の `samples` 行の sha256・ソースの束のライセンス文の写し・`license_path` が `licenses/` で始まること、のそれぞれに試験を足した |
| P6 `AgainstLibopna` のスキップ | gcc か固定した tarball が無いとき、stderr に `SKIPPED the comparison with libopna (…)` と理由を出す (スキップは変わらず) |
| P7・P8 | 上の「利用者の確認の状況」。設計 §3.5 に、端の扱いの違い・区間の全部のエンコード・`samples` の名前の理由・CC0 の確認の状況を足した |

**変異** (この追加分): `wrapper.c` に 4 件 (断る前に ROM のフラグを立てる・外す枝が復号済みのドラムを残す・断りが前の ROM を消す・外す枝がフラグを残す)・`synth.py` に 6 件 (`bytes.fromhex` の長い文字列・`Path.open("rb")`・`__file__`・80 字の文字列定数・`sys.stdin.buffer`・`readinto`)・`fm_audio.py` に 3 件 (上の P5)。**全部落ちた** (最初の版で生き残っていた P1〜P3・P5 の変異は、試験を足して落ちる)。落ちなかったものは、前に書いた「6 音が同じ雑音の種」の 1 件のまま。変異の合計は 56 件。
**`wrapper.c` はコメントだけが変わった**: 使い捨ての docker ビルドで **`pmd.wasm` は 4468d64f01d59e3f5f80167ac80a2912273acee57bb67639b64dbb3cba615156 のまま** (バイトが変わらない)。ただし `bundle.json` の `inputs_digest` (ラッパーの中身から求める) は変わる。
