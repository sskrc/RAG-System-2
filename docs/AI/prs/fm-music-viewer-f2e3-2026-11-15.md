# FM 音源ビューア F2e-3: PMD のエンジンに、チップの核として ymfm を加える (2026-11-15)

方針: [fm-music-viewer-2026-11-14.md](../plan/done/fm-music-viewer-2026-11-14.md) の F2e (★)。選び: [fm-chip-core-choice-2026-11-15.md](../plan/done/fm-chip-core-choice-2026-11-15.md) (冒頭に親の決め)。事実: [fm-chip-cores-2026-11-15.md](../research/done/fm-chip-cores-2026-11-15.md)。前の段: [F2a](fm-music-viewer-f2a-2026-11-14.md) (ラッパー・ゴールデン)・[F2e-1](fm-music-viewer-f2e1-2026-11-14.md) (比較の道具)。
**実装・検証まで。コミットは親の指示を待つ (読むだけのレビュー役が先に見る)。Release・タグは作っていない。共有の束 (`apps/frontend-web/public/libs/fm-audio/`・`apps/fm-audio/sources/`) は、差のあるファイルを 1 つずつ上書きして更新した** (欠けた瞬間を作らない)。

## 親の決め (再掲。変えていない)

F2e-1 の 3 者比較の結果を見て、親が決めた: **ymfm を核に加える。既定は「ハイブリッド」(C): FM・ADPCM・リズム・ハードウェア LFO・SSG-EG は ymfm、SSG は libopna。実行時に核を選べる** (`libopna` = 今の核のまま・参照ポートの WAV との一致を保つ / `ymfm` = 既定)。さらに SSG の核 (`ymfm` の SSG か libopna の SSG か) も実行時に持つ (D の道を聞き比べで選べるように。F13)。理由は方針 `fm-chip-core-choice-2026-11-15.md` の冒頭に全文。画面 (F2c) の「チップ」の選びは**この段では実装していない** (エンジンの API とそのテストまで)。

## 作ったもの

| 場所 | 中身 |
| --- | --- |
| `apps/fm-audio/pmd/ymfm_host.h`・`ymfm_host.cpp` (**新規**) | ymfm のホスト (C の API)。`ym2608` を継承したチップ・タイマー・busy・外部読み (リズム ROM・ADPCM-B の RAM)・FIFO・SSG の 2 つの形 |
| `apps/fm-audio/pmd/wrapper.c` | 核の選び (`fm98_pmd_set_core`・`fm98_pmd_core`)・ドライバの 4 つの関数ポインタを ymfm に結ぶグルー・`make_sound`・`fm98_pmd_state` の読み出し元・libopna の核のライブ音色の演算子の並び (不具合の修正。下) |
| `apps/fm-audio/pmd/build.sh` | C と C++ を別々にコンパイルしてリンク (`-std=gnu11`/`-std=c++17 -DNDEBUG`)。オブジェクトは固定の場所 |
| `apps/fm-audio/engines.json`・`notices.json`・`THIRD_PARTY_NOTICES.txt` | `pmd` の `upstreams` に `ymfm` (BSD-3-Clause)・`license_expression` を `BSD-2-Clause AND BSD-3-Clause`。表示は `fm_audio.py notices` で作り直した。**PMD の出どころの表示 (F4 の 4 つの文) は変えていない** (試験が見張る) |
| `scripts/fm-audio/pmd-test/pmd-client.mjs`・`pmd-engine.test.mjs`・`rhythm-rom.test.mjs` | 核ごとに回る (`FM_AUDIO_PMD_CORE=libopna|ymfm|ymfm-ssg`・既定 ymfm)・ゴールデンの置き場 (`goldenStore`) |
| `scripts/fm-audio/pmd-test/pmd-core.test.mjs` (**新規**) | 核の選び・ymfm の足すもの・画面の読むもの・時間・限界 (27 件) |
| `scripts/fm-audio/pmd-test/golden-ymfm.json` (**新規**) | ymfm の核 (`ymfm` = ハイブリッド・`ymfm-ssg`) のゴールデン。**`golden.json`・`rhythm-golden.json` は 1 バイトも変えていない** (libopna の核のもの) |
| `scripts/fm-audio/pmd-test/native/` (**新規**) | `harness.c` (`pcm`・`replay`・`fuzz`)・`fuzz.inc`・`build.sh`。エンジンの `wrapper.c`・`ymfm_host.cpp` を gcc/g++ で上流とビルドして動かす |
| `scripts/tests/test_fm_audio_ymfm_glue.py` (**新規**) | ネイティブの試験 (ymfm の外でのレジスタ列の再生と一致・WASM のゴールデンとの一致・libopna の核が参照のとおり・場面 12 個・短い fuzz) |
| `scripts/tests/test_fm_audio_pmd.py` | ymfm の上流・核の選びの検め・初期化と PPC だけが時間を進めないこと・ホストが確保しないこと・Node の試験を核ごとに流す |
| `scripts/fm-audio/chip-compare/ymfm-tool.cpp` | `--trace-unit output` を足した (エンジンが記録した時刻つきの列を、そのまま流す)。**既存の期待値 (`expected/summary.json`) は変わらない** (フレームの単位の既定は同じ) |
| `scripts/fm-audio/player-probe.mjs`・`source-probe.mjs` | 参照の PCM を既定の核 (ymfm) のゴールデンに・「このプレイヤーについて」の表示の期待を新しい題と ymfm に |
| ページ側 `pmdCore.ts`・`engine-protocol.ts`・`engineCore.ts`・`engineSession.ts`・`fmPlayer.ts` と試験 | `load` の要求に `core?: { chip?, ssg? }`・`FmSongInfo.core` (= `snapshot.info.core`)。**画面のコードは変えていない** |
| `docs/fm-audio.md`・方針・設計の F2e の行 | 「チップの核 (F2e-3)」の節・親の決め・「実装済み・コミット待ち」の 1 行 (✅ は付けていない) |

## グルーの設計と決め

**C と C++ の分割**: `fmdriver.h` は C++ から include できない (`leveldata.h` の `atomic_flag` と複合リテラル)。ドライバ側 (C) の `wrapper.c` が `fmdriver_work` の 4 つの関数ポインタを `ymfm_host.h` の C の API (`ymfmh_write`・`ymfmh_read`・`ymfmh_status`、割り込みはフック) に結び、C++ の側 (`ymfm_host.cpp`) は一度もドライバを include しない。ホストは 1 つのチップを静的に持つ。

**時間の模型**: 単位は ymfm の最高のフィデリティの出力 1 つ (8 マスタークロック。FM の 1 フレーム = 18)。FM のフレーム k は単位 18k の「その時刻までの書き込みが済んだあと」に作る (ツールの `run_to` と同じ。**書き込みの時刻 T の効果は、フレーム ceil(T/18) から**)。

- **書き込みごとに 24 単位 (192 クロック = 24 µs: ymfm 自身の busy の長さ) チップを進める**。理由と罠は F2e-1 のとおり: 無いと、キー OFF・周波数・キー ON を同じ瞬間に書く曲の次の音が鳴らない。ハンドラの書き込みが時間を進めるので、ホストは**割り込みの中から自分を呼び返す形** (進めた分のフレームは FIFO に入る)。割り込みは自分の中に入らない (旗だけ立てる)。
- **初期化 (`pmd_init`) と PPC の読み込み (最大約 26 万回) は、時間を進めずに書く** (時間を進めない専用の口 `ymfmh_set_untimed`)。**数の訂正**: F2e-1 の依頼の「初期化の約 600 回の書き込みで曲全体が 832 フレーム遅れる」は、`pmd_init` では再現しなかった。**`pmd_init` の書き込みは LOFI3 で 16 回** (時間を進めても 22 フレーム)。600 回前後は**最初の tick** の書き込み (LOFI3 で 177 回) と取り違えたと思われる【推】。最初の tick の書き込みは時間を進めるのが正しい (実機のドライバは busy の間待つ)。それでも初期化を時間なしにした理由: (1) 曲の時間 (タイマーの開始・F2a のゴールデン・`measure`・シークの時刻) に、曲でない準備の時間を混ぜない。libopna の核は書き込みに時間が無く、`pmd_init` の最後の 0x27 でタイマーが始まる時刻は 0 で同じ。(2) **PPC の読み込みは本物の数**: 26 万回 × 24 µs = 約 6 秒 (35 万フレーム) チップが進み、FIFO (1.2 秒分) が一杯になって曲が打ち切られる (変異 `ppc-timed` が試験で落ちる)。**もう一つの案 (初期化の後で時間の原点を戻す) を採らなかった理由**: 時間の原点を戻すには、タイマーの満了時刻・busy・FIFO・チップの内部のカウンタ (エンベロープの数・LFO・クロックの数) を全部引き戻す必要があり、空回りしたチップの状態から巻き戻せない。時間を進めない書き込みなら、チップは電源を入れた状態のまま曲の頭に来る。
- **タイマー**: ymfm の `ymfm_set_timer` (マスタークロックの長さ) を単位に直して、満了時刻を覚える。A と B が同時なら先に A・B を処理してから割り込み。IRQ の線が上がっていて、ドライバが入っていなければ、割り込みを呼ぶ (ドライバの中で時間が進んだ後に旗が立てば、ハンドラが戻ってからもう 1 回)。**ymfm のタイマー B は、周期の値 (0x26) を書き換えても今の周期を作り直さない** (実機と同じ: 次の満了から新しい周期)。libopna は 0x26 を書くと数え直す。曲の最初の tick で PMD が曲のテンポを書くので、**ymfm の核の曲の時間は libopna の核より (曲のテンポの周期 − 初期の周期 896 フレーム) だけ早い** (周期が 896 より短い、テンポの速い曲では逆に遅い。LOFI3 で約 910 フレーム = 16 ms 早い。大きさは最大でも約 3200 フレーム = 58 ms)。`measure` (tick の数 × 名目の周期) の長さとは同じだけずれる。**設計との食い違い・親に知らせる**に書いた。
- **ステータスの読み出し**: ドライバが `opna_status(work, 0)` を読む所は `read_status() & 0x83` (libopna と同じ) を返し、`a1` が立てば `read_status_hi()`。タイマーの旗は、ドライバの 0x27 への書き込み (リセットのビット) で下りる。
- **外部読み**: ADPCM-A はリズム ROM のイメージ (F4 の 8192 バイト: ホストが指すだけで写さない) の `address < 8192` を返し、それ以外は 0。**ymfm は各区間の最後の 1 バイトも読む** (F4 のイメージは区間の最後を 0 にして両方で切れる形に作ってある)。ROM が無いとき、ADPCM-A は**出力しない** (ymfm に 0 を読ませると、零の符号は上り坂になる: 実機の ROM の無い音ではない)。ADPCM-B は 256 KiB の RAM (`g.adpcm_ram`: libopna と同じ領域。F2a のプール・上限と整合)。
- **出力**: FM のフレーム (55467 Hz) のまま。FM・ADPCM・リズムは、ymfm の `generate()` でなく `ym2608` を継承したクラスが 1 フレームずつ進める (FM エンジンを 1 回・ADPCM-A を 3 回に 1 回・ADPCM-B を毎回・チャンネルごとの出力を足して 16 ビットに丸める)。**メーターとミュートのため**で、足し算は同じ (ツールの `generate()` の結果と 1 バイトも違わない: 下)。18 回の繰り返しの先頭を使うのと同じ。
- **PPZ8**: ホストが作る FIFO の区間ごとに、フック (`mix_ext`) で `ppz8_mix` を足す (libopna の核が `opna_timer_mix_cb_t` で足すのと同じ順: チップの後)。
- **メモリ**: ホストは起動のときだけ確保する (チップ・FIFO (65536 フレーム = 256 KiB)・SSG の生の標本はすべて静的)。`FM98_ERR_NOMEM` になる所は呼び出しの途中に無い。**一度戻った状態** (電源を入れた状態の `save_restore`) を `load` のたびに戻す: ymfm の `reset()` はエンベロープの数・LFO・クロックの数を戻さないので、そのままだと**前の曲の後で同じ曲の音が変わる** (試験が見つけた)。
- **FIFO が一杯になったら**曲を打ち切る (`FM98_ERR_STALLED`)。ハンドラが周期より長くかかり続ける曲 (480 回の音色セットを毎回する曲) は、旗が立ちっぱなしでドライバがぐるぐる回る: ホストは書き込みごとに時間を進めるので、FIFO (約 1.2 秒分) が一杯になった所で止まる。**F2a の「作業量」の上限は、ymfm の核では書き込みの時間が先に効く** (1 回の呼び出しの時間は下)。
- **プリスケーラ (0x2d〜0x2f)** への書き込みは受けない (時間の模型を PC-98 の固定にしているので。PMD は書かない)。

## 状態の読み出し元の決め

画面が読む状態 (704 語。`pmdState.ts`) の同じ欄を同じ意味で埋める。**libopna の核は構造体を直に、ymfm の核は次から**:

| 欄 | ymfm の核の元 | 決めた理由 |
| --- | --- | --- |
| FM のチャンネルのレベル (6) | ホストがフレームごとに `m_fm.output(…, 1 << c)` を 6 回呼んで得る各チャンネルのピーク (libopna の `leveldata` と同じ「前に読んでからのピーク」) | `output(…, chanmask)` を 6 回は、1 回に全チャンネルを呼ぶのと仕事の量が同じ (各チャンネルを 1 回ずつ評価する)。**レジスタの影からは出力の大きさが出ない**。LOFI3・自作の曲で libopna の核と**同じ単位**: 実測 (3 秒後の FM1 の「前に読んでからのピーク」) は自作の曲で 215 と 215・LOFI3 で 1324 と 1324 (試験は比 0.8〜1.25 の範囲) |
| パン | レジスタ 0xb4+ch の bit 7/6 の控え | libopna の `lselect`/`rselect` と同じ意味 |
| ドラム 6 つの `playing` | 自前: 0x10 への書き込みで立て (bit 7 が dump)、`adpcm_a_engine::clock()` が返す「終わったチャンネルの集合」で下ろす | ymfm のチャンネルの `m_playing` は private。`clock()` の戻り値が終わりを教える。**ROM が無くても、サンプルの長さが済めば消える** (F2c の記録の「libopna は ROM が無いと `playing` が点きっぱなし」は、ymfm の側では起きない) |
| ドラムのレベル・左右 | 各ドラムの出力 (ROM が無ければ 0)・レジスタ 0x18+d の bit 7/6 | |
| ADPCM のレベル・パン | ADPCM-B の出力・レジスタ 0x101 | |
| SSG のレジスタ・ミュート | ホストの控え (全ての書き込みを控える)・`opna_set_mask` (hybrid では libopna の SSG のマスク) | ymfm にパッチは要らない (F2e-1 の事実) |
| ライブの音色 | FM のレジスタの控えから `tonedata` を作る (`tonedata_from_registers`)。LFO の AM (0x60 系の bit 7) が `am` に入る (F2c のレビューで `.opm` に AMS-EN を出すようにした) | `tonedata_from_opna` の置き換え |
| SSG のレベル | hybrid: libopna の `leveldata`。ymfm の SSG: ホストが生の標本 (チャンネルごと) から (係数は libopna の単位に合わせた: 下) | |

**FM のレベルは、パンの後の値**: ymfm はチャンネルの出力にパンを掛けて返す。パンの両方が切のチャンネルは 0 (libopna はパンの前の大きさ)。実機に近いのは ymfm の側 (出力されない)。**3 チャンネルのモード (0x29 の bit 7 が無い) では、第 4〜6 チャンネルは出力もレベルも 0** (ymfm と実機のとおり)。

**不具合の修正 (既存。libopna の核)**: libopna は演算子の番号 (1 2 3 4) で `slot` を持つ (レジスタ +4 が slot 2)。F2a の `put_tone` は、ライブ音色の `slot[s]` をそのままレコードの `slot[s]` に写していたが、レコード (曲の音色表と、ページの `pmdState.ts` の「`slots` の順はチップの 1 3 2 4」) はレジスタの順。**libopna の核のライブ音色は、演算子 2 と 3 が入れ替わって見えていた** (F2a の試験は SINE の音色で 1〜3 が同じなので見つからなかった)。`slot[1]` と `slot[2]` を入れ替えて直した (PCM は変わらない: 状態の語だけ)。試験 `says the live tone with the operators in the order of the tone table` が LOFI3 の `@0` で両方の核を見る。

## SSG の核の口

`fm98_pmd_set_core(chip, ssg)`: ssg の 0 は libopna の SSG (既定)・1 は ymfm の SSG。

- **libopna の SSG** (hybrid): ymfm の `ssg_override` に載せる (4 つの口: `ssg_reset`・`ssg_read`・`ssg_write`・`ssg_prescale_changed`。出力の口は無いので、ホストが自分で混ぜる)。**ymfm が SSG のレジスタを書くと、ホストが libopna の SSG (`opna_ssg_writereg`) にも流し、FIFO の区間ごとに `opna_ssg_mix_55466` で足す** (`flush`)。書き込みの前に区間を流して、「レジスタが変わる前のフレーム」は変わる前のレジスタで混ぜる。`set_fidelity` を呼び直す要はない (ホストは `generate()` を使わない)。
- **ymfm の SSG**: ymfm の `ssg_engine` を、チップとは別に自前で持って 4 出力サンプルに 1 回回し (249.6 kHz)、128 点先を見る Kaiser の sinc (遮断 24 kHz・β 9) で 55467 Hz に落とす。**PCM は `YMFMH_SSG_LAG` = 32 フレーム (0.58 ms) 遅れる** (フィルタが先を見るため)。利得は 0.2 (libopna と同じ大きさ。`fm98_set_options` の `ssg_mix_q16` が 0x10000 のとき)。ミックスは F2e-1 の道具 (`ymfm-tool.cpp`) と**同じ式**で、**道具の PCM と 1 バイトも違わない**ことを試験にした。

## API

- `fm98_pmd_set_core(chip, ssg)`: **`load` の前にだけ**。曲が読み込まれていれば `FM98_ERR_STATE` (呼ぶこと自体が間違い。曲は何も変わらない)。数が核の外・libopna の chip に ymfm の SSG は `FM98_ERR_ARG`。選びは曲を替えても残る。`fm98_pmd_core(0/1)` が今の chip/ssg。状態の flags の bit 7 (128) が ymfm の chip・bit 8 (256) が ymfm の SSG (`state()` の `chipYmfm`/`ssgYmfm`)。**既定は ymfm のハイブリッド**。
- ページ側: `load` の要求の `core?: { chip?: 'libopna' | 'ymfm'; ssg?: 'libopna' | 'ymfm' }` (省くと今の選びのまま・chip だけ `libopna` なら ssg も libopna)。`PmdCore.load` が曲を捨てて `set_core` を呼んでから読む。**最初の `load` だけが言う** (シークの巻き戻しの再読み込みは言わない。ROM と同じ)。`FmSongInfo.core` に曲が鳴る核が入り、`snapshot.info.core` で読める。


## ビルド・ライセンスの表示・大きさ

- **ビルド** (`apps/fm-audio/pmd/build.sh`): C と C++ を 1 つずつコンパイルしてリンクする。C は `emcc -std=gnu11` (従来のフラグ)・C++ は `em++ -std=c++17 -DNDEBUG` (共通のフラグの `-fno-exceptions -fno-rtti` が効く)。`-DNDEBUG` は ymfm の `assert` を外す (WASM の中の assert は trap でモジュールが終わる。ネイティブの fuzz は assert を**有効のまま**で流し、1 つも当たらなかった)。オブジェクトは固定の場所 `/tmp/fm-audio-work/pmd-obj` (ビルドのコンテナの中)。`ymfm_host.cpp` は `ymfm_opn.cpp` を `#include` する (FM エンジンのテンプレートの実体がそこにあり、1 チャンネルずつ出力する呼び出しに要る。リンカが他の翻訳単位の写しを見つけられるとは限らない: 最初の版は `undefined reference` で落ちた)。`ymfm_opn.cpp` は単独でビルドしない。
- **再現性**: 同じ入力から 2 回ビルドして、`pmd.wasm`・`pmd.mjs`・**`bundle.json` が同じバイト** (sha256 `0c4e30d5…`・`3347e34e…`・`26a7063f…`)。**レビューの後に `wrapper.c` へ `_Static_assert` を 2 つ足して (下) もう 2 回ビルドした: `pmd.wasm`・`pmd.mjs` は同じバイトのまま (`_Static_assert` はコンパイル後のコードを変えない)・`bundle.json` は入力の digest が変わって `a312f4ff…` になり、2 回で同じ。**コメントだけ違う 2 つのソースからも `pmd.wasm` は同じバイトだった。
- **ソースの束** (`fm-audio-sources.tar.gz`): `apps/fm-audio/pmd/` の中身 (`ymfm_host.cpp`・`ymfm_host.h` が増えた)・ymfm の固定したコミットの tarball (`engines.json` の `pmd` の `upstreams` に足したので、`pmd` のビルドに載る。`ymfm-probe` のためには F0 から入っていた)・パッチ・ビルドの道具が入る。`fm_audio.py check` は OK (入力の digest が束と同じ)。
- **ライセンスの表示**: `engines.json` の `pmd` の `license_expression` は `BSD-2-Clause AND BSD-3-Clause`・`upstreams` は `98fmplayer`・`ymfm`。ymfm の固定コミット (`81aec25c…`)・tarball の sha256・BSD-3 の原文 (`licenses/BSD-3-Clause-ymfm.txt`) は F0 が `ymfm-probe` のために持っていたものを再利用した。`THIRD_PARTY_NOTICES.txt`・`notices.json` は `fm_audio.py notices` で作り直した (差は `pmd` の題・ライセンス・含む上流の 3 か所)。ymfm は**パッチなしで使う** (`modified: false`)。libopna は 98fmplayer の中 (BSD-2。表示は既に)。**PMD の出どころの 4 つの文 (F4) は変えていない**。コードは写していない (ホストは ymfm の `ym2608`・`ymfm_interface`・`ssg_override` を継承し、`ymfm_opn.cpp` を include するだけ。libopna・98fmplayer のコードは上流のまま)。「このプレイヤーについて」の表示は `source-probe` が新しい題と ymfm を確かめる。
- **大きさ**: `pmd.wasm` は **132,907 → 170,611 バイト (+37,704・+28%)**。F2e-1 の見積り (ymfm の `ym2608` だけで 19 KB) より大きい: ymfm の FM エンジン・ADPCM・SSG に加え、ホスト・`std::vector` (状態の保存) と libc++ の部分が入った。`pmd.mjs` は 9,787 → 10,021。eval 無し (`-sDYNAMIC_EXECUTION=0`・試験が見張る)・CSP は変わらない (WASM は同じオリジン・`'wasm-unsafe-eval'` だけ)。メモリ: 宣言の最大 128 MiB のまま。最悪の場合 (最大の曲・PPC・PVI と PZI の 4 MiB を全部) で **42.4 MiB** (F2a の 40 MiB の見積りより 2 MiB 多い: ホストの FIFO 256 KiB・SSG の標本・チップ)。`memory` の試験の上限 64 MiB の中。

## ゴールデンと一致の確かめ

- **libopna の核は 1 バイトも変わらない**: `golden.json`・`rhythm-golden.json` は変えていない。LOFI3 の最初の 10 秒は参照ポート (w-dee/98fmplayer-webasm) の WAV と同じ `df9b33c2…` (WASM の試験・ネイティブの試験・`pmd-core.test.mjs` の 3 か所が、**ほかの曲を鳴らした後でも**)。LOFI3 30 秒 `f45ea63a…`・LOFI5 20 秒 `2cbccc36…`・自作の曲・テスト用 ROM の曲も同じ。`rhythm-golden.json` の 2 つも同じ。
- **ymfm の核のゴールデン** (`golden-ymfm.json`: `ymfm` = 既定のハイブリッド・`ymfm-ssg`): LOFI3 の最初の 10 秒・30 秒・LOFI5 の 20 秒・自作の曲 (SSG あり)・テスト用 ROM の LOFI5・F4 の ROM のドラムの曲・LOFI5 の 24 秒。SSG を使わない曲 (LOFI3・LOFI5) は 2 つの形で同じ。SSG のある自作の曲は違う。
- **ymfm の核の PCM = ymfm にレジスタ列を流した PCM** (主な根拠): エンジンが ymfm に書いたレジスタの列を、時刻 (単位) 付きで記録し (`harness pcm --trace`)、F2e-1 の道具 `ymfm-tool.cpp` に `--trace-unit output` で流す。**LOFI3 の 30 秒・LOFI5 の 20 秒 (F4 のリズムのイメージ入り)・自作の曲 (ymfm の SSG): 差が 0** (3.3 M・2.2 M・0.67 M の標本で 1 つも違わない)。
- **場面 12 個** (`scenes.py`: LFO・SSG-EG・チャンネル 3 の 4 つの周波数・ADPCM-A (リズムのイメージ)・ADPCM-B (RAM の 0・64・128・192 KiB から)・SSG・全アルゴリズム・包絡・音程・パン) を**エンジンのホスト** (`ymfmh_*`。`harness replay`: 書き込みの時刻はホストの模型) に流した PCM と、同じ列を道具のネイティブの ymfm に流した PCM が、**12 場面とも 1 バイトも違わない** (計 690 万フレーム = 約 2 分)。**場面はネイティブでだけ流している**: WASM にはレジスタを直に書く口が無い (足さない: 要らない口になる)。WASM とネイティブは、曲のゴールデン (WASM が作った `golden-ymfm.json` のハッシュをネイティブの PCM が満たす) でつながっている。曲を通る場面 (LOFI5 の FM3 拡張とリズム・ymfm の SSG の曲) は上の「エンジンの PCM = 道具」。
- ネイティブのビルドと WASM の PCM が同じ (LOFI3 30 秒・LOFI5 20 秒・自作の曲を、ymfm と ymfm の SSG の 2 つの形で)。ブロックの大きさ (1000・4096・16384) で PCM が変わらない (WASM・ネイティブとも)。

## 試験の件数

| | 件数 |
| --- | --- |
| Node: `pmd-engine.test.mjs` + `rhythm-rom.test.mjs` を核ごとに | libopna **90**・ymfm **90**・ymfm-ssg **90** (どれも全部通る。F2a・F4 の 90 件が libopna の核で今まで通り通る) |
| Node: `pmd-core.test.mjs` (新規) | **27** (核の選び 6・libopna の核が参照のとおり 2・ymfm の足すもの 8・SSG の 2 つの形 4・時間 2・速さと限界 5) |
| Python: `test_fm_audio_ymfm_glue.py` (新規。ネイティブ) | **8** (道具との一致 3・場面 12 個 (1 件に 12 の subTest)・WASM のゴールデンとの一致・libopna の核が参照のとおり・ブロックの大きさ・短い fuzz) |
| Python: `test_fm_audio_pmd.py` | 41 (前は 34: 足したのは ymfm の上流 3・核の選びの検め・時間を進めない書き込みの場所・ホストが確保しないこと・核ごとに流す Node の試験 1。全部通る: 93 秒) |
| vitest (FmMusic の 34 ファイル) | 501 件が通る (足したのは 5 件: `pmdEngine` 3 (実 WASM で核を頼む・核を言う・シークの再読み込みは核を言わない)・`engineSession` 1・`fmPlayer` 1)。全体の `vitest run` は下 |

## fuzz (ASan + UBSan。ネイティブ gcc/g++ + 上流 + `wrapper.c` + C++ のグルー)

`scripts/fm-audio/pmd-test/native/harness.c` の `fuzz` (`fuzz.inc`): **構造化した曲** (ヘッダと 11 のパートに、ランダムなコマンドの列。`0xef` で**任意のレジスタ** (LFO・SSG-EG・ADPCM-A/B・プリスケーラ・タイマー) を書く・`0xe0`/`0xe1`/`0xeb`/ジャンプ・トーンテーブル) と、LOFI3・LOFI5 の**壊れたコピー** (9 通り: 切り詰め・ヘッダの書き換え・ランダムな書き換え・0x80 以上の上書き・自分への跳び・尾・64 KiB の端のオフセット・トーンテーブルが遠く・レジスタのポーク)。核は 3 つの組み合わせをランダムに。1 件ごとに: リズム ROM の差し替え (正しい・零だけ・外す)・マスク・音の設定・PPC/PVI/PZI のランダムなファイル・**右と間違いの大きさのブロックの `render`**・`skip`・状態 (小さすぎる容量)・**曲の上に曲を読む**・**曲が読み込まれている間の `set_core` (必ず `FM98_ERR_STATE`/`ARG`)**・`text`・`tone`・`tone_string`・`pcm_name`・`measure` (巨大な回数・奇数のポインタ)・スタックのアドレス/NULL/バッファの途中・端の外のポインタ。**ASan -O1 + UBSan。assert 有効**。
**結果** (種 101〜104。各 1500 件): **6000 件・曲が読み込めたもの 4625・拒否 1375・呼び出し 76,219 回 (うち、曲が読み込まれている間の `set_core` を断られたもの 3908)・エラー 0・assert の失敗 0・ハング 0** (終了状態 0)。UBSan の報告は `left shift of negative value` だけで、**全部 98fmplayer の既知の未定義動作** (`fmdriver_pmd.c:1720`・`:1782`・`opnadrum.c:76`・`opnafm.c:69`・`:233`・`:235`。F2a の記録の「直していない (報告のみ)」と同じ種類)。**ymfm・ホスト・ラッパーの側の報告は 0**。ネイティブの短い fuzz (300 件・非サニタイザ) は `test_fm_audio_ymfm_glue.py` に入っている。

## 速さ・メモリ・限界

- **速さ** (Node の WASM。同じプロセスの中で 3 つの核を 4 回ずつ交互に流した最短。**測ったときの機械の負荷は 8〜11 (他のセッションが動いていた)**: 数は静かな機械の値より低い。比で読む): LOFI3 の `render` は libopna **22.7 倍**・ymfm (ハイブリッド) **30.4 倍**・ymfm-ssg **29.1 倍**・LOFI5 は 30.9・18.8・22.2 倍 (実時間の何倍か)。`skip` (シーク) は LOFI3 で 22.1・22.8・25.8 倍・LOFI5 で 31.1・20.0・23.0 倍。`measure` (LOFI3・2 周) は 1.4 ms・1.4 ms・2.4 ms (チップを使わない別の実行: 核に依らない)。**ymfm の核は libopna の核と同じ桁 (0.6〜1.35 倍)**。F2e-1 の見積り (ネイティブで libopna 38 倍・ymfm 38 倍・Node の WASM で ymfm 約 72 倍 (ドライバなし)) より、ドライバ・メーター・チャンネルごとの出力・FIFO を含む分だけ遅い。**F2b の「実時間の約 32 倍」の下限は、静かな機械で測った libopna の値** (その数字は今の機械では負荷で再現しない: libopna 自身が 22〜31 倍)。ymfm の核は libopna の核を下回らない (比 0.6 以上を `pmd-core.test.mjs` が見張る・絶対値 8 倍以上)。
- **累計の作業量の打ち切り** (`FM98_ERR_STALLED`): ymfm の核でも効く (全部の試験・`hostile-worker.mjs` の 6 つの場面が 3 つの核で通る)。**ただし、作用のしかたが違う**: 書き込みごとに時間が進むので、書き込みの多い曲 (`toneFlood`: 1 tick に 480 回の音色セット) は F2a の作業量 (1 フレーム 4 回) の上限に届く前に、**FIFO が一杯になって打ち切られる** (ブロック 0 で `STALLED`・最悪のブロック 24 ms・合計 24 ms。libopna の核は作業量で切れて 7〜14 ms)。`allSelfJump`・`selfJump`・`cutAfterLoopMark` (コマンドを読むだけで書かない曲) は作業量の上限と tick の上限 (パッチ) で、核に依らず同じ。`measure(1, 0xfffff)` は 16〜24 ms で結果 2。**1 呼び出しの時間は F2a の上限の範囲** (`render(4096)` は 24〜71 ms: ymfm-ssg の `toneFlood` は FIFO を一杯にする分だけ長い)。
- **メモリ**: 上。ホストの確保は起動のときだけ。

## 変異

**エンジンの C/C++ (68 件)**: 直した所ごとに入れた (ホスト・ラッパー。11 の領域)。**1 つの docker の実行で 68 個の WASM を作り** (固定の emsdk のイメージ・同じフラグ。つくり方は `~/f2e3-work/mut` の作業用で、リポジトリには置いていない)、それぞれに Node の試験 (`pmd-core.test.mjs`・`pmd-engine.test.mjs` を ymfm・ymfm-ssg・libopna・`rhythm-rom.test.mjs` を ymfm) を流し、1 つでも落ちれば落とした。**最初は 10 件が生き残った**。試験を足して (ADPCM-B・6 つのドラム・ADPCM のパン・重い tick) 7 件を落とした。

| 領域 | 件 | 落ちた | 入れた変異 (抜粋) |
| --- | --- | --- | --- |
| 書き込みの時間 | 6 | 6 | 間隔を 0・1・200 に・初期化に時間を足す・PPC に時間を足す・時間なしを戻さない |
| タイマー | 6 | 4 | 周期を倍に・丸めを変える・タイマー B を回さない・IRQ を上げない |
| 外部読み | 5 | 5 | ROM の境 (4096・1 バイトずらす)・RAM の読みの境 (64 KiB)・RAM の書きの境・書きを捨てる |
| SSG | 9 | 8 | 利得 0.25・先読みの遅れ 8・`*2/3` を外す・SSG のマスク・遮断周波数・libopna の SSG を混ぜない・書きを渡さない・PPZ8 を混ぜない・読みの添字 |
| 核の選び | 8 | 8 | 曲の途中の検めを外す・libopna に ymfm の SSG を許す・数の範囲・既定の chip・既定の ssg・flags のビット 2 つ・検めの前に書く |
| 状態の読み出し元 | 14 | 14 | FM のレベルの添字・パンの入れ替え・AM のビット・演算子の並び・バンク・ドラムの dump の向き・ドラムの終わり・ドラムのレベルの添字・ADPCM のレベル・ADPCM のパン・ドラムの左右・libopna のライブ音色の並び・3 チャンネルのモード・レベルの最大 |
| ミュート | 5 | 5 | FM のマスクを無視・ドラムのビット・ADPCM のビット・`set_mask` を渡さない・SSG のビット |
| リズム ROM | 5 | 5 | 渡さない・後から渡したのを使わない・外したのを使わない・ROM が無くても出す |
| ステータス | 5 | 5 | タイマーの旗を落とす・上と下を取り違える・busy を返さない・SSG の読みの添字・プリスケーラを受ける |
| 電源を入れた状態に戻す | 2 | 2 | 戻さない・レベルを戻さない |
| FIFO | 3 | 3 | 満杯の検めを 4 倍に・SSG の区間を流さない (書きの前・割り込みの前) |

**落ちなかった 3 件と理由**:
- `timer-after-fm` (タイマーとフレームが同じ単位のとき、フレームを先に作る): **PMD では等価**。タイマーの満了は常に 18 の倍数の単位 (周期は 16 フレームの倍数・時刻 0 から) で、ハンドラの最初の書き込みは常に 0x27 (タイマーの制御) で音を変えない。
- `irq-nested` (割り込みの中に入り直さない検めを外す): 重い tick を作る曲 (`overload-tick-2s`: 最初の tick が周期より長い) では、入り直しても音が同じだった (入り直したハンドラが残りの無害な書き込みを済ませるだけ)。ドライバの状態を壊す曲は作っていない。**検めが無いことの害は確かめていない**。設計の理由 (実機は割り込みを止める) は変えない。
- `hook-ppz8-off` (PPZ8 を混ぜない): **PPZ8 を鳴らす曲の試験が無い** (上の「見られなかったこと」。F2e-2)。

**ページ側 (TypeScript 10 件)** (`pmdCore.ts` 5・`engineSession.ts` 4・`fmPlayer.ts` 1): vitest の `FmMusic` を流して、**9 件が落ちた**。生き残った 1 件は `song.core = undefined` (最初の `load` の後で核の頼みを消す) を外した変異で、**等価**: シークの巻き戻しの再読み込みは `song.core` でなく `undefined` を渡すので、消さなくても挙動が変わらない (ROM の `song.rhythmRom = undefined` と同じ防御)。

**Python の検め** (`test_fm_audio_pmd.py` の `WrapperGuards`・`Upstream`): ソースを読む試験。**9 件を入れた**: `fm98_pmd_set_core` の曲の途中の検めを外す・書き込みを検めの前に置く・既定の chip を libopna に・`pmd_init` の時間なしを外す・時間なしを戻さない・ホストに `push_back`・ホストに `malloc`・`build.sh` の C++ の行の `-DNDEBUG` を外す・`ymfm_opn.cpp` を単独のビルドに足す。**最初は 8 件が落ち、1 件 (`-DNDEBUG` を外す) が生き残った**: 同じ文字列がコメントにもあったため。コマンドの行を見る正規表現に直して**落ちるようにした (9/9)**。

## 見られなかったこと

- **聴き取り (F13)**: 3 つの核 (libopna・ymfm のハイブリッド・ymfm の SSG) の聞き比べ・遅いアタックのパッドの立ち上がり・SSG の低音量 (ymfm の SSG は音量 4 で libopna より 18% 大きい)・LFO の脈動・ADPCM-B・ALG 4 のステレオ (libopna が基準に近い条件。F2e-1)。この段は**聴いていない**。
- **PPZ8 を鳴らす試験**: `song-builder.mjs` が 11 のパートまでしか作れず、PPZ8 を鳴らす曲を作っていない。ホストの `mix_ext` が `ppz8_mix` を足す順 (libopna の核と同じ: チップの後)・FIFO の区間の分け方 (`flush`) が PPZ8 の音を変えないことは、**確かめていない** (変異 `hook-ppz8-off`・`flush-before-irq-lost` が落ちない可能性: 下)。F2e-2 (PPZ8) で曲を作って確かめる。
- **実機との差**: どの核が実機の OPNA に近いかは、この段の材料に無い (F2e-1 の調査 §10 のまま)。
- **ステータスの busy ビット (bit 7)**: PMD は読まない。ホストは返す (`ymfm_is_busy`) が、試験は無い (変異 `status-busy-never` が落ちない: 下)。
- **CSM**: PMD は使わない。ホストはタイマー A の満了を ymfm に渡すので、CSM の曲は鳴るはずだが、試験していない。
- **ブラウザの確認**: `player-probe`・`viewer-probe`・`source-probe` の結果は下。

## 設計との食い違い・親に知らせること

1. **既存の不具合 (libopna の核のライブ音色の演算子 2 と 3 が入れ替わっていた)** (F2a): 上のとおり直した (状態の語だけが変わる・PCM は変わらない)。F2c・F2d の画面の音色パネル・`.opm` の書き出しが、libopna の核では演算子 2 と 3 を取り違えて見せていた。ymfm の核では最初から正しい順。
2. **ymfm の核の曲は libopna の核より少し早い** (テンポが変わる曲): ymfm はタイマー B の周期の値 (0x26) を書き換えても今の周期を作り直さない (実機のとおり)。PMD は最初の tick でテンポを書くので、**ymfm の核の曲の時間は (曲のテンポの周期 − 初期の周期 896 フレーム) だけ早い** (テンポの速い曲では逆に遅い。LOFI3 で 910 フレーム = 16 ms 早い・大きさは最大でも 3200 フレーム = 58 ms)。`measure` (tick の数 × 名目の周期) はそのぶん長めに答える (ページの長さの表示・ループの位置がその差だけずれる)。libopna の核の動きは変えていない。**画面の設計への影響**: シークは `skip` でフレームを数えるので、位置の表示と実際の音は同じ。ループの表示 (`measure`) と実際の音のループには ≤58 ms の差。
3. **F2e-1 の依頼の「初期化の約 600 回の書き込みで 832 フレーム遅れる」は再現しなかった** (上): `pmd_init` は LOFI3 で 16 回。時間を進めない書き込みにした理由は PPC (26 万回) と曲の時間の純粋さ。
4. **F2a の作業量の上限は、ymfm の核では書き込みの多い曲に効かない** (書き込みが時間を使うので、FIFO の満杯が先に切る): 上。上限の意味 (1 呼び出しの時間) は保たれている。
5. **画面の「チップ」の選びは足していない** (依頼どおり)。API (`core` の口・`FmSongInfo.core`) までで、画面は別の段。
6. **`ymfm_opn.cpp` を `#include` する**: ymfm の翻訳単位を 1 つにまとめた (依頼は「写さない」・これは写しでなく取り込み)。`ymfm_opn.cpp` を別にビルドする形は、テンプレートの実体が見つからずリンクが落ちた。
7. **`ymfm` の `reset()` は電源を入れた状態に戻さない** (エンベロープの数・LFO・クロックの数が残る): 保存した状態を `load` のたびに戻す形にした。前の曲が同じ曲の音を変えた (試験が見つけた)。ymfm の固定したコミットの性質: 上流の課題かは調べていない。
8. **ホストの SSG のメーターの係数 0.75** は、libopna の SSG の音量 15 の値に合わせた (低音量では最大 18% 大きい)。実機の値ではない。

## F2e-2 (PMD の欠け: PPS・P86・PPZ8・外部音色) への引き継ぎ

- **核に依らない**。ただし PPZ8 は、ホストのフック (`mix_ext`) が `ppz8_mix` を足し、`ymfm-ssg` では PPZ8 が FM・SSG より 32 フレーム早く混ざる。PPZ8 を鳴らす曲 (PVI/PZI のバンクを使う曲) を作る道具が先に要る (`song-builder.mjs` は 11 のパートまで)。それができれば `hook-ppz8-off`・`flush-before-irq-lost` の変異が試験で落ちるようにできる。
- PMD の `SE<op>,<mode>` (2020 年以降の SSG-EG) はドライバの側の仕事で独立 (ymfm の核は `0x90` を書かれれば鳴らす: LFO・SSG-EG の試験は `y` のポークで確かめた)。

## F13 (聴き取り) への引き継ぎ

- 3 つの核は `FM_AUDIO_PMD_CORE=libopna|ymfm|ymfm-ssg` (試験) か `fm98_pmd_set_core` (エンジン) か `load` の `core` (ページ側) で選べる。同じ曲を 3 つの核で聞き比べて、**SSG の核 (libopna か ymfm か) を決める**: 論点は、SSG の低い音量 (1・2: 最大 4.5 dB)・ノイズの位相・エンベロープの 1 歩の表 (調査 §6)。
- LFO 付きの曲 (実曲での使用率は不明): `pmd-core.test.mjs` の `lfoSong` (0xe0・0xe1 と音色の AM) が、自作の鳴らし方の例。
- ymfm の核の曲の時間のずれ (上の 2) は、聞き比べで気づく差ではないが、曲の頭の入り (最初の tick の周期が 896 フレーム) が libopna の核より少し短い。

## 止まった試験の原因

**原因** (コーディネーターの連絡): `pmd-core.test.mjs` が親のシェルの後で 33 分 CPU を使い続けた。**原因は出荷するコードではなく、変異の流し方と変異そのもの**: 変異 `timer-b-never` (タイマー B を回さない) では、期限の切れたタイマー B の満了時刻が捨てられずに残り、`run_to` の `min` が過去の時刻を返し続けて**進まずに回り続ける** (再現: その WASM に `pmd-core.test.mjs` を流すと、曲を読む試験の全部が 40 秒の `timeout` で落ちる)。基準のコードでは満了の処理が必ず `timer_end_` を `kNever` に戻してから ymfm に渡す (A と B の両方を回す) ので、残らない (`clocks` は 144 以上)。私の流し役 (`run.py`) は 200 秒で `node --test` を殺したが、**その子 (試験のファイルを走らせるプロセス) は殺さず**、持ち主のいない孤児が回り続けた。**直し**: 変異の流しは今後使わない。リポジトリの `test_fm_audio_pmd.py` の Node の試験の実行を、**プロセスグループごと 300 秒で殺す**形に変えた (止まる試験が親より長く生きない)。出荷のコードの `run_to` に「進まなければ止める」守りは足していない (基準では起きず、足すと再ビルドと検証のやり直しになる)。足すかは親が決める。

## 検証

- `python3 -I -m unittest discover -s scripts/tests`: **265 件 OK** (skip 10 は `test_fm_chip_compare` の 3 つの道具が無いぶん・前から)。`test_fm_audio_ymfm_glue.py` 8 件 (37 秒)・`test_fm_audio_pmd.py` 41 件 (93 秒)。
- Node: libopna・ymfm・ymfm-ssg の各 90 件 (+ ymfm の核向けの 1 件: libopna では skip)・`pmd-core.test.mjs` 31 件。**ASan+UBSan の fuzz**: 上 (6000 件・エラー 0)。
- `chip-compare/ymfm-tool.cpp` を変えた (`--trace-unit`) ので、変える前の版と新しい版を、場面 6 つ (LFO・SSG-EG・SSG・リズム・ADPCM-B・ch3) のフレーム単位のトレースに流して**同じ PCM** (`expected/summary.json` は変わらない見込み: 道具の三つ全部は作っていない: 手元に `prepare` した作業の場所が無い)。
- `tsc -b` エラー 0 (`node_modules/.tmp` への書き込みの権限の報告 TS5033 だけ・前から)・`eslint .` エラー 0 (警告 103 は前から)。`fm_audio.py check`・`notices --check` OK・`scripts/check-doc-links.py`・`check-code-doc-refs.py` OK・`assets-dist.py verify apps/fm-audio/fm-audio-assets.manifest.json` は NG のまま (最初の Release の前の状態で F0・F4 から変わらない)。
- **ページ側**: `viewer-probe` **160/160**・`player-probe` **76/76** (既定の核の ymfm で。dev・本番の CSP の下・secure/平文)・`source-probe` **secure 75/75・plain 75/75** (最初の流しで secure が `hello.m` の表示の 20 秒の待ちで落ちたのは、機械の負荷 15 のとき。負荷が下がってから流し直して通った)。**全体の `vitest run`: 266 ファイル・2,393 件 (前は 2,388。足したのは 5 件) で 2,392 件が通り、1 件が落ちる**: `serverThumbnailExtensions.test.ts` の「Rust の表を読む」で、**他のセッションの未コミットの Rust の変更 (`media_types.rs`・`song_text.rs` の `.m` の拡張子) による**もので、この段の変更ではない。最初の全体の流し (負荷 14) では、5 秒の既定の時間切れで 5 件落ちた (うち 1 件は `pmdEngine.test.ts` の壊れた曲の試験で、30 秒に延ばした。残りは他の領域の時間切れで、流し直して通った)。
- 再ビルド: 上 (同じ入力から 2 回で `bundle.json` まで同じバイト)。ネイティブの `scripts/fm-audio/pmd-test/native/build.sh` でビルドした libopna の核は LOFI3 の 10 秒が参照の WAV `df9b33c2…`。
- 作業の場所 (`~/f2e3-work`・`~/.cache` の展開・docker の出力) は、最後に消した。

## レビューの後の直し (3 点)

レビュー (重い穴なし。fuzz をレビュー役が自分で 1000 件流してエラー 0) の指摘だけを直した: (1) `build.sh` の実行権限 (100755) を戻した。(2) `wrapper.c` に `_Static_assert(YMFMH_RAM_SIZE == OPNA_ADPCM_RAM_SIZE)` と `YMFMH_ROM_SIZE == OPNA_ROM_SIZE` を足した (ホストの外部読みの境界は、渡されるバッファの大きさと同じ、という前提)。(3) `test_fm_audio_ymfm_glue.py` のネイティブビルドの置き場を `FM_AUDIO_TEST_WORK` (既定 `~/.cache/fm-audio-tests`: ディスク) にした。親の決め: libopna の核のライブ音色の修正はこの段に入れる・ymfm の核の曲が最大 58 ms 早いのは受け入れる・`pmd.wasm` の大きさは今のまま (libopna の核を外すかは F13 の後)・`run_to` の「進まなければ止める」守りは足さない。

## 親に聞きたいこと
(以下はレビューの前の質問。上の決めで答えが出ている)


1. **libopna の核のライブ音色の修正** (演算子 2 と 3): 状態の語が変わる既存の不具合の修正をこの段に入れた。別の段に分けるなら、`put_tone` の 1 か所を戻せばよい (PCM は変わらない)。
2. **ymfm の核の曲の時間が libopna より早い** (テンポが変わる曲。上の 2): 画面の長さ・ループの表示は `measure` に頼っている。ymfm の核のときだけ、**最初の tick の周期を足して補正する**案がある (`measure` が `(256 − 初期の timer B) × 16` を最初の tick に足す)。補正するか、差 (≤58 ms) を受け入れるか。
3. `pmd.wasm` が 28% 大きくなった (132,907 → 170,611)。libopna の核を外す案 (ymfm だけにする) は聴き取りの後。
