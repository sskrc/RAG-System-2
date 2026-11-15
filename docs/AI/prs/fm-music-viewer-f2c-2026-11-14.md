# FM 音源ビューア F2c: 画面 (2026-11-14)

方針: [fm-music-viewer-2026-11-14.md](../plan/done/fm-music-viewer-2026-11-14.md) の F2c (★ ではない段)。前の段: [fm-music-viewer-f2b-2026-11-14.md](fm-music-viewer-f2b-2026-11-14.md) (再生の骨組み)・[fm-music-viewer-f2a-2026-11-14.md](fm-music-viewer-f2a-2026-11-14.md) (エンジンの C API)。
手順と値の表は利用者向けの `docs/fm-audio.md` の「FM 音源ビューア (画面。F2c)」。この文書は「何をしたか・何が決まったか・何が残ったか」の記録です。
方針の進捗表の F2c の ✅ は付けていません (親が付ける)。Release・タグは作っていません。F4 (リズムの代替サンプル) の変更 (`apps/fm-audio/`・`fm_audio.py`・`scripts/tests/test_fm_audio_pmd.py`) は同じ作業ツリーにあったが、コミットに含めていない。`docs/fm-audio.md` は F4 の節が未コミットで同じファイルにあったので、自分の節だけをコミットした。**`THIRD_PARTY_NOTICES.txt` と `engines.json` には触れていません** (外のコード・フォントを足していない。下の「フォント」)。

この段は「FMDSP 風の画面」です。**レジストリ・`Registry.tsx` の行・付属ファイルの取得・`sniff` は作っていません (F2d)**。`FmMusicViewer` は「エンジンの view・曲のバイト列・付属ファイル」を props で受け、`scripts/fm-audio/viewer-probe.mjs` (アプリ自身の Vite・スタイル・翻訳で開く) から LOFI3.M2 で開けます。

## 作ったもの

場所は `apps/frontend-web/src/components/FileExplorer/Viewers/Audio/FmMusic/`。

| ファイル | 役目 |
| --- | --- |
| `FmMusicViewer.tsx` (+ `.module.css`) | ビューア。形式を知らない。ミュート/ソロ・選んだチャンネル (または曲の音色)・パネルの開閉・「再生の許可待ち」を持つ。**`player.play()` を呼ぶのは再生ボタンのクリックとキー (Space・K) の 2 つだけ** |
| `fmView.ts` `pmdView.ts` `pmdEngineView.ts` | **エンジンの view**: チャンネルの一覧 (`FmChannelSpec`)・状態の語から 1 フレームの表示 (`FmFrameView`) を作る `decode`・ミュート/ソロからマスクを作る `maskFor`・曲の文字と音色。**PMD を知っているのは `pmdView.ts` だけ**。`createPmdView(createEnvironment)` が本体、`pmdEngineView.ts` が本物の環境を付けた既定の export (F2d のレジストリの行が持つ) |
| `useFmPlayer.ts` | `FmPlayer` のフック (下) |
| `FmChannelStage.tsx` (+ css) | チャンネルの一覧。左は DOM のボタン、右は 1 枚の canvas。canvas は `requestAnimationFrame` で、`player.frameState()` のブロックを `engine.decode` した結果から描く |
| `fmDraw.ts` `fmMeter.ts` `dotFont.ts` `palette.ts` | 描画 (`Surface` を受け取る関数。DOM もプレイヤーも時計も読まない)・メーターの目盛りと落ち方・自前の 5×7 のドット字形・描画データの色 |
| `FmTonePanel.tsx` `FmAlgorithmDiagram.tsx` `fmAlgorithms.ts` `fmToneFormats.ts` | 音色パネル (下) |
| `FmTransport.tsx` `FmSongHeader.tsx` `FmNotices.tsx` `FmSpectrum.tsx` (+ css) | 再生・シーク・ループ回数 / 曲名・作曲者・メモ・チップ / お知らせ / スペクトラム |
| `rhythmRom.ts` `useRhythmChoice.ts` `sha256.ts` | **リズムの ROM**: エンジンに渡す画像の選び方と検め・束の画像の取得と digest の確認・secure context でなくても動く SHA-256 (下の「リズムの ROM」) |
| `fmChannels.ts` `fmShortcuts.ts` `fmSongText.ts` `useFrameLoop.ts` | ミュート/ソロの規則と FMDSP の数字キーの対応 / `fm` スコープのキー / Shift_JIS の曲の文字の整形 / フレームの時計と `prefers-reduced-motion` |
| `shortcuts/appShortcuts.ts` | `fm` スコープ (優先度 31: `player` の上・ダイアログの下) と、その行 6 つ・グループ `fm` |
| `locales/{ja,en}/translation.json` | `preview.fmMusic.*` (ja/en 各 60 キー)・`shortcuts.groups.fm`・`shortcuts.keys.fm*` (6 つ) |
| `scripts/fm-audio/viewer-probe.mjs` + `viewer-probe/harness.tsx` | 実ブラウザでの実測 (下)。コミットに含める |

F2b の層への直し (画面のために触った): `engine-protocol.ts` の `init` に `wasmUrl`・`fmPlayer.ts` の `FmEnvironment.resolveEngine`・`workerShell.ts` と `engines/pmd.worker.ts` が `wasmUrl` を渡す・`fmRuntime.ts` の `resolvePmdEngine` (下の「エンジンのファイルの URL」)。それ以外の F2b のコードは変えていない。

## 設計の決め

**1. ビューアは形式を知らない: `FmEngineView`。** 画面が持つのは「チャンネルのフレーム」(`FmChannelFrame`: キー・音名・レベル (メーターの目盛り)・音色番号・音量・ゲート・デチューン・リズムの 6 音) と「今のチップの音色」(`FmToneRead`: 4 オペレータの FM か SSG) だけ。PMD の状態の語 (`pmdState.ts`) を画面の言葉にするのが `pmdView.ts` の `decodePmdFrame`、ミュート/ソロの `muteId` を libopna のビット (`LIBOPNA_CHAN_*`・PPZ8 の 1 バイト) にするのが `pmdMaskFor`。**FM3 の拡張の 3 パートは FM3 と同じ `muteId` を持つ** (チップは 1 チャンネルなので、どれをミュートしても FM3 がミュートされる: FMDSP と同じ)。F3 以降のエンジンは view を 1 つ足す。

**2. ミュートとソロは「人の選択」を持ち、エンジンには結果を渡す。** 画面が持つのは、ミュートした `muteId` の集合とソロした集合 (ボタンの `aria-pressed`)。エンジンに渡すのは `silencedIds`: ソロが 1 つでもあれば、ソロでないもの全部。無ければミュートしたもの。同じチャンネルをミュートしてソロにしたときはソロが勝ち、最後のソロを外すとミュートが戻る (ミキサと同じ)。マスクは**曲を読み込んだとき**にも送り直す (Worker を作り直すとマスクが無いため。コアのマスクは Worker のセッションのもの)。曲を替えるとミュートもソロも選んだチャンネルも捨てる。

**3. キー: FMDSP の数字を取るので、新しいスコープ `fm` (優先度 31) を足した。** `player` スコープの数字 (`player.seekFraction`: 曲の 10% ごとに跳ぶ) と衝突するため、同じスコープには置けない (`findShortcutConflicts` が見張る)。`fm` は `player` の上に座り、ビューアが開いている間だけ数字を取る。取らないキー (Space・K・J・L・Home・End) は `player` に落ちる。←→ は誰も取らず、プレビューのファイル送りのまま (試験で固定)。**どのキーも、フォーカスがビューアの中にあるときだけ答える** (`usePlayerShortcuts` と同じ作り)。フォーカスのあるスライダーは ↑↓ を自分で使う。割り当ては FMDSP の `gtk/main.c` の `key_press_cb` に合わせた: 1〜6=FM・7〜9=SSG・0=リズム・-=ADPCM / Shift+数字=ソロ / `=` (JIS は `^`)=ミュートの反転 / `\` = 全解除。足したのは ↑↓ (音色パネルに出すチャンネル) と P (パネルの開閉)。

**4. 色は 3 種に分ける。** ビューアの枠 (バー・ボタン・音色パネル・表) は通常のトークンでテーマに追従する。チャンネルの表示面は固定の暗い地 (`--media-ground`) の上の「灯った表示」で、**ダークでもライトでも同じ**。その色は `palette.ts` の 1 か所 (系統ごとの `on`/`off`/`peak`・ミュートの灰色・メーターの上端の警告色・鍵盤・スペクトラム)。`viewerColors.test.ts` の「描画データ」の許可に理由つきで 1 行足した。`palette.test.ts` が「ビューアの他のファイルは色を書かない」「`data-theme` を書かない」「地は `STAGE.ground`」を見張る。音色パネルのアルゴリズムの図も、色は枠のトークン (図は枠の一部)。

**5. 描くのは React ではなく、プレイヤーの位置から。** チャンネルの canvas とスペクトラムは `requestAnimationFrame` (`useFrameLoop`) で、毎フレーム `player.getSnapshot()` と `player.frameState()` を引き、`engine.decode` (ブロックごとに 1 回: `WeakMap`) で 1 フレームの表示にして描く。React のレンダーは 1 フレームも起こさない (`Profiler` で 0 回を確かめた)。**メーター**: エンジンが各チャンネルに渡すのは「前に読んでから」のピークで、ブロックの間隔 (約 75 ms) で跳ぶので、棒は一気に上がり、画面の時計で毎秒 2.4 目盛り落ちる。ピークの印は 0.6 秒保ってから毎秒 0.7 で落ちる。曲が止まっている (一時停止・終了) ときの目標は 0 (落ちきったら描き直さない)。**`prefers-reduced-motion`**: 250 ms に 1 回までしか描かず、棒は落とさずブロックの値のまま、ピークの印は出さない。

**6. canvas のレイアウトは幅で決まり、列は右から落ちる。** `computeStageLayout(width, rows, narrow)`: 広い幅は 8 オクターブの鍵盤 (白鍵 4 ドット)・長さ 24 のメーター・FMDSP の 5 列 (KN 音名・TN 音色・VL 音量・GT ゲート・DT デチューン)・ドット 2 倍。入らない幅では**詳細の列を右から** (DT → GT → VL → TN) → 鍵盤の太さ → メーターの長さの順に落とし、**音名の列は最後まで残す**。狭い幅 (コンテナの幅が `NARROW_BREAKPOINT` 未満) は 1〜6 オクターブ・ドット等倍・行を低く。ボタンの列と canvas の行の高さは同じ値 (`--fm-row-h`) で揃える。`isMobile` は使わない (コンテナの幅のクラス 1 本)。

**7. 音色パネルは「今チップが鳴らしているもの」を見せる。** 選んだチャンネルの音色は**エンジンが状態に載せるチップの音色** (F2a の `fm98_pmd_state` の FM 音色 6 つ) を 250 ms ごとに読む。曲のファイルの表ではなく動作中のレジスタ由来なので、ボリュームで暗くなった TL がそのまま見える。SSG のチャンネルはエンベロープ・ミキサ・周期。リズム・ADPCM・PPZ は「音色の表がありません」。曲の音色の一覧 (番号・ALG・FB・今それを使っているチャンネル) から 1 つを選ぶと、その音色を同じ形で見られ、MML (PMD の定義の形)・VOPM 形式のコピー・曲の音色すべてを `.opm` で保存できる。**オペレータは OP1〜OP4 の順** (チップの並びは 1・3・2・4。`[0, 2, 1, 3]` で直す: F2a の記録)。MML は 1 行ではなく PMD の定義の形 (`@ 番号 ALG FB` + 4 オペレータの行) で、`tonedata_ch_string` と同じ幅 (方針の「MML の 1 行」はこの形を指すと読んだ)。

**8. 音が出ないことは文で言う。** `snapshot.mode === 'silent'` の理由 3 つ (平文 HTTP・`AudioWorklet` が無い・出力を作れなかった) をそれぞれの文にし、`failed` にはブラウザの言った理由を括弧で添える (55467 Hz で作れなかった Safari/iOS の場合もこれ)。再生ボタンは「無音で再生 (状態だけ進める)」の名前になり、スペクトラムは「音が出ないのでスペクトラムはありません」。**無音に落ちたときにスペクトラムの平らな線は描かない** (無音の曲に見える)。再サンプルの代替は実装していない (F13 の実機で判断)。

**9. 音は人が始める。** 画面は `AudioContext` を曲の読み込みで作るが、**ボタンかキーが押されるまで動かさない**。`play()` の呼び出しは `FmMusicViewer.tsx` の `start()` 1 か所で、呼ぶのはクリックのハンドラとショートカットのハンドラ (キーイベントの中) だけ。押したあと、ブラウザが許す (`resume()` が決着する) までは「ブラウザが再生を許すのを待っています」を出す。試験は、読み込み・フレームを回した後でも `resume` が 0 回であること・クリックで 1 回・キーで 1 回を見る。実ブラウザの実測は、起動引数を `--autoplay-policy=document-user-activation-required` にして (ランチャーの既定は操作なしで鳴らせる)、クリックの前に何も鳴っていないことを測る。

## リズムの ROM (F4 のレビューの R1・R2・注記の文言)

**R1 は「ページ側で先に確かめる」を採った** (`pmdCore` の `#setRhythmRom` は変えていない)。`rhythmRom.ts` の `refusalOf` が、エンジン (`wrapper.c` の `fm98_set_rhythm_rom`) と同じ 2 つの規則 (ちょうど 8192 バイト・全バイトが同じ値でない) を、`load` の前にページで当てる。エンジンが断る画像は渡さない。理由: 断りを `load` の結果に載せる直し方 (`pmdCore` と契約と `FmSongInfo` を変える) より、ページが渡すものを絞る方が層を変えずに済み、エンジンの規則は同じ 2 つなので食い違いが起きない。エンジンが別の理由で断った場合は、今までどおり `load` が失敗する (そのときは画面が `error` を出す)。

**R2: `load` に渡すのは「使える画像」か `null` だけ。** `undefined` (前の曲の画像が残る) も空の配列 (「外す」が成功してリズムが無音) も渡さない。`FmMusicViewer.tsx` の `rhythmRom?` は省略できるが、画面は常に `chooseRhythm(渡された ROM, 束の画像)` の結果を渡す:
- 渡された ROM が ROM として使える → それを渡す (`source: 'user'`)。
- 使えない・無い → 束の `samples/ym2608-rhythm-cc0.bin` を渡す (`'substitute'`)。使えない理由は注記に出す。
- 束の画像が取れない → `null` を**明示して**渡す (`'none'`。リズムは無音。そう画面が言う)。
- 空の配列は 8192 バイトでないので「使えない」に入り、渡されない。

**束の画像は確かめてから使う** (`fetchShippedRhythmRom`): `bundle.json` の `samples` の `rhythm-rom` の行から、`path` (`samples/<名前>.bin` の形だけ)・`sha256`・`size` (8192) を読み、`?v=<sha256 の先頭 16 字>` を付けて取り、**長さ 8192・`refusalOf` を通る・SHA-256 が一覧と同じ**でなければ使わない。SHA-256 は `crypto.subtle` でなく自前の同期の実装 (`sha256.ts`。`crypto.subtle` は secure context だけで、dev (平文 HTTP) でも確かめるため。8 KiB なので速度は問題にならず、Node の `createHash` と一致することを試験で見る)。画面は曲を読み込む**前**に束の画像を待つ (`useRhythmChoice`。エンジンは `load` で画像を取るため、遅れて渡すと最初の曲のリズムが無音になる)。

**注記の文言** (ja。en は同じ内容。能動の文。「CC0」は入れない。`refused*` の 4 文は指定どおり。代替サンプルの文 `rhythm.substitute` とユーザーの ROM の文 `rhythm.user` は、最初の版では指定と食い違っていた: A8):
- 8192 バイトでない: 「ym2608_adpcm_rom.bin は 8192 バイトではないので使いません。代替のサンプルで鳴らします。」
- 中身がすべて同じ: 「ym2608_adpcm_rom.bin は中身がすべて同じ値で、ROM として使えません。代替のサンプルで鳴らします。」
- 束の画像も取れないときは、後半 (「代替のサンプルで鳴らします。」) を落とした文 (`refusedSizeSilent`・`refusedUniformSilent`) を出し、ないものを鳴らすとは言わない。
- 代替サンプルで鳴っているときの文 (`rhythm.substitute`) とユーザーの ROM の文 (`rhythm.user`) も、能動の文にして CC0 は書かない (最初の版は受け身で、F4 のレビューの指定と食い違っていた。レビュー後に直した: 下の A8)。**CC0 の表示は「このプレイヤーについて」の欄 (方針 §3.4) に出す約束だが、その欄はまだ作っていない** (下の「見られなかったこと」)。

試験: `rhythmRom.test.ts` (規則・選び方・束の画像の確認 10 件)・`sha256.test.ts` (3 件)・`FmMusicViewer.test.tsx` (画像を毎回渡す・次の曲にも渡す・束の画像が分かるまで読み込まない・ROM が使えるとき・8191/8193/100/0 バイトのとき・中身が同じ (0・0x55・0xff) のとき・束に画像が無いとき `null` を明示する)・`fmMusicLocales.test.ts` (文言の完全一致・CC0 を含まない)。変異 13 件のうち 12 件が落ちた。**落ちなかった 1 件 (束のファイルの長さの検めを外す) は等価**: 同じ長さの検めが `refusalOf` にもあり、内容が違えば SHA-256 が違うので、どれか 1 つが残れば同じ結果になる (3 重の検め。外さずに残した)。プローブは「曲が 8192 バイトの画像つきで読み込まれた」を dev・本番で測る。

## F2c のレビューの直し (直す 9 件・試験の穴 8 件)

読むだけのレビューの結果。コミットを止める欠陥は無かった。次を直し、**試験を先に書いてから**直し、直した所ごとに変異を入れて落ちることを確かめた (変異は 27 件、全部落ちた。下)。

| 項目 | 直したこと |
| --- | --- |
| **A1** DPR だけが変わると canvas が壊れる | canvas の backing store を決める effect を 2 つとも**やめ**、`fitCanvas` (`canvasFit.ts`) を**毎フレーム**の先頭で呼ぶ: 「CSS の大きさ × その時の `devicePixelRatio` (最大 2)」と今の `canvas.width/height` を比べ、違えば張り直し、張り直したら (空になるので) 描き直す。ズームやモニタの移動でレイアウトの幅が変わらなくても追う。**休んでいるスペクトラムは**毎フレームの判定が無いので、`useDevicePixelRatio` (今の比のメディアクエリ `(resolution: Ndppx)` の `change` を聞き、新しい比のクエリに張り直す) と `window` の `resize` で起こす (CDP の `Emulation.setDeviceMetricsOverride` は `resize` を出さないので、プローブはメディアクエリの側を測る)。試験: `canvasFit.test.ts` と、`FmMusicViewer.test.tsx` の「ratio だけが変わると両方の canvas が 2 倍の画素で作り直され、描き直される」。`viewer-probe` は CDP の `Emulation.setDeviceMetricsOverride` で dsf を 1 → 2 → 1 と変え、両方の canvas の画素数と描画を測る (dev・本番・secure・平文の 4 通り) |
| **A2** 平文 HTTP で「コピー」を押すとキーが死ぬ | コピーのあと `FmMusicViewer` が `focusMediaPlayerRoot` で根へ焦点を戻す (`FmTonePanel` の `onCopied`)。成功でも失敗でも呼ぶ。試験: `navigator.clipboard` が無い環境で `execCommand` を模擬し、コピー後に `1` でミュートされる。`viewer-probe` は平文 (`fm.test`) で本物のブラウザの「Copy as MML」のあと `1` を押してミュートされることを測る |
| **A3** 束の取得が返事をしないと曲が開かない | `fetchWithin.ts` の `readWithin`: 取得と**本文の読み出し**に 10 秒 (`AbortController` と `setTimeout`。`AbortSignal.timeout` でなくしたのは、試験の偽の時計で進められるため)。拒否・失敗・時間切れは全部 `null`。`fetchShippedRhythmRom` と、同じ危うさがあった `resolvePmdEngine` (エンジンの URL の版を取る) の両方に使う。**`bundle.json` は `bundleList.ts` でページに 1 回だけ取り**、エンジンの URL と束の画像が共有する (別々に取ると、返事が来ないときに 10 秒を続けて 2 回待ち、プローブで曲が開くまで 20 秒かかった。共有して 10 秒にした)。一覧は、取れたらページの間覚え、**取れなかったときは 15 秒だけ「取れなかった」と覚える** (`FAILURE_REMEMBERED_MS`。曲を読み込むと、画像の次にエンジンの URL が同じ開き方の中で一覧を求めるので、覚えないと 10 秒をもう一度待つ。最初の版は覚えず、プローブで 20 秒かかった。15 秒のあとは次の問いが取り直す)。`shippedRhythmRom` も成功だけを覚える。試験: 保留する偽のサーバーで、時間の前は決着せず後は `null`・本文が来ないときも・タイマーが残らない・失敗は覚えず成功は覚える・保留中の 2 つの問いは同じ問い。`viewer-probe`: CDP の `Fetch` で `bundle.json` を保留すると、曲が約 10 秒 (一覧を共有しない版と、失敗を覚えない版は 20 秒だった) で `rhythmRom: null`・版なしの URL で開く |
| **A4** 「曲を読み込んでいます…」の字が暗い地に沈む | `vw-note` (クロームの字色) をやめ、`FmMusicViewer.module.css` の `.loading` に `--media-ground` の地と `--on-media-text-muted` の字を同じ規則で持たせた。試験 (`palette.test.ts`): 「`--media-ground` の地を塗る規則の字色は `--on-media-` だけ」を全モジュールに当てる |
| **A5** `.opm` と VOPM のコピーが AM の旗を捨てる | `operatorLineVopm` の最後の列 (AMS-EN) を `op.am` から出す。試験の期待を (`am: 1` の C1・C2 が `1`) に直した。libopna は LFO を持たないので、チップから読んだ音色の `am` は 0 (F2e で扱いを決める) |
| **A6** `.opm` の名前の整え・ダウンロード・取り消し | `saveFile.ts`: `oneLine` (制御文字・改行・タブを落とす) をバンクの名前に、`savedStem` (拡張子・制御文字・`/`・`\` を落とす) を `download` の名前に。`saveText` は `<a>` を取り除いてから、`URL.revokeObjectURL` を 4 秒**遅らせて**呼ぶ。試験: 名前 (改行・スラッシュ・空)・リンクがクリックの間は頁にあり後は無い・取り消しはクリックの中でなく後。UI の試験 (`FmMusicViewer.test.tsx`): ファイル名 `a/b\c<改行>d.m2` で `abc d.opm` になり、バンクの行が 1 行ずつ |
| **A7** 一時停止中も rAF が回る | `useFrameLoop` の tick が `false` を返すと次のフレームを頼まない (`wake` の値が変わると再開)。`FmSpectrum` は、再生が止まり棒とピークが落ちきったら止まり、再生の状態が変わると起きる。音の無い実行 (アナライザーが無い) は 1 回描いて休む。チャンネルの canvas のループは、止まっていても 1 フレームごとの判定だけが残る (描かない。仕事はほぼ無いので触らなかった)。試験: `useFrameLoop.test.tsx` (9 件: `false` で止まる・`wake` で再開・アンマウント後に rAF が残らない・動きを減らす・新しい closure) と、ビューアの「止まったら `getByteFrequencyData` も描画も止まり、再生で起きる」「画面が去ると rAF が 0」。`viewer-probe`: メーターが落ちきったあと 1.5 秒の描画が 2 回以下 |
| **A8** 注記の文言 | `rhythm.substitute`: 「このプレイヤーは、実機の ROM ではなく代替のサンプルでリズム音源を鳴らします。実機とは音色が異なります。」、`rhythm.user`: 「このプレイヤーは、曲と同じフォルダの ym2608_adpcm_rom.bin でリズム音源を鳴らします。」。en も `This player plays the rhythm part with …` の能動。CC0 を入れない試験は保つ。記録の「指定どおり」も事実に直した (最初の版は、`refused*` の 4 文だけが指定どおりだった) |
| **A9** Tab の停止 33 個 | 行の**ボタン 3 つのうち、開いているチャンネルの行だけ**が Tab の順に入る (`tabIndex` 0。ほかは -1: ポインタでは押せる)。↑↓ は今までどおりチャンネルを選ぶキーで、**フォーカスも同じ列のボタンへ一緒に動く** (Tab の停止は 3 つ)。曲の音色を開いていて開いているチャンネルが無いときは最初の行。**←→ は使わなかった**: ←→ はファイル送り専用 (記憶 `video-player-gestures-and-cdp-harness`・設計 §3.3) で、行の中の矢印の移動に取ると、行のボタンにフォーカスがあるときだけファイルが送れなくなる。行の中は Tab で動く。`viewer-probe` で、実際のキーで測る |

**試験の穴 (落ちなかった変異) を埋めた**:

| 変異 | 足した試験 (`FmMusicViewer.test.tsx` ほか) |
| --- | --- |
| M23 トグルが常に `start()` | 再生中に Space と K で一時停止し、また始め、また止める |
| M16 停止が `pause()` しない | 停止ボタン: 音 (Worklet) へ `pause` が行き、Worker へ `seek 0` が行き、ボタンが再生に戻る |
| M18 `onPointerCancel` を外す | スライダー: ドラッグ中は seek せず、離すと 1 回、取り消しでは seek せず、取り消しのあとの `pointerup` も無、ドラッグの外の変更 (キー) は即 seek |
| M25 失敗でも「コピーしました」 | クリップボード API が成功・失敗・無い (平文) の 3 つ |
| M26 リンクを取り除かない・M12 名前 | ダウンロード: リンクはクリックの間は頁に、後は無い・取り消しは遅れる・名前 |
| `useFrameLoop`・`FmTransport` のポインタ操作 | `useFrameLoop.test.tsx`・上のスライダーの試験 |

変異 34 件 (`N1`〜`N32`・`N34`・`N35`。検証用のコピーでだけ変えて戻した): A1 (stage・spectrum が ratio を無視・`fitCanvas` が ratio を 1 とする) 3・A2 (焦点を戻さない・`onCopied` を呼ばない) 2・A3 (時間が無い・失敗を覚える・時間が長すぎる) 3・A4 (クロームの字色) 1・A5 1・A6 (スラッシュ・改行・取り消しが同期・リンクが残る) 4・A7 (休まない・cancel しない・`false` が聞こえない・`wake` が効かない) 4・A9 (全ボタンが停止・焦点が付いてこない) 2・M23・M16・M18・M25 (コピー失敗) 4・A8 (en の受け身に戻す・ja の古い文) 2。加えて (後から足した直しの分) 休んでいるスペクトラムが比の変化で起きない (N28)・比のメディアクエリを張り直さない (N29)・比を一度しか読まない (N30)・一覧を共有せずにそれぞれが取る (N31)・失敗した一覧を覚え続ける (N32)・失敗を覚えない (N34)・失敗を永久に覚える (N35) の 7 件。**全部落ちた** (落ちなかったものは無い。N28 は最初、`resize` を聞く形で入れて落ちなかった: `resize` は比の変化で出ないことと、比を読んで起きていたのは `resize` が再描画を起こしただけだったことが分かり、`resize` をやめてメディアクエリだけにして落ちるようにした)。

## 次の段へ (直さない。F2d 以降)

- **F2d**:
  - `engine` は module の定数にする (描画ごとに `createPmdView(...)` を作ると、毎回プレイヤーが `dispose` されて作り直される)。`song`・`files`・`rhythmRom` は `useMemo` で同じ参照にする (新しい参照が来ると `load` が 1 回から 6 回に増えることをレビューが実測した)。
  - `ym2608_adpcm_rom.bin` は、全部読む前にサイズを見て、8192 バイトを超えるものを読まない。付属ファイルの名前の絞り・大文字小文字・サイズの上限。
  - ファイルを替えたとき再生が止まる (`Play` に戻る) のが仕様か、利用者に確認する。`.shell { min-height: 400px }` の収まり。
  - **「このプレイヤーについて」の欄 (設計 §3.4 の約束。未実装) を F2d の ✅ の条件に入れる**: `FmAbout` を情報パネルの 1 欄として、`/libs/fm-audio/notices.json` を `bundle.json` の digest 付きで取り、エンジン名・ライセンス・著作権・上流の URL とコミット・変更の有無・provenance の文 (`00852162` で 98fmplayer の項に入った)・サンプルの CC0 の表示 (CC0 は 2026-11-14 に利用者が確認した。表示は `notices.json` の内容に従う)・ソースの入手先・`THIRD_PARTY_NOTICES.txt` へのリンクを出す。
- **F2e**: AMS-EN の扱い (A5 で出すようにしたが libopna は LFO を実装していない)・`drums[d].playing` が ROM 無しで張り付く (F2a の既知)。
- **F13**: 表示が最大約 74 ms 先行する可能性 (ブロックの状態はブロックの終わりのもの)・Safari・iOS・Firefox・タッチのターゲット (16 px)・JIS・US・AZERTY のキー・別 DPR のモニタ間の実際の移動 (A1 は ratio の変化を CDP で見ただけ)。
- **F3**: `fm.soloChannel` と `fm.invertMute` の順序への依存 (`^` の扱い)。
- **好みの範囲 (直さない。一覧)**: タッチのターゲット 16 px・M/S/名前に `:hover`・`:active` が無い・`forced-colors` の対応が無い・暗いパレットのコントラスト (ミュート行の文字 3.1:1・鳴っていない行の `S`/`R` 2.0:1・M/S の枠 1.3:1)・`<pre aria-label>`・ja の S ボタンの名前に表示文字 `S` を含まない (WCAG 2.5.3)・JIS の `¥` キーが全解除に当たらない・Numpad の死んだ分岐・`step={0.1}` のキー seek・`silent.failed` の断定の強さ。

## `useFmPlayer`

`FmPlayer` は `dispose` の後に使えず、React は StrictMode で effect を mount・unmount・mount と流す。**プレイヤーはレンダーでは作らず、state にも持たない**: ホルダー (`createPlayerHolder`) が外部ストアとして持ち、`useSyncExternalStore` の購読 (effect で行われる) で最初の購読者が来たときに作り、最後の購読者が去ったときに `dispose` する。StrictMode の 2 回目の購読は新しいプレイヤーを作る (最初のは `dispose` 済み)。購読の前は `player` が null で、画面は空の枠を描く。`useEffect` で `setState` する形 (`react-hooks/set-state-in-effect`) にならない。ビューアの曲の読み込みの effect は `[player, song, files, rhythmRom]` で、`dispose` された (差し替わった) プレイヤーへの `load` は `FmSupersededError` で拒まれ、黙って捨てる。

## エンジンのファイルの URL (F2b から回されたもの)

F2b の記録は「エンジンの URL に版が無く、束の更新の後で古い glue と新しい WASM が混ざる余地がある」を F2c/F13 に回していた。**直した**: `fmRuntime.ts` の `resolvePmdEngine` が、Worker を作るたびに `/libs/fm-audio/bundle.json` を `cache: 'no-cache'` で取り、`pmd.mjs` と `pmd.wasm` の **sha256 の先頭 16 字**を `?v=` に付けた URL を作る (`FmEnvironment.resolveEngine`)。`init` が `wasmUrl` も運び、`pmd.worker.ts` は Emscripten の `locateFile` でその URL を WASM に使う (グルーは `Module.locateFile` があればそれを使う: 束の `pmd.mjs` で確かめた)。`bundle.json` が読めない・形が違うときは今までのままの URL (ファイルは同じで、キャッシュだけが違う)。実測: dev・本番とも、Worker が `pmd.mjs?v=e27ff298e4c0b610` と `pmd.wasm?v=4468d64f01d59e3f` (束の `bundle.json` の sha256 の先頭 16 字) で起動し、WASM のリクエストはその URL だけ。**`pmd.worker.ts` の `locateFile` を外した変異は、実測 (WASM のリクエストの URL) が落とす** (単体の試験は Worker の中に届かないため)。

## フォント: 東雲を確かめて、自前のドット字形にした

方針 §10.1 の 10: 「東雲フォントは原文のライセンスを確かめてから使う。確かめられなければ自前」。**原文は確かめられた**:

- 取った版: 東雲フォント 0.9.11 の `shinonome-0.9.11-src.tar.bz2` (`http://openlab.ring.gr.jp/efont/dist/shinonome/`、2004-09-15、sha256 `bc0b023096dcab99cccd61fe774e247b4e076a3c264c95f53e128dc23c79c729`)。原作は古川泰之さん、保守は /efont/ (The Electronic Font Open Laboratory)。
- 配布ページ (`http://openlab.ring.gr.jp/efont/shinonome/index.html.en`): "These fonts are in Public Domain. Share and Enjoy."
- アーカイブの `LICENSE` (「東雲フォントライセンス」2001): 「このアーカイブに含まれるすべてのフォントデータ、ドキュメント、スクリプト類はすべて Public Domain で提供されています 。但し、日本に於いては現時点で著作権を放棄することは法律上不可能であり、AUTHORS に列挙されている作者がその権利を行使しないと宣言することで実質的な Public Domain であるとします。自由な改造、他フォーマットへの変換、組込み、再配布を行うことができます。同時に、これらはすべて完全に無保証です。」
- 98fmplayer の `fmdsp/fontrom_shinonome.inc` と `common/fmplayer_fontrom_unix.c` が東雲を使っている (FMDSP の字形の出どころ)。

**使わなかった**: 画面に要る字は数字・音名・`#+-` と見出しの大文字 (約 45 字) だけで、5×7 の表 (`dotFont.ts`) を自分で書いた方が、(1) 新しい外の成果物 (フォントの表示・出どころの行) を `fm_audio.py` の仕組みに足さずに済み (F4 が同じ `apps/fm-audio/` と `fm_audio.py` に「代替サンプル」の行を足している最中で、同時に触らない)、(2) 表が数十行で読める。原文は Public Domain と確かめたので、後で東雲に替えるのに法的な障害は無い。その場合は `engines.json` の外のコードの行と同じ仕組みで表示を足す。**字形は自分で描いた**ので、出どころの表示は要らない。`dotFont.test.ts` が、全部の字が 7 行 × 5 ドットで、数字 10 個・英字 26 個が互いに違い、画面が書く字が全部表にあることを見る。

## 実機 (実ブラウザ) の確かめ: `scripts/fm-audio/viewer-probe.mjs`

アプリ自身の Vite の設定 (`vite.config.ts` を `configLoader: 'runner'` で読む。一時ディレクトリにキャッシュ) の上に、画面を Vite の仮想モジュール (`viewer-probe/harness.tsx`) として足し、アプリの `global.css`・`i18n`・キーの表のもとで `FmMusicViewer` を LOFI3.M2 で開く。headless Chrome 139 (DevTools プロトコル、`e2e/lib.mjs`)。dev サーバーと、**アプリの CSP の下の本番ビルド**の 2 つを、`localhost` (secure context) と `fm.test` (127.0.0.1 への平文 HTTP: dev と同じ) で開く。起動引数は `--autoplay-policy=document-user-activation-required`。作業ツリーには何も書かない。

結果 (最後の実行): **dev と本番の両方で全部通った** (「実測の最後の実行」の表)。測ったこと:

| 項目 | 結果 |
| --- | --- |
| 曲 | 曲名 "A Day at the Beach"・作曲者 "Ian Johnson"・PMD・YM2608・3:19 (ループ 2 回)・ループ開始 1:42・音色 3 つ・チャンネル 11 (FM1〜6・SSG1〜3・RHY・PCM) |
| 平文 (fm.test) | 「音は出ません。再生には HTTPS (または localhost) が要る…」を出す・`AudioContext` を 1 つも作らない・再生ボタンは「無音で再生 (状態だけ進める)」・スペクトラムは「音が出ない」を言う |
| secure (localhost) | `AudioContext` を 1 つ作る・**クリックの前は何も鳴っていない** (Worklet の `played` 0) ・クリックのあと Worklet が鳴らす: **underrun 0・gap 0・ピーク 0.04**・スペクトラムに描く |
| メーターと鍵盤 | FM1 のメーターの点灯数が動く (`8,9,9,10,10,10,10,10,9,9,8,7` 点 / 24 点。2 回の実行で同じ: 曲は決定的)・鍵盤の 1 つが点く・位置が時計で進む (クリックの 2.5 秒後に 3.2 秒) |
| ミュート/ソロ | FM1 のミュート: `aria-pressed`・Worker に送ったマスク `{opna: 1, ppz8: 0}`・行が灰色に描かれる。FM2 のソロ: マスク `{opna: 65533, ppz8: 255}` (FM2 のビットだけ空く)。数字 `1` でミュート・`\` で全解除 (本物のキーイベント) |
| シーク・一時停止 | `L` で 10 秒先へ (Worker への `seek` は 14.6 秒)・一時停止で位置が止まり (15.2 / 15.2)、メーターは 0 まで落ちる |
| 360 px | ページ・ビューア・canvas のどれもはみ出さない (ページの幅 360)・音色パネルは閉じていて、開くと引き出し (`role="dialog"`)・表示は動く |
| テーマ | ダーク/ライトで枠の地と字が変わり (`rgb(30,30,46)` ↔ `rgb(241,243,249)`)、表示面の地は両方で `rgb(11,11,16)` |
| 動きを減らす | 2 秒の描画回数: 動きを減らす 15 (2 つの canvas で毎秒約 4 回ずつ)・通常 120〜128 (毎秒 60 フレーム) |
| エンジンの URL | Worker の `init` が束の digest 付きの URL・WASM のリクエストはその URL だけ (Worker のネットワークも見る) |
| スペクトラム | アナライザーの信号を読む: 時間波形のピークが 0 でなく、最も大きい bin が中央値より 12 以上出ている (曲の冒頭の静かな所で、時間波形のピーク 0.014・最も大きい bin は 135 Hz) |
| 本番ビルド | `fm.worklet-<hash>.js` と `pmd.worker-<hash>.js` が別のチャンクで出る・どのチャンクにも `eval(`・`new Function(` が無い・CSP の違反なし |

**画面を撮った** (広い幅のダーク・ライト (ja)・360 px のダーク・ライト・引き出し): 配置は FMDSP の通り (左に M・S・名前、メーター、鍵盤、KN/TN/VL/GT/DT の数字、右に音色パネル)。表示面は両テーマで同じ暗い地。360 px は KN・TN・VL の 3 列に落ちる。画像はこの文書に貼らない (撮った場所はプローブの `--shots`)。実測が見つけたこと: **最初の撮影で、数字の列が詰まって読みにくかった** (列の間が半字)。列の間を 1 字分にした。**本番の実測が見つけたこと**: プローブの本番ビルドで CSS が当たっていなかった (CSS が 1 ファイルのとき Vite の manifest は入口の下でなく別の資産に載せる: プローブの側の直し)。

## 試験と変異

**vitest**: 全体 257 ファイル・2,221 件が全部通る (F2b の 238 ファイル・2,001 件から増え、減っていない)。この段で足した試験ファイルは 19 (+ 補助の `fakeEnvironment.ts` `pmdViewFixtures.ts`)、直した試験ファイルは 5:

| ファイル | 件 | 何を見るか |
| --- | --- | --- |
| `fmChannels.test.ts` | 8 | ミュート/ソロの規則 (ソロが勝つ・ミュートが戻る・FM3 は 1 チャンネル)・トグル・反転・全解除・FMDSP の数字の対応・任意のチャンネルの出し方 |
| `pmdView.test.ts` | 14 | マスクのビット・音名と鍵盤の番号・状態の語から 1 フレーム (レベル・キー・数値・FM3 の拡張・**OP の順**・SSG・リズム)・曲の文字と音色 |
| `fmMeter.test.ts` | 8 | 目盛り (48 dB)・上がり・落ち・ピークの保持・動きを減らすと落ちない・止まる |
| `fmDraw.test.ts` | 27 | レイアウト (列の落とし方・どの幅でもはみ出さない・狭い幅)・鍵盤の位置 (黒鍵はちょうど境目に跨る)・描いた行 (点灯数・ピークの印・警告色・点いた鍵・ミュートの灰色・選択の行・数値の列・リズムの 6 つ・**パレットに無い色を書かない**)・スペクトラム |
| `dotFont.test.ts` | 8 | 字形の形・画面が書く字が全部ある・数字と英字が互いに違う・ドットを帯にして描く |
| `fmToneFormats.test.ts` | 6 | MML と VOPM の幅・`.opm`・アルゴリズム 0〜7 の配線 (エッジ・キャリア。チップの配線の表と照らす) |
| `fmSongText.test.ts` | 4 | Shift_JIS・制御文字と向きを変える文字の除去・長さの上限 |
| `palette.test.ts` | 4 | 系統ごとの色・地は `STAGE.ground`・ビューアの他のファイルは色を書かない・`data-theme` を書かない |
| `useFmPlayer.test.tsx` | 8 | ホルダー (購読で作る・最後に `dispose`・`dispose` 後の購読は新しい)・StrictMode で生きたプレイヤーが 1 つ・画面が去ると Worker が止まる・スナップショットが動く |
| `FmMusicViewer.test.tsx` | 42 | 曲を開いて何も鳴らさない・StrictMode・`dispose`・曲名・チャンネルの一覧と `aria-pressed`・マスク・ソロ・**FMDSP のキー**・ビューアの外ではキーに答えない・曲を替えるとリセット・任意のチャンネルが加わる・**再生は操作から**・許可待ち・音が出ない 3 つの理由 (出力の失敗の理由)・エンジンの拒否・付属ファイル・リズムの文・**メーターの描画 (`frameState` から)・落ちる・動きを減らす・React のレンダーが 0** ・音色パネル・チャンネル選択・パネルの開閉・引き出し・シーク・ループ回数 |
| `rhythmRom.test.ts` `sha256.test.ts` | 10 + 3 | リズムの ROM (下の「リズムの ROM」) |
| `fmMusicLocales.test.ts` | 5 | `preview.fmMusic.*` が ja/en で同じキー・同じ `{{名前}}`・空の文が無い・コードが名前で組み立てるキー (エラーの種類・付属ファイルの状態・リズムの出し方・音が出ない理由) が全部ある (`translationKeys.test.ts` は文字どおりのキーしか見えない) |
| `fmRuntime.test.ts` `fmPlayer.test.ts` `workerShell.test.ts` | +5 +3 +1 | エンジンの URL に digest (束の形・違う束は違う URL・読めないときは元の URL・`no-cache`)・`resolveEngine` の経路・終わった Worker に `init` を送らない・`wasmUrl` を渡す |
| `shortcutTable.test.ts` | +6 | `fm` スコープ: 数字がミュート (`player` の数字より先)・Shift+数字がソロ・`=` `^` `\`・↑↓・P・`player` のキーは `player` に・←→ はプレビューへ・ダイアログの下 |

`eslint .`: エラー 0 (警告は既存の `any` のもの。新しい `any` も `eslint-disable` も無い)。`tsc` (アプリ・ノード): エラー 0。

**変異** (検証用のコピー `~/rag-f2c-verify` でだけ変えて試験を流し、戻した。`mutate.py` はスクラッチ): **51 件が全部落ちた** (最初の 46 件の実行は 41 件が落ち、**落ちなかった 5 件**は試験の穴だったので直して落ちることを確かめた。そのあと翻訳とエンジンの URL の変異 5 件を足して全部落ちた)。実ブラウザの変異 1 件を足して 52:

| 落ちなかった変異 | 理由と直し |
| --- | --- |
| C3 曲が読み終わったら `play()` を呼ぶ (最初は `idle` のときに呼ぶ形で入れた) | `idle` では `play()` が何もしないので変異として無効だった。「`ready` のとき呼ぶ」に直して、落ちることを確かめた |
| G3 動きを減らしても毎フレーム描く | 試験が「一時停止したあと」だけで数えていた (止まれば元々描かない)。**再生中の 20 フレームに描画が 1〜2 回**を足した |
| G5 黒鍵が白鍵の境目からずれる | 「白鍵の間に収まる」だけを見ていた。**黒鍵の中心が境目にある**ことを足した |
| H1 フォーカスがビューアの外でもキーに答える | 試験が入力欄にフォーカスしていた (入力中は元々キーが通らない)。**ページの別のボタン**にフォーカスして押す形に直した |
| F3 (`NOT APPLIED`) | 置き換えの文字列が 2 か所にあった。`aria-label` の 1 か所に絞って落ちることを確かめた |

変異の中身 (直した所ごとに 3 つ以上):

| 領域 | 変異 (すべて落ちた) |
| --- | --- |
| ミュート・ソロ・aria | ミュート/ソロのボタンの `aria-pressed` を外す・ボタンの `aria-label` を外す・ソロが他を黙らせない・リズムのマスクが 1 音だけ・数字 7 が SSG2 を指す・ソロのキーがミュートになる・曲の読み込みでマスクを送り直さない |
| プレイヤーの寿命 | ホルダーが `dispose` しない・終わったプレイヤーを持ち続ける・複数の購読者の最初が去ると `dispose`・購読の前にプレイヤーを作る・画面が去っても `dispose` しない |
| 音は操作から | 読み終わったら自動で `play()`・許可待ちを出さない・プレイヤーが現れたら `play()` |
| 音が出ない | 平文 HTTP のお知らせを出さない・ブラウザの言った理由を捨てる・再生ボタンが無音の名前にならない |
| 色・テーマ | 描画に色の文字列を書く・2 つの系統が同じ色・ビューアに `data-theme="dark"`・表示面が自前の地 |
| 翻訳 | 英語のキーを消す・日本語のキーを消す・コードが無いキーを引く・ショートカットの名前 (ja) を消す |
| 描画 | メーターをピークから描く・動きを減らしても落ちる・動きを減らしても毎フレーム描く・ステージが `frameState` を読まない・黒鍵の位置がずれる・列を落とさない・動いていなくても描き続ける |
| キー | ビューアの外でもキーに答える・↑↓が逆・数字 5 がミュートのキーでない・←がビューアのキーになる・`fm` が `player` の下 |
| 音色 | アルゴリズム 4 のキャリアが 1 つ・OP の順がチップの順・音色パネルがチップを追わない・MML の幅が違う |
| エンジンの URL | モジュールの URL に digest が無い・終わった Worker に `init` を送る・シェルが `wasmUrl` を落とす・束の一覧を `no-cache` で読まない |
| 翻訳 (動的なキー) | 日本語のエラーの文が無い・英語の付属ファイルの文から `{{name}}` を落とす・リズムのキーを英語だけ改名する |
| (実ブラウザ) | `pmd.worker.ts` が `locateFile` で WASM の URL を使わない → WASM が束のものでなく HTML (404) になり、プローブが「曲が読み込めない」で止まった |

## 検証 (コミット前)

`tsc -p tsconfig.app.json --noEmit` と `tsconfig.node.json` (エラー 0。`tsc -b` は `node_modules/.tmp` に書けず落ちるので、`--noEmit` と別の tsbuildinfo で流した)・`eslint .` (エラー 0・警告 103 は F2b と同じ既存の `any` で、新しい警告・`eslint-disable` は無い)・`vitest run` (257 ファイル・2,221 件、全部通る)・`vite build` (作業ツリーのアプリ。通る。FM のチャンクは出ない: まだどこからも import されない)・アプリ全体の `vite build` (検証用のコピーで一時的に動的 import を足したもの。1 分 16 秒で通り、`fm.worklet-<hash>.js` (2,980 バイト)・`pmd.worker-<hash>.js` (7,777 バイト)・`FmMusicViewer-<hash>.js`・`pmdEngineView-<hash>.js` が出る。**どれにも `eval(`・`new Function(` が無い**)・`python3 -I -m unittest discover -s scripts/tests` (198 件、全部通る。F4 の分を含む)・`fm_audio.py check`・`notices --check` (OK)・`scripts/check-doc-links.py`・`scripts/check-code-doc-refs.py` (OK)・F2b の `player-probe.mjs` (**76/76**。この段で `FmEnvironment` を触ったので流し直した)・`viewer-probe.mjs` (**160/160** (dev と本番を secure・平文で。曲の読み込みに 8192 バイトの束の画像が付くこと・コピーのあとのキー・Tab の停止・DPR 2・休止・一覧が返事をしないときも測る))・変異 52 件 (上)・リズムの画像の 13 件・レビューの直しの 34 件。

全体の実行で `breakpoints.test.ts` が混んだ機械で 5 秒の時間切れになることがある (単独では 10 件が通る。この段の変更とは関係が無い)。

**全画面の比較 (`e2e/`)** は流していない。アプリのどの画面も FM のビューアを開かないので画面は変わらないが、**ショートカットの一覧の画面 (`?`) に「FM 音源」の群 (6 行) が増える**。意図した変更で、`misc-shortcut-help` の場面の比較にはその分の差が出る。

## 見られなかったこと

- **スピーカーでの聴き取り** (音が合っているか・メーターや鍵盤と音のずれ・プチプチ)。Worklet の `played`・underrun・gap・アナライザーの信号と、画面の位置が時計どおりに進むことは測ったが、耳では聴けていない。**音と絵のずれ**は F13 で耳で見る項目。
- **Safari・iOS・Firefox・実機のスマホ**。headless Chrome 139 だけ。55467 Hz の `AudioContext` を作らないブラウザでの文 (`silent.failed`) は、試験で出力の失敗を模擬して確かめただけ。実機の「何が起きたか分かる文言か」は F13。360 px は Chrome の画面の幅の指定で、タッチ操作 (長押し・スワイプ) は見ていない。
- **実在の曲の多様性**: PPZ8・FM3 の拡張・PPC を付けた曲・リズムが鳴る曲 (**リズムの ROM が無いので、LOFI5 のリズムも鳴らない**。F4 の代替サンプルまで)。画面は状態を合成した試験 (FM3 の拡張と PPZ1 を使う状態でその行が現れる・リズムの 6 音の点灯・SSG の音色パネル) で確かめただけで、実在の曲の束を開いてはいない (F2d)。
- **長い曲のシーク**: 約 3 分の曲の終わりへ飛ぶ待ち (F2b の見積りで 5.5〜8 秒) は画面から見ていない。チェックポイントを入れるかは、この画面でのシークの使い心地を見てから (F2b からの宿題) だが、実機で触っていないので**まだ決めていない** (F13 で)。
- **アプリ全体の `vite build` に FM は含まれない**: ビューアはまだ `Registry.tsx` から import されない (F2d)。本番ビルドの確かめは、プローブがアプリの Vite の設定でビューアを入口にして作った本番ビルドと、検証用のコピーで一時的に動的 import を足して作ったアプリ全体のビルドで行った (上の「検証」)。
- **「このプレイヤーについて」の欄** (方針 §3.4: エンジンの名前・ライセンス・著作権表示・ソースの入手先を `notices.json` から出す) は**作っていない**。F2c の依頼の項目になく、`notices.json` は F4 が足している最中だった。リズムの代替サンプルの CC0 の表示 (注記には書かない約束) と PMD の出どころの表示はそこに出す。F13 か専用の段で。
- **スペクトラムの縦軸** (アナライザーの dB の範囲): ブラウザの既定 (-100〜-30 dB) のまま。-85〜-20 dB に広げてみたが、静かな曲の棒が低くなるだけで読みやすくならなかったので戻した。曲の冒頭 (時間波形のピーク 0.014) は棒が低く、ほぼ平らに見える。実際の音量の曲で見て決める (F13)。
- **実在の `vite dev` のアプリ全体** (共有の dev のコンテナ): 触っていない。

## 設計との食い違い (勝手に設計を変えず、ここに書く)

1. **キーのスコープを足した (`fm`, 優先度 31)**。設計 §3.3 は「`src/shortcuts/` のレジストリに載せる」「実際の割り当ては `shortcutTable.test.ts` の中で F2c が決める」と書き、数字をミュートに使うとした。`player` の数字 (10% ごとの跳び) と衝突するため同じスコープには置けず、新しいスコープにした。`shortcutTable.test.ts` の「全部の行がある 5 つのスコープ」の検査は 6 つになった。
2. **MML は 1 行ではない**: 設計 §3.7 は「MML の 1 行」と書く。PMD の音色の定義は `@ 番号 ALG FB` と 4 行のオペレータで 5 行。`tonedata_ch_string` の形をそのまま出した。
3. **スペクトラムの置き場**: 設計 §3.7 の図は音色パネルの隣に置く。画面の幅の小さい面でパネルが引き出しになるため、スペクトラムはチャンネルの下に置いた。
4. **F2b の層に触った** (上の「F2b の層への直し」): `init` の `wasmUrl`・`resolveEngine`。F2b の記録が「F2c か F13 で」と回した件を、この段で直した。F2b のコードの挙動は (`resolveEngine` が無い環境では) 変わらない。
5. **フォントは使わなかった** (方針は「確かめて使う」)。確かめた結果は上の通りで、使うか使わないかは方針の言う通り「確かめられたら使う」だが、字数が少なく通知の仕組みを足す価値が薄いと判断した (原文は Public Domain と確かめてあるので、後で替えられる)。親が「東雲を使う」と決めるなら、`dotFont.ts` の表を東雲の BDF から作り直し、F4 の `assets` の行ができてから表示を足す。

## F2d への引き継ぎ

- **`FmMusicViewer` の props**: `engine: FmEngineView` (`pmdEngineView.ts` の既定の export を持つ行を作る。`id`・`extensions`・`sniff`・`companions` は F2d の行の側)・`song: Uint8Array`・`filename`・`files?: FmFile[]` (**同じファイルには同じ配列を渡す**: 新しい配列は新しい曲として読み直される。`useMemo` で持つ)・`rhythmRom?: Uint8Array | null` (**曲と同じフォルダの `ym2608_adpcm_rom.bin` を引いて渡すのは F2d の仕事**。バイト列をそのまま渡せばよい: 画面が 8192 バイトか・中身がすべて同じ値でないかを見て、使えなければ理由を出して束の代替サンプルで鳴らす。`rhythm` の props は無くなった: リズムの出し方は画面が決める。下の「リズムの ROM」)。
- **付属ファイルの 2 回目の `load`**: 画面は `snapshot.info.companions` の `needed` を「付属ファイル X が見つかりません」と出す。F2d が `relative` で引いて `files` に入れて渡し直すと、曲が読み直される (ミュートなどの選択は残る: `song` が同じなら)。名前の絞り (`/` `\` `..`) は F2d の側 (画面は名前を Shift_JIS で読んで出すだけ)。
- **画面が使う語**: `engine.songText(info)` (曲名・作曲者・編曲者・メモ)・`engine.songTones(info)`・`engine.channels`・`engine.features`。F3 の FMP は `createFmpView` を足し、`channels`・`decode`・`maskFor`・`songText`・`songTones` を持てばよい。
- **ビューアの根は `MEDIA_SHORTCUT_ROOT_PROPS`** (フォーカスを持ち、プレビューのキーを譲る)。`Registry.tsx` の行は他の音声のビューアと同じ高さの枠に置けばよい (根は `vw-shell`)。
- **`viewerExtensionCoverage()`**: `extensions` ⊇ `test` は F2d が見る。
- **プローブ**: `scripts/fm-audio/viewer-probe.mjs` は `harness.tsx` が `pmdEngineView` を使わず `createPmdView` に観測つきの環境を渡す。F2d で行ができたら、プローブの入口を行から引く形に直すかは任意。F13 の CDP の確かめは、このプローブに実ファイルの束を足す形が一番近い。

## 親に聞きたいこと

- 東雲 (Public Domain と確かめた) を使うか、自前の 5×7 のままにするか。自前のままでよければ決めることは無い。
- 画面のスペクトラムとミュートのキーなど、FMDSP との細かい差 (音色パネルの配置・ポート別のリズムのミュート無し (リズムは 6 音をまとめて 1 つ)・PPZ8 のミュートのキー無し) を F13 の実機で利用者に見てもらってよいか。
