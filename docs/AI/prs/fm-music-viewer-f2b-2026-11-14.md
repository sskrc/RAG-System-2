# FM 音源ビューア F2b: 再生の骨組み (2026-11-14)

方針: [fm-music-viewer-2026-11-14.md](../plan/done/fm-music-viewer-2026-11-14.md) の F2b (★)。前の段: [fm-music-viewer-f2a-2026-11-14.md](fm-music-viewer-f2a-2026-11-14.md) (エンジンの C API)・[fm-music-viewer-f0-2026-11-14.md](fm-music-viewer-f0-2026-11-14.md) (束と CSP の実測)。
手順と値の表は利用者向けの `docs/fm-audio.md` の「FM プレイヤー (ページの側。F2b)」。この文書は「何をしたか・何が決まったか・何が残ったか」の記録です。
**コミットしていません** (★の段なので、読むだけのレビュー役が見てから)。方針の進捗表の F2b の ✅ は付けていません (親が付ける)。Release・タグは作っていません。ライセンスの表示 (`engines.json`・`THIRD_PARTY_NOTICES.txt`) と `pmd_ssgeff.h` の扱いには触れていません。外のコードは足していません (npm の依存もありません)。

この段は「画面なしで、ブラウザで鳴り・止まり・シークでき・敵対的な曲で固まらない」骨組みです。画面 (F2c)・付属ファイルとレジストリ (F2d)・チップの選び (F2e) は作っていません。

## 作ったもの

場所は `apps/frontend-web/src/components/FileExplorer/Viewers/Audio/FmMusic/` (方針 §3.1 の置き場)。

| ファイル | 役目 |
| --- | --- |
| `Viewers/Common/playbackClock.ts` | **`PlaybackAnchor`・`songSecondsAt`・`retimeAnchor`・`START_LATENCY_SEC` を `midiTiming.ts` から出した共有の場所**。MIDI と FM が同じものを読む |
| `engine-protocol.ts` | ページ・Worker・Worklet の取り決め (型 1 つ)。ブロックの大きさ・先読み・監視の時計の値もここ |
| `engineCore.ts` `pmdCore.ts` | エンジンの契約 (`FmEngineCore`、方針 §3.2) と、PMD の WASM (`fm98_*` の 24 関数のうち使う分) をその形にするもの |
| `engineSession.ts` | **Worker の中身 (Worker から切り離してある)**。ロード・先読みの描画・シーク・長さの測り・終わり・失敗の扱い |
| `workerShell.ts` `engines/pmd.worker.ts` | Worker の殻のロジック (モジュールを読む・`EngineSession` につなぐ・PCM のチャンネルを `attach` で受ける・仕事の単位の間にメッセージを受ける) と、それを呼ぶ数行の Worker (Vite の `?worker`)。殻を切り離したのは vitest で動かすため (レビューで、`attach` が `setPcm` につながらない変異が落ちなかった) |
| `pcmQueue.ts` `fm.worklet.ts` | Worklet が鳴らす列 (時計の結びが全部ここ) と、その殻 (Vite の `?worker&url`) |
| `fmPlayer.ts` | **画面が使う 1 つのオブジェクト**。`load`・`play`・`pause`・`seek`・`setLoops`・`setMask`・`positionSec`・`frameState`・`subscribe`/`getSnapshot`・`diagnostics`・`dispose` |
| `audioOutput.ts` `clock.ts` `fmRuntime.ts` | `AudioContext` と Worklet・音が出せるかの判定 (`isSecureContext`)・本物の環境 |
| `pmdState.ts` | 状態の語を `PmdState` にする (画面の側。`decodePmdState`・`decodePmdTone`) |
| `__tests__/` | 6 ファイル 120 件 + `fakeCore.ts` (下) |
| `scripts/fm-audio/player-probe.mjs` + `player-probe/` | ブラウザでの実測 (下)。コミットに含める |

`midiTiming.ts` の変更は**移動だけ**: 時計の部分 (アンカーの型・`songSecondsAt`・`retimeAnchor`・`START_LATENCY_SEC`) を `Common/playbackClock.ts` に出し、`midiTiming.ts` は import する。音符の予約 (`noteScheduleTime`・`contextSeconds`・`catchUpAnchor`・`LATE_TOLERANCE_SEC`)・Set Tempo の部分は MIDI のものなので残した。`MidiDAWPlayer.tsx` と `midiTiming.test.ts` は import だけ変えた。`midiTiming.test.ts` の 32 件は 1 件も変えず通る (テストの `expect` は無変更)。

## 設計の決め

**1. 時計は `PlaybackAnchor` 1 本。結びは Worklet。** 音の出る実行では、Worklet が「このフレームをこの時刻に鳴らし始めた」(`anchor`: 曲のフレーム番号と `currentFrame/sampleRate`)・「列が尽きた」(`starved`)・「一時停止した」(`paused`)・「最後のフレームを鳴らした」(`ended`) をページに返し、ページはそこにアンカーを置く。尽きたとき・止めたときは **`rate: 0` のアンカー**で曲を止める (`songSecondsAt` は `rate` を掛けるだけなので共有の式のまま)。出力レイテンシの補正はしない (MIDI と同じ決め: `midi-player-timing-remaining-2026-09-29.md`)。音の出ない実行は `performance.now()` で同じアンカーを置く (下の 6)。画面は `positionSec()` を読むだけで、どちらの時計かを知らない。

**2. PCM の経路と先読み。** Worker が PCM を作り、**MessageChannel の片方を Worklet に渡して直接送る** (ページは音の道に入らない)。同じブロックの**状態は別にページへ**送る (`block`: `epoch`・`startFrame`・`frames`・状態の語)。画面は `positionSec()` の時刻を含むブロックの状態を引く (`frameState()`)。流れ止め (flow control) は、Worklet が 1 ブロック鳴らし終えるたびに Worker へ `consumed` を返し、**作った分 − 鳴らした分 < 0.5 秒**の間だけ Worker が次を作る。音の無い実行では、ページが `credit` を同じ形で送る (Worker は音の有る無しを知らない)。ブロックは 4096 フレーム (`render` の呼び出しの 4096〜8192 の内)、毎ブロック状態を 1 回読む (`level` は「前に読んでから」の最大: F2a の注意)。

**3. `epoch`。** `load` と `seek` ごとに上がる (単調)。古い `epoch` のブロック・アンカー・クレジット・進みは、ページ・Worker・Worklet のどこでも捨てる。**Worklet は、新しい `epoch` のブロックが先に着いても、ページの `flush(epoch)` が先に着いても、同じ結果になる** (ブロックが `flush` を含意する。同じ `epoch` への `flush` は何もしない)。ページの `flush` は、シークの直後に音をすぐ止めるためにある。`setLoops` は `epoch` を上げない (下の「設計との食い違い」)。

**4. AudioContext をエンジンの周波数で作る。** `new AudioContext({ sampleRate: 55467 })`。ページも Worker も再サンプルしない。ブラウザが出力の周波数への変換を 1 回行う。`ctx.sampleRate` が違えば (ブラウザがその周波数で作らなかった) 音程が狂うので鳴らさず、音の無い実行に落ちる (`silentReason: 'failed'`)。headless Chrome 139 は 55467 Hz のまま作った (実測)。

**5. 監視の時計。** Worker は仕事の単位 (ブロック 1 つ・スキップ 2 秒・測り・ロード) ごとにエンジンを 1 回呼んで戻り、間にメッセージを受ける (MessageChannel で譲る。`setTimeout(0)` は入れ子が深いと 4 ms に伸ばされる)。仕事を始めるとき `busy`、何も無くなったとき `idle` を言う。**ページは `busy` のまま何も言わない Worker が `WATCHDOG_MS` = 4000 ms を過ぎたら `terminate` し、`stalled` で `load` を拒む**。モジュールの起動 (WASM の取得とコンパイル) は `INIT_WATCHDOG_MS` = 20 秒。エンジンが `stalled` (FM98_ERR_STALLED) を返したときは**待たずに** `terminate`。
- 値の理由: 1 単位は普通 1〜70 ms (2 秒のスキップが 70 ms 前後。実測 33 倍)。遅い端末 (10 倍遅い) でも 0.7 秒。4 秒は、それに 50 倍の余裕で、本物のエンジンの内側の 3 段の上限 (F2a) の後ろの**最後の網**。短くすると遅い端末で良い Worker を殺す。長いと止まった曲で画面の再生が長く止まる (ただし固まるのは Worker で、ページではない: 実測 `maxFrameGapMs` 17〜21 ms)。
- **ページ自身が走らなかった間の沈黙は Worker のせいにしない** (30 秒眠ったノート PC・長いタスク): タイマーの間隔が `tickMs × 5 + 監視/2` を超えたら、その回は見ない。
- **新しい Worker は次の `load` が作る** (その場では作らない)。起動に失敗する Worker (モジュールが読めない) を作り続ける輪にしないため。復帰の実測は下の表。
- `idle` の Worker (クレジット待ち) は何時間でも殺さない。

**6. dev (音の出ない実行)。** `window.isSecureContext` が偽、`AudioWorkletNode`/`AudioContext.audioWorklet` が無い、`AudioContext` が作れない、のとき `mode: 'silent'` (`silentReason` が `'insecure'`/`'unsupported'`/`'failed'`)。`AudioContext` を作らず、Worker は `attach` に `pcmPort: null` を受けて PCM を送らない (状態は作る)。ページが `performance.now()` でアンカーを置く: **最初のブロックが着いてから START_LATENCY_SEC (0.05 秒) 後に走り出し、作った分より先へは進まない** (Worker が遅れたらクロックが待つ。Worklet の `starved` と同じ)。100 ms ごとに今の位置を `credit` で Worker へ返す。画面は**無音であること**を `snapshot.mode`/`silentReason` から出せる (文言は F2c)。

**7. シーク。** ドライバにシークは無いので、**戻る = 曲を読み直して `skip`、進む = `skip`**、2 秒ずつ (エンジンの上限は 5 秒。仕事の単位を小さくして、途中の別のシークが次の単位で見えるようにした)。**曲の長さ (`measure`) が分かっていれば、その手前 (最終ブロックの分) までに切る**。画面は `seek(sec)` の瞬間に目標の位置を出す (`positionSec()` は目標、`snapshot.seeking` が真)。`seeked` で偽になり、そのあとブロックが続く。回す速さは下の表。

**8. ループ回数・終わり。** `loops` (既定 2) に `loop_cnt` が達したブロックで Worker は止まり、`end` をページと Worklet に送る。Worklet は最後のフレームを鳴らした時刻に `ended` を返す (終わった後の無音を underrun と数えない)。ループの無い曲は `loop_cnt` が毎 tick 増えるので曲の終わりで止まる (実測: 1.79 秒の曲が 1.86 秒後に `ended`、位置 1.846 s)。`play()` は `ended` のとき先頭から (`seek(0)`)。

**9. 長さの測り。** `measure(loops, 50000)`: 普通の曲は数千 tick (LOFI3 3265)。50000 tick を超えたら「長さ不明 (`'budget'`)」で、シークの切りと `durationSec` を出さない。

## 測った数値 (headless Chrome 139・負荷のあるホスト・2026-11-14)

| 項目 | 値 |
| --- | --- |
| 位置が時計の速さで進む (6 秒再生、40 ms ごとに標本) | 最大ずれ 16〜20 ms・速さ 1.0002 (dev)・1.0020 (本番)。音が鳴り始めるまで 40 ms (先読み済みのとき) |
| 31 秒の再生 | underrun 0・gap 0・Worker が送った 426 ブロックのうち 30 秒分 406 ブロックが参照の PCM と **1 サンプルも違わない** |
| **render の速さ** (Worker でクレジット無制限・3 秒) | **実時間の 20.8〜31.9 倍** (他のセッションの負荷で揺れる。1 回目 31.9 倍・レビュー後の回 20.8 倍)。F2a は負荷 12 のホストで 17〜19 倍 |
| **シーク (進む)** 100 秒 | 3002 ms (33.3 倍)。負荷の重い回は 4673 ms (21.4 倍)。再生中の 2 秒→20 秒は 555 ms |
| **シーク (戻る)** 100 秒→90 秒 (読み直し + 90 秒のスキップ) | 2750 ms (32.7 倍)。負荷の重い回は 3859 ms (23.3 倍)。20 秒→3 秒は 91 ms。2 秒への近いシークは 71 ms |
| 見積もり: 3 分の曲の終わりへ | 約 5.5 秒 (負荷の重い回で約 8 秒。F2a は 6〜10 秒と見積もった)。**チェックポイントは足していない** (方針 §8 の「遅ければ節目ごとに保存」を、まだ要らないと判断。F2c が実際の使い心地を見て決める。曲の先頭近くの目標は 0.1〜0.7 秒) |
| シークの後に音が出るまで | 目標へのスキップが終わってから 50 ms 前後 (`seeked` の後に位置が +0.3 秒進むのに 302〜313 ms) |
| 止まる曲 (エンジンが `stalled`: toneFlood) | 読み込みから 20 ms でページが Worker を捨て、**次の曲が 17〜37 ms** で読めて、1.5 秒鳴る |
| 止まる Worker (監視の時計 1.5 秒に絞った。`for(;;);` で固まる Worker) | 1603 ms (限り + 100 ms の間隔) で `terminate`・`stalled`。**その間のページの最大フレーム間隔 17〜21 ms** (固まるのは Worker で、ページではない)。次の曲が 19〜47 ms |
| 作業ツリー外の確かめ | 本番ビルドをアプリの CSP (`script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:`) の下で開き、Worker・WASM・Worklet が全部通る。ビルドした Worker と Worklet に `eval(`・`new Function(` が無い |

## 試験と変異

**vitest**: 新規 126 件 (`pcmQueue` 14・`engineSession` 29・`fmPlayer` 49・`fmRuntime` 8・`pmdEngine` 14・`workerShell` 6・`playbackClock` 6)。全体は 238 ファイル・2,001 件 (2,000 件が通り、1 件は元からの skip) (F1 のとき 1,874 件。減っていない)。
- `fakeCore.ts`: 曲のどのサンプルも自分のフレーム番号を持つ偽のエンジン。呼び出しの大きさ (render ≤ 16384・skip ≤ 5 秒) を越えると投げる。
- **メッセージの受け渡しの再現**: テストの `post` は、転送リスト (`transfer`) つきのメッセージを `structuredClone(…, { transfer })` で受け取り、送った側のバッファを**空にする** (`postMessage` と同じ)。最初はこれが無く、**ブラウザの実測が見つけた誤り**が単体の試験をすり抜けた (下)。
- `pmdEngine.test.ts` は**本物の WASM** (束) を Node で動かす。束が無い (`public/libs/fm-audio/` は git 管理外) と skip。LOFI3 を Worker の流れで 30 秒作った PCM の sha256 が**エンジンのゴールデン (`golden.json` の `lofi3-30s`) と一致**・シークの後 (進む・戻る) の最初のブロックが連続して作った PCM のそのフレームと**サンプルごとに一致**・状態の読み・曲名・音色・止まる曲・予算で切られる曲・損傷した曲 40 件が固まらない、を確かめる。**1 つのモジュールは `PmdCore` 1 つ分の領域しか持たない** (5 つの確保で 8 つの口のうち 5 つ) ので、試験ごとに新しいモジュールを作る。
- 名前に出る確かめ: Worker のプロトコル (`epoch`・`busy`/`idle`・流れ止め・`end`)・時計 (共有化で MIDI が変わらない・`rate: 0` で止まる・音の出ない実行のクロックが別のクロックでない)・secure context が偽のとき音を出さず無音の時計で進む・ブロックの隙間の無さ (`gaps`・連続する `startFrame`)・監視の時計 (止まれば殺す・`idle` は殺さない・応答があれば殺さない・自分の沈黙は数えない・起動は長く待つ・停止の報告で直ちに殺す・殺した Worker の声は聞かない)。

**変異** (検証用のコピーでだけ変えて試験を流し、戻して `touch` した): **66 件 (最初の 42 件 + レビュー後の 24 件)、64 件が落ちた**。落ちなかったのは 2 件で、1 つは等価、もう 1 つは**要らない行**だった (下)。
| 直した所 | 変異 (落ちた試験) |
| --- | --- |
| `PlaybackAnchor` の共有化 | `rate` を掛けない・アンカーの前で止めない・切り直しで位置を飛ばす (`playbackClock` の 3 件)・MIDI の `catchUpAnchor` が古い位置を持つ (`midiTiming` の既存 1 件) |
| `epoch` | ブロックの検めを外す・新しい `epoch` で `flush` しない・同じ `epoch` の `flush` で消す (**列を作ってから見つけた本物の誤り**)・Worker が別の `epoch` のクレジットを取る・ページが別の `epoch` のアンカーを取る・ページが古いブロックを残す・シークで `epoch` を上げない |
| 監視の時計 | 監視を外す・`idle` の Worker も殺す・ページ自身の沈黙で殺す・停止の報告で殺さない・`terminate` を呼ばない |
| secure context | 検めを外す (`audioCapability`)・常に音ありにする・音の無い実行の時計を音の時計にする・音の無い位置が作った分より先へ行く |
| 時計の結び | 尽きたとき止めない・一時停止で Worklet を止めない・アンカーの時計が違う・Worklet が一時停止からの再開でアンカーを置かない・尽きたあとアンカーを置き直さない・終わりを報告しない・ギャップを数えない |
| 呼び出しの上限 | スキップを 1 回で行う・ブロックを上限より大きく・測りの tick の上限を外す・レンダーの返りの長さを間違える |
| 流れ・終わり・失敗 | 流れ止めを外す・失敗しても止めない・`end` を Worklet に送らない・`idle` を言わない・長さへのシークの切りを外す・**ループ回数を状態を送ったあとで読む (ブラウザで見つけた誤り)** |
| コア | ループ回数を読む語が違う・測りの結果の符号が逆・付属ファイルを渡さない・曲の状態の読みが違う |

落ちなかった変異 (2 件): **「dispose が `#onReady` を拒まない」**: `#disposal` との競走が先に `load` を決着させるので、その行は要らなかった。**コードから消した**。もう 1 つ: **「`pcmQueue.pull` のアンカーの時刻が、量子の中のオフセット (`+ i`) を無視する」**。等価: アンカーが要るのは、列に先頭のブロックがある状態で量子が始まるとき (`i = 0`) だけで、尽きたあとのデータは量子と量子の間に着くので、量子の途中でアンカーを置く場面が無い。式は一般の形のまま残した。

## ブラウザの実測 (`scripts/fm-audio/player-probe.mjs`)

headless Chrome (CDP) で、**dev サーバー (Vite)** と**本番ビルド (アプリの CSP を付けた静的サーバー)** を、**`localhost` (secure context: 音あり)** と **`fm.test` (127.0.0.1 に割り当てた平文 HTTP: dev と同じ)** の 4 通りで開き、`FmPlayer` を画面と同じ使い方で動かす。作業ツリーに何も書かない (Vite は一時ディレクトリ、アプリのソースを `@fm` で読み、束のコピーを public にする)。**Worker が Worklet へ送った PCM を (ページの側で) 写し取り、その全ブロックが Node で作った参照の PCM (30 秒分。ゴールデンのハッシュとの一致を確かめる) の、ブロックの言う `startFrame` のものと 1 サンプルも違わないこと、連続していること**を確かめる。

結果 (レビュー後の最後の実行): **76/76** (最初は 58/58)。
- 音あり (localhost。dev・本番): `isSecureContext` 真・AudioContext 1 つが 55467 Hz・曲名と音色の受け取り・位置が時計の速さ・全ブロックが参照どおり・Worklet の underrun 0・gap 0・**Worklet が鳴らしたピークが、Worker が作った PCM のうち鳴らした分のピークと一致**・鳴らした量が位置と一致・状態 (7 トラック・テンポ 40・レベル) が曲どおり・一時停止で位置が動かない・シーク (再生中の前・後・前、一時停止中) の後も全ブロックが参照どおりで gap 無し・ループの無い曲が終わり、`play` で先頭から再び終わる。
- 音なし (fm.test。dev・本番): `isSecureContext` 偽・`AudioWorkletNode` は定義され `AudioContext.audioWorklet` は無い (F0 の実測と同じ)・AudioContext を 1 つも作らない・状態が無音の時計で進む (ずれ 0.1 ms・速さ 1.0000)・レベルが出る。
- どちらでも: 止まる曲 (エンジンの `stalled`) と止まる Worker からの復帰 (上の表)・ページにエラーも CSP 違反も無い。

**ブラウザの実測が見つけた誤り (1 つ)**: `EngineSession` が状態の語を `postMessage` で**転送した後に** `loopCount(state)` を読んでいた。転送された `ArrayBuffer` は送った側で空になるので、`loop_cnt >= loops` が常に偽になり、**ループの無い曲が終わらなかった** (ブラウザの実測の「曲の終わり」が 20 秒で時間切れ)。単体の試験の `post` が転送を再現していなかったので通っていた。読みを転送の前に移し、試験の `post` を `structuredClone(…, { transfer })` に直して、直す前に落ちること (2 件) を確かめた。**変異「読みを転送の後にする」も落ちる。**

## レビュー後の直し (2026-11-14)

読むだけのレビュー役の指摘 (コミットを止める欠陥は無し。MIDI の挙動は変わらず、`transfer` の読み取り後の使用も他に無い) を直した。**試験を先に書いて (`pcmQueue`・`engineSession` の新しい試験は直す前に落ちた)、直した所ごとに変異を 3 つ以上入れて落ちることを確かめた。**

| 指摘 | 直したこと | 変異 (落ちた) |
| --- | --- | --- |
| **A1** シークの直後 (Worker がまだ新しいブロックを作らないうち) の `pause()` で、位置が 0 に戻る (`songFrame()` が不明のとき 0 を返した) | `PcmQueue.songFrame()` は不明なら **null**。Worklet の `paused` は `songFrame: null` を送れ、ページは null を受けたら**自分のアンカーを保つ** (シークの目標)。ブラウザの検査「シーク → すぐ一時停止」を足した (dev・本番・音あり・音なし: 位置は 15 のまま、状態は 15 秒のブロック) | 不明のとき 0 を返す・`flush` で前の epoch の場所を残す・null の `paused` でも位置を置く |
| **A2** 引数の検めが無い (`seek(NaN)`・長さ不明の `seek(Infinity)` が Worker を止まらなくし、`progress` が流れ続けるので監視も効かない。`setLoops(256 以上)` はエンジンが ERR_ARG でセッション全体が failed。`setLoops(NaN)` は終わらない曲) | `engine-protocol.ts` の `clampLoops` (1〜255、数でなければ既定の 2) と `clampSeekSec` (有限・0 以上・`MAX_SEEK_SEC` = 3600 以下。曲の長さが分かっていればその手前。NaN は「行き先なし」で何もしない)。**ページ (`FmPlayer.seek`・`setLoops`・`load` の `loops`・コンストラクタの `loops`) と Worker 側 (`EngineSession` の `seek`・`load`・`loops`) の両方**に置いた | NaN を通す・上限を外す・セッションの seek を絞らない・セッションの load の loops を絞らない・ページの seek を絞らない・ページの `setLoops` を絞らない |
| **A3** `dispose()` が `createAudioOutput` の途中だと、dispose 後に `#output` に入って AudioContext が閉じられない。`#ensureEngine` の途中の dispose で `load()` が決着しない | 作った output が dispose 後なら**その場で `close()`**。dispose は「破棄で拒む Promise」(`#disposal`) を拒み、`load()` はそれと `#ensureEngine()` を競わせて **`FmSupersededError`** で決着する (Worker の起動待ちでも、コンテキスト作りの途中でも、曲の読み込み待ちでも)。ブラウザの検査「context の途中の dispose」(context が `closed` になる) を足した | dispose 後の output を閉じない・dispose が待っている `load` を止めない |
| **A4** dispose 後の `play()` が `setInterval` を残す | `play()` の冒頭で `if (this.#disposed) return` | ガードを外す |
| **A6** `new AudioWorkletNode(...)` が try の外 | `addModule` の後の `AudioWorkletNode`・`AnalyserNode` の作りと接続まで try に入れ、どれが失敗しても context を `close` | 失敗で context を閉じない・レートの検めを外す (+ 既存の `addModule` の失敗) |
| **A7** `pcmQueue.pull()` が呼ぶたびに `emit` のクロージャと配列を作る | `emit` はメソッド、**イベントの配列は 1 つを使い回す** (呼ぶたびに空にする。イベントの無い量子は何も割り当てない)。`stat` は `stats()` のスプレッドをやめ、キューのカウンタから 1 つのオブジェクトを作る (0.1 秒ごとの割り当ては 1 つに) | 毎回新しい配列を返す・前の量子のイベントを空にしない |
| **A8** `attachOutput` の `catch {}` が理由を捨てる | `snapshot.silentDetail` にブラウザのメッセージ (「48000 Hz で作られた」など) を残す | 理由を捨てる |

**試験の穴 (前回、落ちなかった変異)**: M02 (`consumed` の巻き戻しを許す) は、セッションが走る前に届いた 2 つのクレジットの後の方が小さい試験で・M06 (`load` で `#consumed` を戻さない) は、再 `load` の後に流れ止めが効く試験で・M18 (`load` が前の曲を止めない) は、再生中の `load` が新しい epoch で `pause` と `flush` を送る試験で、落ちるようにした。M34 (`attach` が `setPcm` につながらない) は、**Worker の殻を `workerShell.ts` に切り出して単体の試験 (6 件: `ready`・起動の失敗・PCM が渡したチャンネルに流れて `consumed` が戻る・`attach` の前は流れない・チャンネルを差し替える・シーク) を足した。** ブラウザの実測でも、PCM がつながらなければ「全ブロックが参照どおり」の件数が 0 で落ちる。`onerror` の経路 (メッセージを持って `worker` で拒む)・`seek`/`setLoops` の不正値・dispose の途中の Promise の試験も足した。

**ブラウザの実測に足したもの** (`player-probe.mjs`): シーク → すぐ一時停止・**シーク連打 (40 回、5 ms ごと。その後の 1 回に着地して鳴り続け、Worklet に着いた全ブロックが参照どおり)**・`load` 連打 (10 回: 9 つが superseded、最後が鳴る、Worker は 1 つ)・dispose 中の context・**音のグラフの確認** (`AudioNode.prototype.connect` を写して Worklet → analyser → destination の接続を直接見る。`--mute-audio` と無関係。加えて analyser に非ゼロの波形が見え、context が `running`)。実行は **76/76**。

**ブラウザの実測が見つけたもの**: この回は無し (A1 の「シーク → すぐ一時停止」は、直したあと通ることを確かめた。直す前の挙動はレビュー役が指摘したとおりで、単体の試験で再現した)。

## 設計との食い違い (勝手に設計を変えず、ここに書く)

1. **再サンプルをしない** (方針 §3.2 は「再サンプルは Worker の WASM の中」)。F2a は再サンプラを入れていない (ライブラリを足していない)。**ブラウザに 55467 Hz の `AudioContext` を作らせる**ことで、再サンプルのコードも、外のライブラリも足さずに済み、ブラウザに渡る標本がエンジンの標本そのものになる。引き換えに、**ブラウザが出力に使う変換の質はブラウザ任せ**。聴き取りで問題が出れば、Worker の中の再サンプル (BSD の再サンプラを選んで入れる) にするのは F2c 以降の別の判断。ブラウザが 55467 Hz で作らない場合は鳴らさない (上の 4)。
2. **`setLoops` は `epoch` を上げない** (方針 §3.3 は「シーク・ループ回数の変更・曲の差し替えで `epoch` を上げ」る)。ループ回数の変更は PCM の流れを途切れさせない (同じ曲の同じ位置から続く) ので、古いブロックを捨てる理由が無い。変更は終わる位置と長さ (`measured`) だけを変える。**すでに `end` を送った後に回数を増やしても再開しない** (次の `seek` か `load` から)。
3. **Worklet は `public/` の JS ではなく TS を Vite が作る** (方針 §3.1 は `fm.worklet.js (public)`)。`public/libs/fm-audio/` は束 (git 管理外) の置き場で、ソースの置き場ではない (方針 §3.4 の「Worker と Worklet は成果物ではなく**ソース (TS) が正本**」とも合う)。型が付き、`PcmQueue` を vitest で動かせる。dev では `fm.worklet?worker&url` が dev サーバーの変換を通った URL を、本番ではビルドした 1 ファイルを `audioWorklet.addModule` に渡す (どちらも実測)。**Worker も同じく Vite が作る** (`engines/pmd.worker.ts`)。エンジンの JS と WASM は束のまま `/libs/fm-audio/engines/pmd/` から、Worker の中で `import()` する。
4. **エンジンの `FmEngineCore`** は方針 §3.2 の `load / render / state / tones / renderTo / setMute...` を、Worker の中のセッションが使う形に置き換えた (`tones()` は `load` の返り値の `info.tones`、`renderTo` は `seek` のジョブ、ミュートは `mask`)。ソロ・音量などの組み合わせは画面 (F2c) が `mask` に畳む。
5. 状態の `level` の取り方・画面の `useFmPlayer` (React のフック) は**作っていない** (下の引き継ぎ)。

## 見られなかったこと

- **スピーカーでの聴き取り** (音がエンジンの音のとおりか・音量・プチプチ・ブラウザの出力の変換の質)。この環境では聴けない。PCM は参照の PCM と一致を確かめ、Worklet の出力は鳴らしたピークの一致で確かめた (Worklet の出力そのものの録音はしていない)。
- 出力レイテンシの補正 (MIDI と同じ決め。耳で音と絵のずれを見る項目は F13)。
- Firefox・Safari・スマホのブラウザ。headless Chrome 139 だけ。55467 Hz の AudioContext を作らない・作れないブラウザの挙動は、コードの分岐 (音なしに落ちる) を試験で確かめただけで、実ブラウザでは見ていない。
- 本物の Caddy 経由 (アプリの CSP を付けた静的サーバーで代用した。F0 の `csp-probe.mjs` は本物の Caddy でプローブ用のエンジンを確かめている)。
- ブラウザのタブが裏に回ったときの挙動 (`setInterval` が 1 秒に間引かれたときの音なしの実行・Worker のタイマー)。
- 実在の長い曲・PPZ8・付属ファイルの曲 (F2d の実ファイルの束で)。
- **エンジンの内側で本当にハングする曲**: 3 段の上限 (F2a) を通り抜ける曲は見つかっていないので、監視の時計は**固まる偽の Worker** (`hang.worker.js`) で確かめた。

## F2c への引き継ぎ

- 画面は `FmPlayer` を 1 つ作り (`new FmPlayer(createFmEnvironment())`)、**画面が消えるとき必ず `dispose()`** (Worker・AudioContext を閉じる。タイマーが残る)。React では `useSyncExternalStore(player.subscribe, player.getSnapshot)`。`getSnapshot` は変わったときだけ新しいオブジェクトを返す。**フック (`useFmPlayer`) は F2c で書く** (StrictMode の二重の effect と、`dispose` 後の再利用をどうするかは画面の寿命の話。`FmPlayer` は `dispose` 後に使えない)。
- 毎フレーム `positionSec()` と `frameState()` を読み、`decodePmdState(frame.state, snapshot.engine.stateLayout)` で `PmdState` にする。`frameState()` は最初のブロックが着く前と、シークの途中は `null`。`decodePmdTone` は `info.tones` の音色表用。
- 引数: `seek` は有限・0 以上に絞られ (数でなければ何もしない)、`setLoops`・`load` の `loops` は 1〜255 に絞られる。画面で範囲を検めなくてよいが、シークバーの範囲は `snapshot.durationSec` から出す。`dispose()` は、待っている `load()` を `FmSupersededError` で決着させ、作りかけの AudioContext も閉じる (`catch` で `FmSupersededError` を黙って捨てる)。
- `snapshot.mode === 'silent'` なら再生ボタンの代わりに「無音で進める」。`silentReason` が `'failed'` のとき `snapshot.silentDetail` にブラウザの言った理由が入る。`silentReason` が `insecure` のとき `preview.fmMusic.needsSecureContext` (文言は F2c が足す。TrackerPlayer の `preview.tracker.needsSecureContext` と同じ作り)。
- `snapshot.error` は `load` が拒んだとき・Worker を捨てたとき (`stalled`・`worker`) に入る。`stalled` は曲のせい (エンジンが止めた) か Worker の沈黙。どちらも次の `load` で復帰する。
- `loops`・ミュート (`setMask({ opna, ppz8 })`: `LIBOPNA_CHAN_*` のビット、F2a)・リズム ROM (`load` の `options.rhythmRom`)。付属ファイルは `load` の `files: [{ slot, bytes }]` に渡し、`info.companions` が名前 (Shift_JIS のバイト列) と状態を返す (F2d が `relative` で引いて 2 回目の `load` に渡す)。
- 音の周波数・`analyser` (スペクトラム用の `AnalyserNode`。音の出る実行のエンジンが上がったあと)。
- 上の「測った数値」のシークの速さ: 3 分の曲の終わりへ約 5.5 秒。**画面は `snapshot.seeking` の間、位置に目標を出し、操作を止めない** (次の `seek` は前を置き換える)。

## F2c 以降に回すこと (レビューの指摘のうち、この段では直さないもの)

- **A5: `play()` の `await resume()` は、ユーザー操作を伴わないと自動再生の規則で決着しない**。F2c は、ユーザー操作 (クリック・キー) からだけ `play` を呼ぶか、「再生の許可待ち」の表示を持つ。`FmPlayer` は `playing` の状態に先に入り、`resume` が決着してから Worklet に `play` を送る。
- **55467 Hz の AudioContext 方式は、Safari/iOS で周波数が合わないと無音になり、警告も代替も無い** (WebKit Bug 216425・251350)。今は `ctx.sampleRate` が違えば音の無い実行に落ち、`snapshot.silentDetail` が理由を持つ。F2c/F13 で、Safari・iOS・Firefox の実機で確かめ、合わないときの代替 (Worklet か Worker の中での再サンプル、または画面で理由を出す) を決める。ブラウザの内蔵リサンプラの聴き取りも F13。
- **エンジンの URL (`/libs/fm-audio/engines/pmd/pmd.mjs` と `pmd.wasm`) に版 (`bundle.json` の sha) が付かない**ので、束の更新のあとで古い glue と新しい WASM が混ざる余地がある (キャッシュ)。F2c か F13 で版を URL に持たせる。
- **FM を取り込んだアプリ本体の本番ビルドの再確認**: アプリ本体は FM をまだ import しない (今の `vite build` に FM は含まれない。FM の Worker と Worklet の本番ビルドは `player-probe.mjs` の Vite で確かめた)。F2c が最初に FM を import するとき、アプリの `vite build` と CSP の下の動作をもう一度確かめる。出力レイテンシの補正 (MIDI と同じ決めで未対応。`AudioContext.outputLatency` の扱いは F13)。
- **CI に fm-audio の `ensure` が無く、`pmdEngine.test.ts` の 14 件と Python の Node の試験が静かに skip になる** (束は git 管理外)。Release を切ったあとに CI へ足す (`docs/fm-audio.md` の「配る」の手順の「CI (ensure の段)」と同じ時)。それまでは、手元でビルドした束がある環境でだけ走る。
- **シークのチェックポイント**は F2c の使い心地を見てから決める (3 分の曲の終わりへ約 5.5 秒、負荷の重いときで約 8 秒)。

## 検証 (コミット前)

`tsc -b` (エラー 0)・`eslint .` (エラー 0・警告 103 は既存の `any` の警告で、新しい `any` は無い)・`vitest run` (238 ファイル・2,001 件 (2,000 件が通り、1 件は元からの skip)、全部通る)・`vite build` (アプリの本番ビルド。**FM はまだどこからも import されないので、このビルドに FM は含まれない**。FM の Worker と Worklet の本番ビルドは `player-probe.mjs` の Vite が作ったもので確かめた)・`python3 -I -m unittest discover -s scripts/tests` (137 件)・`fm_audio.py check` と `notices --check`・`scripts/check-doc-links.py`・`scripts/check-code-doc-refs.py`・Node の PMD の試験 (50 件)・`player-probe.mjs` (76/76)・変異 66 件 (上)。新しい `eslint-disable` は無い。`window.history`・`keydown` を直に書いていない。
