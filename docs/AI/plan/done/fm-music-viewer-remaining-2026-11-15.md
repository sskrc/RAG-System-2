# FM 音源ビューアの残り (2026-11-15)

> **2026-11-24 に done へ** (`open-docs-cleanup-2026-11-24.md`、利用者の指示「今の状態が正しい・必要なものだけ・利用者の操作が要るものだけ残す」): Release の行は済み (`fm-audio-20261122` は 11-20 に公開・manifest が固定)。仕様の文書の無い形式 (F2e-2 の PPS・P86・`.FF`、F9 の FMP7・MNDRV、M4・M7) と F12(b) は行わない (今の形が正しい・資料が無い)。耳での確認 (F13) と M3・M5・M9 は `user-actions-2026-11-24.md` の U10 へ。


元 (済んだ段): [fm-music-viewer-2026-11-14.md](../done/fm-music-viewer-2026-11-14.md)。2026-11-15 に、済んだ段 (F0・F1・F2a〜F2d・F2e-1・F2e-3・F3・F4・F6・F7・F12 の PMD の分・F14a〜F14c) を元の名前のまま `done/` に残し、残りをここに分けた。設計 (§3 の画面・契約・ビルドの足場、§7 の規約、§8 の未確認) は元の文書にある。
事実 (調査): [fm-music-viewer-2026-11-14.md (research)](../../research/done/fm-music-viewer-2026-11-14.md)。互換プレビューの方針と事実: [fm-compat-preview-2026-11-15.md (plan)](../done/fm-compat-preview-2026-11-15.md)・[同 research](../../research/done/fm-compat-preview-2026-11-15.md)。チップの核の選び: [fm-chip-core-choice-2026-11-15.md](../done/fm-chip-core-choice-2026-11-15.md)。記録: `prs/fm-music-viewer-*.md`。

**✅ は、検証が通ってから付ける (先書き禁止)。** 番号の常設表は置かない。この文書が FM 音源の残りの正本で、行は項目・依存・状態。

## 決め (済んだ判断。蒸し返さない)

- **libvgm は使わない。VGM・VGZ・S98・GYM・DRO のプレイヤーは自前で書く (道 c に決定済み)。** 使うのは**ファイルに許諾の表示があるコアだけ** (Nuked 系・ymfm・libopna・MAME 由来の `fmopn`/`fmopl`・`sn76496` など)。許諾の表示が無いコアに当たるチップは、画面に「未対応」と出す (音を出さない・嘘をつかない)。
- 理由 (子の写し `~/fm-f5` のコミット `a8cf8743` の調査による。**このリポジトリには未取り込み**で、取り込み直す・作り直す予定は無い。必要になったら F5 の最初に原文を取り直して確かめる): libvgm のリポジトリには LICENSE・COPYING・README が無く (GitHub の API も `license: None`)、プレイヤー・ローダー・接着のコード (約 12,350 行・25 ファイル) に許諾の表示が無い。作者は公開の issue (#129 ほか) で「エミュレータ以外に GPL-2 か BSD のようなものを付けるつもり」と述べたが、**付与ではない** (#129 は 2026-11-15 に開いたまま)。コアのうち 15 はファイルに許諾の表示が無く (`emu2149`・`emu2413`・`ym2612`・`sn76489`・`ws_audio` ほか)、`ymf278b` は GPL-2.0 のみ。設計の「コアごとに混ざるので WASM の全体を GPL として表示する」は、接着とプレイヤーに許諾が無いことを見ていなかった。許諾の付いていないコードを自分で「許されている」と決めて組み込めない (設計 §10.2 の 9)。
- 道の選び: (a) そのまま使う × (許諾なし)・(b) 付くのを待つ × (日付不明)・(**c) 自前で書く ○ 採る**・(d) 作者に問う × (連絡しない決め)。(c) は、コアのファイルが libvgm の `EmuStructs.h`・`snddef.h` を include するので、その接着も自前になる。
- **MUCOM88**: `.muc` は F14c で自前の互換 (音は近似)。**原本の実装 (Open MUCOM88・mucomDotNET・MucomWeb.Play) は CC BY-NC-SA で、コードは見ない・写さない・使わない。** `.mub` は資料不足で対象外。
- **FMP7・MNDRV/NRD**: 仕様も配布条件も見つからない。見つかるまで足さない (F9)。
- **KSS のドライバ**: 同梱するのは MGSDRV だけ (F14b)。`.mpk` `.mbm` `.opx` `.bgm` のドライバは条件が見つからず入れない。

## 段

| 番号 | 内容 | 依存 | ★ | 状態 |
| --- | --- | --- | --- | --- |
| F2e-2 | **PMD の欠け**。**「欠けを正しく言う」ところまで取り込み済み (2026-11-20。記録 `prs/fm-music-viewer-f2e2-2026-11-15.md`・事実 `research/open/fm-pmd-pcm-gaps-2026-11-15.md`)**: P86/PVI/PZI の `#PCMFile` を「対応していない種類」と言う・音色表の無い曲で `.FF` に頼ると言う・PPZ8 の鳴らす試験。PPZ8 は欠けていなかった。**残り**: PPS (`.pps`)・P86 (`.p86`)・外部音色 `.FF` を**鳴らす実装は作っていない** (形式と PPSDRV・P86DRV の文書が手元に無く、写せる実装は GPL-3.0/AGPL-3.0/条件不明で、BSD-2 の 98fmplayer に GPL を混ぜる判断になる)。文書か権利の分かる実物が手に入ってから | F2a, F2e-3 | ★ | 言う部分は検証済み (耳は F13)・鳴らす部分は未 |
| F5 | VGM・VGZ・S98・GYM・DRO。上の「決め」のとおり**自前のプレイヤー**+許諾の表示があるコアだけ。コアをチップごとに選ぶ (OPN2→Nuked など)・YM2608 のリズム ROM の表は libopna/ymfm 側の自作イメージ (F4) を使う (MAME の `fmopn` の ROM の表は使わない)・レジスタから音色の再構成・`.vgz` の展開 (信用しない入力: 展開後の大きさの上限)・非対応のチップは「未対応」。最初に、使うコアの各ファイルの先頭の許諾の表示を取り直して `engines.json` の行にする (確かめられないものは行を作らない)。**止まっている理由**: 上の「決め」の許諾。**実装済み (写し `~/fm-f5c` のコミット `c1b1a0d0`。取り込みで ID は変わる。記録 `prs/fm-music-viewer-f5-2026-11-20.md`)**: 自前のパーサとプレイヤー・FM は ymfm・SN76489 と AY は自前。**Nuked は使わなかった。理由**: FM は全部 ymfm にした (BSD-3 でファイルの先頭に表示があり、上流が 1 つで、書き込みの API が全チップで揃う。核の選び F2e の既定も ymfm)。Nuked-OPN2/OPL3 は LGPL-2.1 以降、Nuked-OPLL は GPL-2 以降で、WASM の表示が重くなる。YM2612 の波形は ymfm と Nuked-OPN2 で相関 1.0000 (記録 §4)。DEFLATE は zlib の `contrib/puff` を原文のまま使う (zlib の許諾を表示)。仕様は S98V3・GYM を取り直して突き合わせた (直したもの・実物で流した結果は記録 §7、**実物の GYM は取れなかった**)。**残り**: 耳 (F13)・実物の GYM と S98 v3・音色の再構成・Nuked の核 (選ぶなら)・未対応のチップ (記録 §8) | F0, F1, F4 | ★ | 検証済み (耳は F13) |
| F8 | GME 系 (`.nsf` `.nsfe` `.hes` `.spc` `.gbs` `.ay` `.sap`)。**2026-11-20 に写し `~/fm-f8` の実装を取り込んだ** (記録 `prs/fm-music-viewer-f8-2026-11-15.md`): Game_Music_Emu 0.6.5 (LGPL-2.1+、VRC7 の emu2413 は MIT) を別の WASM `gme.wasm` に・MAME の YM2612 は入れない (GPL になるため。`GME_TYPE_LIST` で VGM・GYM・KSS も外す)・音色の表は出さない・曲番号の送り・ネイティブとの PCM の照合。取り込みで見つけて直したもの: 写しの試験 3 件が一度も走っていなかった (`gme-engine.test.mjs` のマスクの期待は「読み込み前に渡すと無音・読み込み後は先に作られたバッファの分が残る」が正しい・`gmeEngine.test.ts` は skipIf で飛んでいた期待が 2 つ違った・`FmMusicViewer.test.tsx` は GME の状態レイアウトを渡していなかった)。**`.gbs` と `.gb` は別の拡張子** (`.gb` は ROM)。**残り**: 耳の確認は F13 | F2 | | 検証済み (耳は F13) |
| F9 | FMP7・MNDRV/NRD。**仕様も配布条件も見つからない** (MUCOM88 は F14c で `.muc` を自前の互換として入れた。`.mub` は資料不足で対象外)。見つかったら、F14 と同じ流れ (互換の再生か同梱か) で調べ直す。見つからない間は何もしない | F2 | ★ | |
| F10 | Furnace `.fur`・DefleMask `.dmf`。**まず実現性を測る** (`furnace` のエンジンを GUI 抜きでビルドできるか。公開された Web 版・ライブラリは見つからない)。測って無理なら「行わない」と理由を書いて閉じる。`.dmf` は両方の行に `sniff` を持たせる (拡張子の表に `.dmf` を足すときは、F12 の `bgm`/`mdx` と同じく server 側の行も) | F2 | ★ | **検証済み (耳は F13)。2026-11-20 に写し `8175e9c0` を `4c6c09e3` として取り込んだ。エンジン `furnace` (pthread 無し・パッチ 3 か所・ネイティブの CLI の WAV と 1 以内で一致・Genesis の曲は 1 サンプルも違わない・公開の `.dmf` を 1 つ確認)。耳の確認は F13、ブラウザでの動作は未確認。✅ は親が付ける** ([fm-music-viewer-f10-2026-11-20.md](../../prs/fm-music-viewer-f10-2026-11-20.md)。測定は [fm-furnace-feasibility-2026-11-20.md](../../research/done/fm-furnace-feasibility-2026-11-20.md)) |
| F11 | 音色ファイルのビューア (`.opm` `.tfi` `.dmp` `.y12`)。表示だけ (試聴は任意)。`ym-voice` の考え方 (ISC) と vgm2x の表。**`.syx` は F14a で済み** (`ad6c626f`) | F2c |  | ✅ 2026-11-20 (写し `bb609e64` を取り込み) **実装済み・表示のみ (試聴は載せない: 理由は記録)・4 つとも共有の拡張子にして長さ+全欄の範囲で見分ける (ページと server)・鳴らさないので耳の確認は無い** ([fm-music-viewer-f11-2026-11-20.md](../../prs/fm-music-viewer-f11-2026-11-20.md)) |
| F12 | バックエンドの続き。(a) ✅ 2026-11-20 `.mdx` を SHARED の行 (`looks_like_mdx`) にして曲名 (`mdx_lines`、Shift_JIS) を足した。(b) `.kss` は行があるが、`.mgs` 以外 (`.mpk` `.mbm` `.opx`) はビューアが取らない (ドライバを同梱しないため。サーバー側の行の扱いを決める)。(c) ✅ 2026-11-20 `.bgm` の SHARED の行 (`looks_like_musica`。言葉は無いので `reads_text` に入れない)。(d) ✅ `NOT_YET_SNIFFED` は消した。サイドバーに曲名を出すのは F13 | F1 | ★ | |
| F13 | 全体の検証 (下の「F13 の中身」)。**耳での聴き取りは利用者の仕事** | F2〜(実装した最後の段) | ★ | |

### F13 の中身

| 項目 | 内容 | 状態 |
| --- | --- | --- |
| 本番ビルドの CSP の下で開く | `script-src 'self' 'wasm-unsafe-eval'` の本番の Caddy の CSP で、全エンジン (pmd・fmp・mdx・kss・msfa 系ほか) の Worker と Worklet が動く (F0 の実測は試験用の WASM だけ) |  ✅ 2026-11-20 全エンジン (pmd・fmp・kss・kss-mbm・mdx・syx・muc・furnace・gme・vgm) の Worker が WASM を読み、曲を読む 7 つは AudioWorklet で鳴らして時計が進む。`csp-engines-probe.mjs` 27 項目 + `csp-probe.mjs` 13 項目 (ymfm-probe)。アプリ全体の本番ビルドでは未 (この機械で `vite build` が 6GB に収まらない) ([fm-music-viewer-f13-2026-11-20.md](../../prs/fm-music-viewer-f13-2026-11-20.md)) |
| ゴールデン・壊したファイル | 全エンジンのゴールデンの PCM が再現する・壊したファイルが落ちずに「開けません」で止まる (エンジンごとの fuzz は各段で済み。全体を 1 回流す) |  ✅ 2026-11-20 `test_fm_audio*.py` 400 件 (各エンジンの Node のゴールデン・fuzz を含む) 通る。飛ばされた 10 件は `chip-compare` の道具が無い分 ([fm-music-viewer-f13-2026-11-20.md](../../prs/fm-music-viewer-f13-2026-11-20.md)) |
| CDP の画面検証 | 実ブラウザで曲を開く道 (`source-probe`・`viewer-probe`・`player-probe`)。サイドバーの曲名 (F12 のタグ) |  ✅ 2026-11-20 `source-probe` (secure 149・plain 全節)・`viewer-probe` 160/160・`player-probe` 76/76。サイドバーの曲名はサーバー側 (`song_text` 27 件) まで。実ブラウザのサイドバーでの表示は dev で未確認 ([fm-music-viewer-f13-2026-11-20.md](../../prs/fm-music-viewer-f13-2026-11-20.md)) |
| 番人 | 設計 §3.4 の①〜⑤ (束・通知・ライセンス・ソースの束・CSP) の検査が全エンジンで通る |  ✅ 2026-11-20 `fm_audio.py check` (①〜⑤・束・ソースの束) と `test_fm_audio*.py` が全エンジンで通る。部分ビルド用の `check muc` が全エンジンの束の通知を差と見る試験の欠陥を直した ([fm-music-viewer-f13-2026-11-20.md](../../prs/fm-music-viewer-f13-2026-11-20.md)) |
| 文書 | `docs/frontend-preview.md` の表と説明を、入れた形式に合わせる | ✅ 2026-11-20 (「音楽制作系」の表に 1 行。MDX・GME まで含む) |
| 束 | `scripts/fm-audio/fm_audio.py` で全体の束を作り、`test_fm_audio` の束の検めを通す (`fm-audio.tar.gz` と `fm-audio-sources.tar.gz`) |  ✅ 2026-11-20 `assets-dist.py pack` で `fm-audio.tar.gz` (1.7 MB) と `fm-audio-sources.tar.gz` (95 MB) を作り、展開して `fm_audio.py check --bundle --sources` が通る。Release は上げていない ([fm-music-viewer-f13-2026-11-20.md](../../prs/fm-music-viewer-f13-2026-11-20.md)) |
| Release | 束とソースの束を GitHub Release に上げる (`scripts/assets-dist.py`)。**利用者の許可が要る** (下) | ✅ 2026-11-21 利用者の許可で `fm-audio-20261121` を上げた。取り直した束が写しの束と同じ・manifest を直下へ・`test_fm_audio` と `test_assets_dist` が通る ([fm-audio-release-2026-11-21.md](../../prs/fm-audio-release-2026-11-21.md))。M6・M8 とソースの提供の道は [fm-audio-source-offer-2026-11-21.md](../../prs/fm-audio-source-offer-2026-11-21.md) で済ませた (サーバー自身が `/libs/fm-audio-sources.tar.gz` で配る)。**作り直した束の Release (`fm-audio-20261122`) は親が上げる**。上げるまでは demo にこの束を出さない |
| **耳での聴き取り** | **利用者の仕事** (下)。PMD・FMP・MDX・KSS・MGS・DX7/TX81Z・MUCOM88 (近似)・リズムの 6 音 (F4)。チップの核の聞き比べ (遅いアタックのパッドの立ち上がり・SSG のフェードアウトの低音量・ノイズ・LFO の脈動・ADPCM-B。[核の選び](../done/fm-chip-core-choice-2026-11-15.md) の「聴き取りによる確認」) | |
| 実曲の LFO の使用率 | 手元の S98 (PMD・FMP の曲を S98 にしたもの) があれば、レジスタ 0x22・0xb4・0x60 系・0x90 系の書き込みを数える道具で走査する (曲はリポジトリに入れない)。無ければ聴き取りの項目 | |
| 速い機械以外での MDX の実時間 | 速い機械の実ブラウザで実時間の約 5 倍 (F6)。遅い機械・携帯は未測定 | |

## FM 音源の細かい残り

| 番号 | 内容 | 依存 | 状態 |
| --- | --- | --- | --- |
| M1 | 画面の「このプレーヤーについて」と `failed` の画面 (`preview.fmMusic` の `failed` の文) の「55467 Hz」固定の文言を、エンジンごとの周波数にする (KSS は 48000 Hz・DX7 は 44100 Hz など。`engines.json` かエンジンの答えから取る) | ✅ 2026-11-20 (`failed` の文の周波数は `snapshot.engine.sampleRate`。「このプレーヤーについて」に固定の周波数は無かった。vitest 通る) |
| M2 | `source-probe` で、同じページで 1 つ目の `.mdx` を閉じてから 2 つ目を二重クリックしても開かなかった。**原因は調べていない** (今は曲ごとに別のページにして避けている)。まず再現を取る | |  ✅ 2026-11-20 原因はアプリでなくプローブの二重クリック: アプリは同じ行への 2 回のクリックを 300 ms 以内のブラウザの時刻で二重と見て、`dblclick` が 6 回の CDP の往復を 1 つずつ待ち、プレビューを閉じた直後に描画が詰まると間が 300 ms を超えた。6 つを待たずに送るよう直し、同じページでの連続 (24 回・secure と plain) が通る ([fm-music-viewer-f13-2026-11-20.md](../../prs/fm-music-viewer-f13-2026-11-20.md)) |
| M3 | `.syx` を PC のキーボードで弾く機能 (ショートカットの表に keyup が無い: 足すか決める)。**細かい UI は利用者が後で指示する** | 利用者の指示 | |
| M4 | `.muc` の未対応のコマンド: `J` `s` `S` `m` `y` のスロット形・`MT`・`@"名前"`・`@n=`・K パート (ADPCM)・`#voice` `#pcm`。実際の曲で必要になった順に足す。`.muc` の原本のリファレンス自体の権利は未確認 (通知には事実だけ書いてあり、許諾は主張していない) | F14c | |
| M5 | MGSDRV は kss-drivers の v3.18 で、公式の現行 3.20 ではない。3.20 に替えるか決める (配布条件の原文を取り直す) | F14b | |
| M6 | 固定した mdxmini の tarball に `ym2151.c` (MAME 2002 年の版・ライセンス不明) が入ったまま。使わず WASM にも入らないが、**配る前に削った写しに替えるか決める** | F6, Release | ✅ 2026-11-21 `engines.json` の `mdxmini` に `trimmed` (元の tarball の sha256 `22116edb…`・除いた `src/ym2151.c`・理由) を足し、ソースの束の tarball を `ym2151.c` を除いたもの (sha256 `f9a04e17…`) に替えた。docker の emsdk で除いた tarball から `mdx` を作り直し、`mdx.wasm`・`mdx.mjs` が前の束と 1 バイトも同じ ([fm-audio-source-offer-2026-11-21.md](../../prs/fm-audio-source-offer-2026-11-21.md)) |
| M7 | `kss-drivers` の他の 4 ドライバ (`.mpk` `.mbm` `.opx` `.bgm`) は条件が見つからず同梱しない。条件が見つかったら F14b と同じ形で足す | F14b | |
| M8 | `kmz80` の「License: PDS」は事実だけを `THIRD_PARTY_NOTICES` に書いた。許諾の主張はしていない。配る前に表示の文言を見直す | Release | ✅ 2026-11-21 表示を「`License: PDS` の 1 行を引用し、PDS の意味も条件の有無も言わない・`LicenseRef-PDS` は語をそのまま識別子にしただけ」に直した (許諾の主張なし。作者に連絡したとは書かない)。`TrimmedUpstream` の試験が見張る ([fm-audio-source-offer-2026-11-21.md](../../prs/fm-audio-source-offer-2026-11-21.md)) |
| M9 | DX7 の `.syx` の ACED の 2 バイト (EG シフトと波形のどちらが上位ビットか) と DX21/DX100 の VMEM の配置は推定が入っている。**利用者の実物の `.syx` で確かめる** (下) | 利用者の実物 | |

## 利用者にしかできないこと

- **耳での聴き取り (F13)**: PMD・FMP・MDX・KSS・MGS・DX7/TX81Z・MUCOM88 (近似)・リズム 6 音・チップの核の聞き比べ。HTTPS の局所のサーバーで鳴らす手順は `docs/fm-audio.md`。
- **実物の `.syx` での確認 (M9)**: ACED の 2 バイトと DX21/DX100 の VMEM の配置。
- ~~**FM 音源の束の Release の許可**~~ → **許可 (2026-11-21)**: `fm-audio.tar.gz` とソースの束 `fm-audio-sources.tar.gz` を GitHub Release に上げてよいか (設計 §10.1 の 2 は「上げてよい」だが、上げる操作は F13 の後に親が利用者の許可を取って行う)。
- ~~`.sys` が何を指すか~~ → **解決 (2026-11-15)**: 利用者が「`.sys` ではなく `.syx` だった」と答えた。`.syx` は DX7/DX21/TX81Z の音色で、F14a で済んでいる (表示と試聴)。
- 細かい UI の指示 (M3)。
