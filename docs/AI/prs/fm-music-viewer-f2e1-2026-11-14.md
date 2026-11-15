# FM 音源ビューア F2e-1: チップの核の比較の道具 (libopna・ymfm・Nuked-OPN2) (2026-11-14〜15)

方針: [fm-music-viewer-2026-11-14.md](../plan/done/fm-music-viewer-2026-11-14.md) の F2e (★)。前の段: [F2a](fm-music-viewer-f2a-2026-11-14.md) (ラッパー・ゴールデン)・[F4](fm-music-viewer-f4-2026-11-14.md) (リズム ROM を ymfm で確かめた手順)。
**事実は [research/open/fm-chip-cores-2026-11-15.md](../research/done/fm-chip-cores-2026-11-15.md)、判断は [plan/open/fm-chip-core-choice-2026-11-15.md](../plan/done/fm-chip-core-choice-2026-11-15.md)、この文書は「何を変えたか・どう確かめたか」の記録**。手順の本体は `docs/fm-audio.md` の「チップの核の比較 (F2e-1)」。
**核は差し替えていません** (エンジンの WASM・`wrapper.c`・`golden.json`・`engines.json`・`notices.json`・`THIRD_PARTY_NOTICES.txt` は変えていない。決めるまでは libopna)。Release・タグは作っていません。

経緯: 2026-11-14 に libopna と ymfm の 2 つの比較と「ハイブリッド推奨」を書いてレビュー役に渡した。レビュー役は道具の正しさを全部再現したうえで、**推奨は基準が無いまま傾いていた**として止めた (比べた核が 2 つだけ・SSG-EG は 98fmplayer のドライバが対応していない・libopna の bit-perfect の領域と参照ポートの WAV との一致を手放す)。2026-11-15 に、基準の核 (Nuked-OPN2) を足し、記録を事実と判断に分け、推奨を取り下げた。

## 変えたもの

| 場所 | 中身 |
| --- | --- |
| `scripts/fm-audio/chip-compare/libopna-tool.c`・`ymfm-tool.cpp` | libopna 側 (ドライバのダンプ・トレースの再生)・ymfm 側。ymfm 側の SSG のフィルタの中心を `(18n+6.5)/4` から正しい `(18n+7)/4` に直した |
| `nuked-tool.c`・`nuked.json` | **新規**。Nuked-OPN2 に OPNA の FM のレジスタを OPN2 のポートへ写して流す (調査 §1)。`nuked.json` が上流の commit・tarball の sha256・ライセンス文の sha256 を持つ。**Nuked のソースはリポジトリに入れていない** (`prepare` が作業の場所へ取り、sha256 を検めて展開する。ymfm と同じ流儀)。`engines.json`・`notices.json`・`licenses/` に行を足していない (どの束にも入らず、測定の基準としてだけ使うので。入れるときは 3 つとも要る) |
| `rtrace.py`・`songs.mjs`・`analyze.py`・`chipcompare.py` | トレース・曲・数値・流す役。足したもの: Nuked の 3 者比較 (`run3`・`check3`・`closeness`)・ブロックごとの残差 `blk_resid_db_med`・指標ごとの許容 (`tolerance`)・`--metrics-only`・`versions`・`ssg_env_probe` (SSG の包絡の形の原因を割る)・ツールの版の出力 |
| `scenes.py` | 場面を 11 から 12 に: **`adpcm-b`** (256 KiB の RAM の 0・64・128・192 KiB に置いた 2 KiB を 4 か所から鳴らす・リピート・速さ 3 通り・音量 2 通り・左右) |
| `expected/summary.json`・`expected/nuked-summary.json` | 期待値 (PCM の sha256 と数値)。前者は 2 つの核の全場面、後者は FM だけの 3 者 |
| `scripts/tests/test_fm_chip_compare.py` | 試験 40 件 (前は 22 件) |
| `docs/fm-audio.md` | 「チップの核の比較 (F2e-1)」の節を書き直した (手で流す手順・CI に載せない理由) |
| `docs/AI/research/open/fm-chip-cores-2026-11-15.md` | **新規** (事実) |
| `docs/AI/plan/open/fm-chip-core-choice-2026-11-15.md` | **新規** (選択肢・推奨なし) |
| `docs/AI/plan/open/fm-music-viewer-2026-11-14.md` | §5 の F2e の行・§8 の 2 行に結果を足し、「F2e-1 の結果」の節に設計との食い違い 4 点を書いた |

## 最初の記録の主張の直し (レビュー役の指摘)

| 指摘 | 直し |
| --- | --- |
| SSG-EG を駆動するコマンドは PMD に無い、は古い | 「2019 年末の公開版 (pmdsrc `e545bfdb`) まで」に限り、**2020 年に `SE<op>,<mode>` が入った** (mml-guide。pmdwin.dll の 2020 年以降の版と NekoProject II の fmgen は対応・98fmplayer・DOSBox-X・PMDDotNET・MML2VGM は未対応) を書いた。98fmplayer の PMD・FMP のドライバに SSG-EG の処理が無いことを自分で grep して確かめた。**ymfm に替えて SSG-EG が鳴るのは `y 0x90,…` で直に書く曲だけ**で、核を替える動機としては弱い。ハード LFO は動機として残る (調査 §4) |
| 「ymfm の方が実機に近い可能性が高い」 | 削った。逆の材料 (libopna は限られた条件で実チップと bit-perfect と主張・ymfm は精度が目標でないと言う・Furnace が ymfm 単独の FM を less accurate と書く【報】) と、基準の Nuked を足した 3 者の結果 (条件ごとに近い核が違う) を並べた |
| 「LFO を切っても AM に減衰が付く」は実機の癖 | `ymfm_opn.cpp` の注は「MegaDrive の Venom が期待する」で、**YM2612 の発見**。YM2608 の実機では確かめていない、と書いた |
| LOFI3・LOFI5 の特徴 | 「SSG と ADPCM-B の書き込みを使わない・FM とリズムだけの 2 曲で、FM の AR・LFO・SSG-EG の特別な使用は 0」を足した (調査 §4) |
| SSG の +13.98 dB の解釈 | ymfm は 3 本の出力を返すだけでホストが利得を掛ける・実機でも FM と SSG は別の端子で基板の抵抗で混ぜる・SSG の水準は基板ごと・libopna の「PC-9801-86 相当」の根拠の測定は見つからなかった、と書き、「SSG は libopna のまま」の根拠を弱めた (選択肢 D = SSG も ymfm + 利得 0.2 を C と並べた) |
| `ssg_override` の事実 | API は実在 (`ssg_reset`・`ssg_read`・`ssg_write`・`ssg_prescale_changed`)・出力の口は無い・設定のあとに `set_fidelity` を呼び直す、を書いた |
| 試作の事実 | グルーは C のドライバ側と C++ の ymfm のホストに分ける・初期化の書き込みで曲全体が 832 フレーム遅れる・`pmd/build.sh` は言語別のコンパイルが要る、を F2e-3 の見積りに書いた (plan) |
| SSG の測り方の限界 | ymfm 側のフィルタの中心 (直した)・「源の差 + フィルタの差」・PCM のハッシュの移植性 (`sin`・`sqrt`・`lrint`)・ツールチェーンの版 (`chipcompare.py versions`)・`ssg-env` の形 9 の高速の差の原因 (**割れた**: 階段の時刻は 1〜2% で一致・差は 1 歩を振幅にする表と直流の取り方) を調査 §5 に書いた |

## 試験と変異

**試験 40 件** (標準ライブラリだけで動く 15 件・NumPy が要る 15 件・ツールと NumPy が要る 10 件。実行の最初に、skip する理由を標準エラーに 1 行出す):

- トレースの形式・フィルタ・特徴の数え上げ・場面の同一性とその期待値・レジスタのオフセット。
- **指標ごとの単体試験** (`AnalyzeMetricTests`): 音量差・左右の釣り合い・重心とピーク・帯の差・包絡 (指数の減衰の 10% の時刻 = τ ln 10 = 460 ms・包絡の差)・アタック (傾きが 0.5 秒の増加の 90%)・雑音を足したコピーの残差 (−40 dB 付近)・直流・下位 10% のブロック・無音。許容は指標ごと (相関 0.0006・dB 0.011・Hz と ms 0.11・整数は一致)。
- `closeness` の数え上げ・`diff` の許容・Nuked の pin。
- ツールを `prepare` してあれば: `selftest`・場面と曲の期待値 (FM・SSG・リズム・ADPCM-B・PMD の ADPCM) と**libopna 側の PCM の sha256 (整数の計算でどの機械でも同じ)**・**ADPCM-B が 64 KiB を超える領域を 2 つの核で同じに鳴らす**・Nuked が FM のレジスタだけを取り音の大きさが libopna と合う・**Nuked と ymfm に LFO が聞こえ libopna に聞こえない**・3 者の数値の期待値・**キー OFF と同じフレームのキー ON** (libopna は再発音・ymfm と Nuked は時間を置くと再発音し、置かないと音が出ない)。

**変異**: 2026-11-14 に、道具の時刻の取り方・レジスタの順・サンプルレートの変換・マスクの扱いを変えた非等価な 28 件 (C/C++ 12・Python 16) を入れ、28 件とも落ちた (等価と判断して外した 2 件: ymfm の FM を 18 回の繰り返しの途中で取る・SSG の源を保持される 4 回のうちの 2 回目で取る)。主な物: 書き込みを 1 フレーム遅らせる・トレースの時刻 +1・0x28 の値の順・ADPCM RAM を付けない・SSG の YMF288 モード・FM を 1 サンプル遅らせる・ymfm のリズム ROM の読みを 1 バイトずらす・書き込みの時間を無視する・第 2 バンクの書き込みを第 1 バンクへ・フィルタの遮断・`only_fm_channel`・`only_rhythm`・`strip_lfo`・dB の式・ラグの符号・直流の除去。2026-11-15 には、今回足した所ごとに入れて、単体試験で落ちるかを見た (`CAUGHT`/`ALIVE`)。

今回足した所に 26 件を入れた (Nuked 5・ymfm の ADPCM-B と SSG 3・`analyze.py` 10・`chipcompare.py` 5・`rtrace.py` 1・`scenes.py` 2)。**初回は 25 件が落ち、1 件が生き残った**: Nuked のレジスタの写しで第 2 バンクを第 1 ポートへ送る変異 (どの試験も第 2 バンクのチャンネルを Nuked で鳴らしていなかった。LOFI3・LOFI5 は第 2 バンクを使うが、試験の 3 者の場面は使わない)。**試験 `test_nuked_plays_the_second_bank_too` を足して落ちる**ようにした (そこで、ymfm は 0x29 の bit 7 が立っていないと第 4〜6 チャンネルを出さない、という事実にも当たった: PMD は 0x83 を書くので曲では起きない)。
また、帯の幅を半分にする変異と、静かなブロックを数える変異は、初回は**ツールの要る期待値の試験でしか落ちなかった**。そこで指標の単体試験 (`test_a_band_is_a_third_of_an_octave_wide`・`test_quiet_blocks_do_not_count_for_the_correlation`) を足して、NumPy だけで落ちるようにした。**3 件を作り直して流した結果は全部 `CAUGHT`**。

| 変異 | 落とす試験 |
| --- | --- |
| Nuked: 第 2 バンクが第 1 ポートへ | `test_nuked_plays_the_second_bank_too` (足した) |
| Nuked: 0x22 (LFO) を渡さない | 3 者の数値・LFO の試験 |
| Nuked: 1 フレームが 23 サイクル | キー OFF→ON・LFO・3 者の数値 |
| Nuked: 書き込みの時間を置かない | キー OFF→ON・FM のレジスタだけ・LFO |
| Nuked: YM2612 のモード | キー OFF→ON・FM のレジスタだけ・3 者の数値 |
| Nuked: 書き込みの時間の引数を渡さない・利得を変える | キー OFF→ON / FM のレジスタだけ・3 者の数値 |
| ymfm: ADPCM-B の RAM の読み・書きを 64 KiB で切る (レビュー役の m11) | `test_adpcm_b_plays_from_past_64_kib_in_both_cores`・期待値 |
| ymfm: SSG のフィルタの中心を 0.5 µs 早める | 期待値の試験 (**単体の指標では見えない差**。数値のわずかな移りで落ちる) |
| `analyze.py`: ピーク・重心の周波数・左右の釣り合い・ブロックの残差の根・アタックの 90%→80%・減衰の 10%→20%・包絡の刻み 10 倍・帯の幅・ピークの入れ替え・静かなブロックの扱い | 指標ごとの単体試験 (NumPy だけで落ちる) |
| `chipcompare.py`: `closeness` の向き・引き分けの幅・相関の許容を緩める | `test_closeness_counts_the_nearer_core_and_ties`・`test_the_tolerance_of_the_check` |
| `rtrace.py`: ch3 の特殊モードのビット | `test_features`・場面の試験 |
| `scenes.py`: ADPCM-B の終了アドレス・符号化の step | 場面の同一性・ADPCM-B の試験 |

レビュー役の変異のうち、`check` だけが落とすと報告された物 (m04・m07・m08・m12・m17・m20・m24・m29) は、どれかは分からない (一覧を受け取っていない)。代わりに、**ツールの要る試験を期待値の `check` と同じ範囲に広げた** (FM・SSG・リズム・ADPCM-B・PMD の ADPCM・3 者・libopna 側の PCM のハッシュ・キー OFF→ON) ので、それらに相当する変異が単体試験でも落ちるはず。**ツールの無い CI で落ちるのは、`rtrace.py`・`scenes.py`・`chipcompare.py` の純 Python 部分の変異だけ** (15 件が走る)。

## CI に載せない理由

CI (`.github/workflows/ci.yml` の `python3 -m unittest discover -s scripts/tests`) には NumPy も gcc/g++ も、固定した上流の取得も無い。載せるなら NumPy・3 つの上流 (Nuked は GitHub から)・gcc/g++ の段が要り、`check` と `check3` で約 3 分、PCM のハッシュは SSG の経路が `sin`・`sqrt`・`lrint` を使うので CPU・libm で変わりうる。**この道具の目的は核を選ぶ判断の証拠で、日々の回帰の番ではない**。GitHub Actions は課金で動かない。そこで (1) CI では NumPy 抜きでも通る 15 件が走り、skip したぶんは実行の最初の標準エラーに理由つきで出る (2) 手で流す手順を `docs/fm-audio.md` に書いた。

## 検証

- `python3 -I -m unittest discover -s scripts/tests`: 全部 (この段の 40 件を含む)。ツールも NumPy も無い環境 (CI) では、この段の 25 件が skip され、理由が 1 行出る (NumPy を塞いで確かめた: 15 件が通り 25 件が skip)。
- `chipcompare.py selftest`・`check`・`check3`: 0 differences。2 回目の `run` と `cmp` が同じ。
- `fm_audio.py check`・`notices --check`・`scripts/check-doc-links.py`・`scripts/check-code-doc-refs.py`: OK。Node の PMD の試験 (`pmd-engine.test.mjs`・`rhythm-rom.test.mjs`) 90 件が通る。
- 作業の場所 (`~/f2e-work`・docker の使い捨ての出力) は消した。

## 見られなかったこと

調査 §10。聴き取り (F13)・OPNA の実機との差・実曲での LFO 使用率・CSM・ymfm のタイマー・Furnace の文書の原文 (読むだけの役の報告)。

## 次の段へ (直さない。記録だけ)

- **F2e-2**: PMD の欠け (PPS・P86・PPZ8・外部音色)。核に依らない。
- **PMD の `SE` コマンドの対応** (2020 年以降の SSG-EG): 98fmplayer のドライバの側の仕事。
- **実曲での LFO 使用率**: 利用者が手元の S98 を持つ場合に、0x22・0xb4・0x60 系・0x90 系の書き込みを数える道具 (曲はリポジトリに入れない)。無ければ F13 の項目。
- **F13 の聞き比べ**: 遅いアタックのパッドの立ち上がり・SSG のフェードアウトの低音量・ノイズ・LFO の脈動・ADPCM-B。**基準の Nuked を入れた 3 つの聞き比べ** (道具は同じレジスタ列を 3 つの PCM にできる)・利用者が手元で fmgen を使う案 (同梱できない: 調査 §9)。
- **F3 (FMP)**: FMP のドライバも 0x22・0xb4 を書く (ソースで確認済み)。FMP の実曲は取れないので、使用率は S98 の走査に頼る。
- **F5 (libvgm: MAME 系コア)**: この道具に 3 つ目 (4 つ目) の核として足せる。

## 親に聞きたいこと

1. **核の選び (A〜F)**: plan `fm-chip-core-choice-2026-11-15.md` の選択肢と論点を見て決めてほしい。決めるまで libopna。
2. 書き込みの時間 24 µs (ymfm の busy の長さ) をグルーの既定にしてよいか (C〜F を選ぶとき)。
3. Nuked-OPN2 (LGPL-2.1 以降) を、測定の基準としてでなく**エンジンに入れる** (E・F) 場合は、`engines.json`・`notices.json`・`licenses/` の行が要る。そこまで進めるか。
