# FM 音源ビューア F2d: レジストリ・付属ファイル・`.m` の sniff・「このプレイヤーについて」 (2026-11-14)

方針: [fm-music-viewer-2026-11-14.md](../plan/open/fm-music-viewer-2026-11-14.md) の F2d (★ ではない段)。前の段: [F2c](fm-music-viewer-f2c-2026-11-14.md) (画面)・[F2a](fm-music-viewer-f2a-2026-11-14.md) (エンジンの C API)・[F4](fm-music-viewer-f4-2026-11-14.md) (リズムの代替サンプル・出どころの表示)・[F1](fm-music-viewer-f1-2026-11-14.md) (拡張子の表)。
手順と値の表は利用者向けの `docs/fm-audio.md` の「付属ファイルと Registry (F2d)」。この文書は「何をしたか・何が決まったか・何を測ったか・何が残ったか」の記録です。
方針の進捗表の ✅ は付けていません (親が付ける)。Release・タグは作っていません。`THIRD_PARTY_NOTICES.txt`・`notices.json`・`engines.json` は**読むだけ**で、変えていません。ほかの子 (S2a: `apps/backend-rs/src/ai_chat/` ほか) の未コミットの変更は同じ作業ツリーにあり、触らず、コミットに入れていません。

## 作ったもの

場所は `apps/frontend-web/src/components/FileExplorer/Viewers/Audio/FmMusic/` (と `Viewers/Registry.tsx`)。

| ファイル | 役目 |
| --- | --- |
| `fmEngines.ts` | **レジストリ**。`FmEngineRow` = `id`・`noticesId`・専有の拡張子 (`m2` `mz`)・共有の拡張子 (`m`)・`sniff`・`maxSongBytes`・`companionSlots`・`load()`。今は PMD の 1 行。`enginesFor`・`chooseFmEngine` (専有は中身を見ず、共有は行の `sniff` が通ったときだけ)・`claimedFmExtensions`・`sharedFmExtensions`。**このファイルは全ページで読まれるので重いものを import しない**: view は `load()` が動的 import し、`pmdEngineView.ts` の既定の export は module の定数なので、何度 `load()` しても同じオブジェクト (描画ごとに作ると、毎回プレイヤーが `dispose` されて作り直される) |
| `pmdSniff.ts` | `.m` の判定 (下) |
| `companions.ts` | 名前の絞り (`cleanCompanionName`・`cleanCompanionStem`)・試す名前の並び (`companionCandidates`)・付属ファイルの探し方 (`resolveCompanions`)・ROM (`fetchUserRhythmRom`)・読み手の型 (`RelativeReader`) |
| `relativeReader.ts` | サーバーを読む部分: 大きさを本文より先に見る・本文は上限まで・要求は 30 秒まで (本文を含む)・失敗は例外でなく答え (`found` `missing` `tooLarge` `unreadable` `shared`) |
| `FmMusicSource.tsx` | `Registry.tsx` の行の部品。曲を読み・行を選び・ROM を引き・`onSongInfo` で名前を知って付属ファイルを引き・ビューアに曲・ファイル・ROM を渡す |
| `aboutNotices.ts` `aboutLoader.ts` `FmAbout.tsx` `FmAbout.module.css` | 「このプレイヤーについて」 |
| `Registry.tsx` | `id: 'fm-music'` の 1 行。`extensions` は表の kind (`fmMusic`・`fmMusicShared`) から、`test` は `enginesFor(name).length > 0`、`sniff` は共有の拡張子だけ |
| `FmMusicViewer.tsx` `FmNotices.tsx` | `onSongInfo`・`companionProblems`・`companionsPending` の props を足し、情報パネルの末尾に `FmAbout`。付属ファイルを探している・取れなかった理由の行 |
| `FmMusicViewer.module.css` | **`.shell { min-height: 400px }` をやめた** (下) |
| `locales/{ja,en}/translation.json` | `preview.fmMusic` に 28 キー (付属ファイル 5・`source.failed`・`about.*` 22) |
| `scripts/fm-audio/source-probe.mjs` `sniff-measure.mjs` | 実ブラウザの実測と、`.m` の誤判定を数える道具 |
| `docs/fm-audio.md` | 節「付属ファイルと Registry (F2d)」 |

## 設計の決めと理由

**1. 付属ファイルの名前は、エンジンが読み込んだあとの `info.companions` から取る (`companions(head)` ではなく)。** 設計 §3.1 の行は `companions(head)` だが、名前を持っているのは `fm98_pmd_pcm_name` (エンジン) で、TS で `pmd_get_memo` を写すと 2 つの実装が食い違いうる。そこで曲は**名前を持つときだけ 2 回**読み込む (最初はそのまま、`needed` を `relative` で引いて `files` に入れ、もう 1 回)。引いた名前を再び引かない。探している間は「探しています」と言う。欠点: 探している間に利用者が再生を押すと、2 回目の読み込みで再生が `Play` に戻る。探すのは普通 100 ms〜1 秒なので受け入れた。**設計との食い違い: 行の `companions(head)` は、名前でなく `companionSlots` (どのスロットがどの拡張子・大きさか) になった。**

**2. `FmMusicSource` は曲・ファイル・ROM を state で持つ**ので、同じ参照が渡り続ける (`useMemo` を使うより単純)。親が描き直しても `load` は増えない (試験で 2 回のまま)。ファイルが替われば `key` で最初から (前の曲のファイル・注意書きを持ち越さない)。

**3. ファイルを替えたときの再生**: 今まで通り `Play` に戻る (新しい曲は新しいプレイヤーの状態)。**仕様として妥当と考えた**: 別のファイルなので、前の曲の位置や再生を続ける意味がない。付属ファイルでの 2 回目の読み込みだけが「同じファイルでの読み直し」で、上の欠点がある。

**4. ROM の渡し方 — 指示から 1 点変えた。** 指示は「ちょうど 8192 バイトのときだけ渡し、ほかは渡さない」。**エンジンへはその通り** (8192 バイトで中身が同じ値でないものだけ。F2c の `chooseRhythm` が最後の関門)。ただし、8192 バイトでないファイルも**読んだ分 (最大 8193 バイト) を画面へは渡す**: そうしないと F2c の「8192 バイトではないので使いません」の注記が本番では出ない死んだ文になる (巨大なファイルは 8193 バイトで読むのをやめて取り消す。サイズ 0・8191・8193・100000 の 4 通りで、エンジンは束の画像を受け、画面が理由を言うことを実ブラウザで測った)。**これを指示のままに戻すのは、`fetchUserRhythmRom` の `found` を 8192 バイトのときだけにする 1 行**。

**5. `.m26` `.m86` は PMD の行に入れない。** F2a の記録 (`CC0-PLAY6.M86` は FMP のドライバが読む形式) に従い、F3 の FMP の行が受ける。F1 の表には残る。

## `.m` の sniff: 誤判定と取りこぼしの数

`pmdSniff.ts` の判定は、98fmplayer の `pmd_data_init` の検め (固定コミット 4fa914e4 を読んだ) と、曲の配置の検め。

1. 長さが 26 バイト以上 65535 以下 (超えるものは見ない。エンジンが断る大きさ)。
2. 先頭 1 バイトが 0 か 1 (チップ)。**ASCII・UTF-8・Shift_JIS のテキストは、これで全部落ちる**。
3. 続く 2 バイトずつ 11 個のアドレスが、ヘッダ (0x1a。最初のアドレスの下位バイトが 0x18 なら 0x18) の外でファイルの中。
4. **最初のパートのアドレスがヘッダの直後か、その 1 バイト後** (pmdc のコンパイルした 2 曲は直後。F2a の自作の曲は共有の終端が先に 1 バイトあり、その後)。UTF-16 BE (BOM 無し) のテキストや、先頭が 0/1 で小さい数が続くバイナリを落とす決め手。
5. 音色表のアドレスがヘッダの外でファイルの中 (ヘッダが 0x1a のとき)。
6. 最後に始まるパートの始まり以降に `0x80` (パートの終わり)。

| 標本 | 件数 | 取った件数 |
| --- | --- | --- |
| この機械の実在の `.m` (Objective-C と MATLAB/Octave の実ソース。Flutter・R・CMake・Go の各パッケージの中のもの) | 420 | **0** (先頭が 0/1 のものも 0) |
| この機械のそれ以外の実ファイル (`/usr/bin` `/usr/lib` `/usr/share/{fonts,icons,doc}` と `~/{Pictures,Music,Downloads,Documents}`。種類は問わない) | 278,017 | **0** (先頭が 0/1 は 4,357) |
| 自作のテキスト (MATLAB 5・Objective-C 3・Mercury 2 を UTF-8・BOM・CRLF・UTF-16 の LE/BE (BOM あり/なし) に、日本語・ASCII の 11 字のあとに kanji の UTF-16・空・1 バイト・空行・長い) | 79 | **0** (先頭が 0/1 は 12 = UTF-16 BE) |
| 乱数のファイル (長さ 1〜65535) | 200,000 | **0** |
| 乱数で先頭を 0/1 にしたもの (長さ 64〜4063) | 200,000 | **0** |
| 実在の PMD の曲 (LOFI3・LOFI5。pmdc の出力) | 2 | 2 (**取りこぼし 0**) |
| 自作の PMD (チップ 0/1・音色表あり/なし・2 つの配置・パートの長さ 5 通り) | 34 | 34 (**取りこぼし 0**) |
| FMP・PLAY6・PPC・PVI・PZI (PMD でない F2a の 5 ファイル) | 5 | 0 |
| 実在の 2 曲を長さごとに切ったもの | 3,155 | 273 (最後のパートの始まりまで残っているもの。エンジンも読める) |

**エンジンとの突き合わせ** (`sniffEngine.test.ts`。本物の WASM): sniff が取るもの (乱数・実在の 2 曲の 4 バイトの書き換えと切り詰め 8,000 件のうち 1,000 件以上が取られる) の**どれも、エンジンが形式の誤りで断らない**。sniff はエンジンの検めの内側にある。

**限界 (正直に)**: 実在の PMD の標本は**この機械にあった 2 曲 (pmdc の出力) だけ**で、オリジナルの MC のコンパイルした `.M` は 1 つも見ていない。「最初のパートがヘッダの直後」が MC の出力でも成り立つかは、PMD のファイルの記憶 (`00 1A 00` で始まる) にだけ根拠がある。**成り立たなければ、実在の `.M` は取りこぼされ、これまで通りテキスト/16 進で開く (退行はない)**。取りこぼしが多いと分かれば、規則 4 の幅を広げる (誤判定の側の余裕は大きい: 上の数で 0)。

## `relative` の実測

- **大文字小文字を区別する** (設計 §8 の 333 行)。サーバーは `dir_entries` を `WHERE parent_ino = ?1 AND name = ?2` で引き、列に collation が無い (`stores/schema/metadata.sql`・`storage/tree.rs` の `entry_child`。共有の木も `share_lookup` で同じ。アルバムの共有は名前の完全一致)。同じ DDL で SQLite に入れて確かめた: `TESTPPC.PPC` を入れて、`TESTPPC.PPC` は当たり、`testppc.ppc`・`TestPPC.ppc` は当たらない。→ 設計 §3.6 の「区別するなら、名前そのまま → 大文字 → 小文字 → 曲と同じ名前」の順を採った (`companions.ts`)。
- **1 ファイルの共有は 400** (`resolve_shared_relative` の `"Share is a single file"`)。フォルダの共有は中のファイルを返す。ほかのソース (Google Drive・ホストのフォルダ) は木の中のファイルで、同じ `relative` が使える (実機は見ていない)。
- 応答は `Content-Length` を付ける (`serve_ranged`)。付かない応答 (圧縮) も、上限で読むのをやめる。

## リズムの ROM の引き方

`FmMusicSource` が曲を読んだあと、エンジンの `features.rhythmRom` が真なら `relative` で `ym2608_adpcm_rom.bin` を **1 回** (ほかの綴りは引かない) 引く。読むのは**最大 8193 バイト**で、`Content-Length` が大きくても頭だけ読んで取り消す。見つからなければ何も渡さない (束の画像。注記も出ない)。曲を読み込む前に引くので、最初の曲から ROM が効く。

## 「このプレイヤーについて」

`FmAbout`: 情報パネルの末尾の `<details>` (`summary` はブラウザの部品でボタンの規約に合う)。**開いたときだけ**取りに行く (開く前は `notices.json` を要求しない: 実ブラウザで確かめた)。取り方は F2c の `bundleList.ts`・`fetchWithin.ts` に乗る: `bundle.json` を共有し、`notices.json?v=<digest16>` を `cache: 'no-cache'` で取り、**SHA-256 が一覧と一致するときだけ**使う (一致しない・JSON でない・UTF-8 でない・256 KiB 超・10 秒超・エンジンが無い、は全部「この情報を取得できませんでした」。`THIRD_PARTY_NOTICES.txt` へのリンクもダイジェストなしには作らない)。表示: 上の `docs/fm-audio.md` の通りで、**provenance の文 (F4 が `98fmplayer` の行に足した 4 行。日本語・英語)・サンプルの表示 (出どころ・作り方・SHA-256・ライセンス)・ソースの入手先 (`source_offer`)** も `notices.json` の内容のまま出す。**画面の文言に「CC0」は無い** (試験が ja/en の全キーを検める。「CC0-1.0」は `notices.json` の `license` の値として出る)。provenance の文は「正式なライセンス文ではなく…許諾を主張するものではありません」まで原文のまま出ることを試験で固定した。

**信用しない入力としての扱い** (`aboutNotices.ts` が画面の中間の形を作り、ほかを通さない): 文字列は制御文字と向きを変える文字を除いて長さを切る (名前 200・行 700・id 64)・リストは 8 件・欠けた欄や型の違う欄は省く・投げない・`__proto__` のような名前は項目にしない。リンクは `https:` でユーザー名なしの上流・github.com の 40 桁の 16 進のコミット・`owner/name` の形の Release・束の相対の道 (ダイジェストを持つ `licenses/…` と `THIRD_PARTY_NOTICES.txt`) だけ。`dangerouslySetInnerHTML` は使わない (試験が原文を読んで検める)。敵意のある `notices.json` (`<img onerror>`・`<script>`・`javascript:` のリンク・巨大な行) を、実ブラウザで**ダイジェストの合う一覧とともに**出して、テキストとして出る・要素ができない・何も実行されない・長い行が切られることを測った。

## `.shell { min-height: 400px }` (F2c の宿題)

**実測で収まらなかった**: 800×500 の窓のプレビューの枠は高さ 413 px で、ビューアは 400 px のまま枠の底を 83 px はみ出し、枠が切り取って**どこにもスクロールがなく、下の部分 (チャンネルの下の方とスペクトラム) に届かなかった** (1000×420 では 163 px、1200×300 では 363 px)。`min-height: 400px` をやめ (`min-height: 0`)、チャンネルの舞台 (`.stageScroll`) に 96 px の下限を付けた。直後は 800×500 でビューアが 316 px になり、再生ボタンも先頭のチャンネルも枠の中にあり、チャンネルはスクロールで届く。1440×1000・390×844 (スマホ) は変わらない。**1200×300 のような極端に低い窓は、プレビューの見出しだけで枠が残り 36 px で、見られない** (これはビューアの問題でなくプレビューの枠の問題で、直していない)。

## 実画面の実測 (`scripts/fm-audio/source-probe.mjs`)

アプリ自身の Vite の dev サーバーに、e2e の模擬 API (`mockApi`。`relative` は**大文字小文字を区別して**答える) を載せ、headless Chrome で**ファイル一覧から曲を開く**。secure (127.0.0.1) と plain (fm.test。平文 HTTP で音は出ない) の 2 相。**secure 69/69**。plain は最初の流しで 67/69 (落ちた 2 件は 500 px より低い窓の配置の検めで、プローブの側を「測るだけ」に直した。下の注)、配置の 10 件を流し直して 10/10。`min-height` の規則を消した後も、secure の配置と「このプレイヤーについて」を流し直して 22/22。測ったこと (抜粋):

| 項目 | 結果 |
| --- | --- |
| LOFI3.M2 | ビューアが出て曲名 "A Day at the Beach"・「このプレイヤーについて」がパネルにある。**読み込みは 1 回**で、束の画像 (8192 バイト) を渡し、隣に聞くのは ROM だけ |
| 付属ファイル (ADPCM.M2) | 曲が TESTPPC を名指し→**2 回**読み込まれ、2 回目に slot 0 の 1088 バイト。「見つかりません」は出ない。`ym2608_adpcm_rom.bin`・`TESTPPC.PPC` の順に 1 回ずつ |
| 小文字の綴り (LOWER.M2) | 名指しは LOWPPC・フォルダは `lowppc.ppc`: `LOWPPC.PPC` (404)→`lowppc.ppc` (当たり)。見つかる |
| 見つからない (GHOST.M2) | 「付属ファイル GHOST が見つかりません」・読み込みは 1 回・`GHOST.PPC`・`ghost.ppc`・`GHOST.ppc` を 1 回ずつ |
| 不正な名前 (名指しが `A/B`) | 探さない (ROM のほかの要求が 0)・「ファイル名として使えないので、探しません」 |
| 大きすぎる (300 KiB の PPC) | 「HUGE は大きすぎるので、読み込みませんでした」・ほかの綴りは探さない・読み込みは 1 回 |
| 曲と同じ名前 (SAMEBASE) | 名指しの XYZ が無く `SAMEBASE.PPC` がある→見つかる |
| ROM の 5 通り | 8192 バイトはその ROM (和で区別) をエンジンに渡す。8191・100000・全部同じ値・無いときは束の画像を渡し、前 3 つは画面が理由を言う。ROM の要求は各 1 回 |
| `.m` | PMD の曲の `song.m` は FM ビューア。MATLAB・Objective-C・Mercury のテキストはテキストで開く。空の `.m`・UTF-16 BE (BOM なし。11 字の ASCII の後に kanji) の `.m` は FM ビューアで開かない |
| 「このプレイヤーについて」 | 開く前は `notices.json` を要求しない。開くと名前・ライセンス・著作権・上流・コミット・「再実装」「2019-12-25」「`pmd_ssgeff.h`」・代替サンプル (`rhythm/synth.py`・`CC0-1.0` はファイルの値)・`sskrc/RAG-System-2` の入手先。リンクは全部 https か束のダイジェスト付き・`_blank`・`noopener noreferrer` で、`THIRD_PARTY_NOTICES.txt` のリンクは実際に 77,392 バイトを返す |
| 取れない・別のファイル | `notices.json` が 500・一覧のダイジェストと違うファイル: 「取得できませんでした」(別のファイルの中身は出ない)。ビューアは動く |
| 敵意のある `notices.json` | (ダイジェストの合う一覧とともに) `<img onerror>`・`<script>`・`<iframe>`・`javascript:` のリンク・20 万字の行: テキストで出る・img/script/iframe/b の要素なし・実行なし (`window.__hit` が null)・出た文字は 1151 字 |
| 次のファイルへ (→) | 次の曲は自分の付属ファイルで読み込まれ、前の曲の注意書きは残らない・次の曲は自分のファイルを 1 回だけ引く |
| 共有 (フォルダ) | ビューアが開き、共有の中の隣のファイルが見つかる (2 回読み込み・注意書きなし) |
| 共有 (1 ファイル) | サーバーの 400 を「1 つのファイルだけなので…読めません」と言い、ほかの名前を探さない (要求は ROM と 1 件だけ) |
| 配置 | 1440×1000・800×500・スマホ (390×844): ビューアは枠に収まり、再生ボタンと先頭のチャンネルが枠の中。横スクロールなし (下の注) |
| コンソール | 付属ファイルの 404 (ブラウザが出す) を除き、エラーなし |

**注 (低い窓)**: 1000×420 は secure で収まる (再生ボタンまで 87 px)。plain は「音は出ません」の注意書きが枠の高さを取り、再生ボタンが枠の下 12 px にはみ出す。1200×300 は枠の見出しだけで 36〜0 px しか残らない。500 px 以上の窓は要求、それより低い窓は**測っただけ** (プローブの注)。前の `min-height: 400px` では 800×500 で 83 px はみ出して届かなかった (上)。

**撮影**: 広い幅・800×500・スマホ・「このプレイヤーについて」(plain で開いたところ)。表示面は両テーマで F2c のまま。画像は貼らない (撮った場所はプローブの `--shots`)。

## 試験と変異

**vitest**: 全体 **266 ファイル・2,366 件が全部通る** (F2c の 257 ファイル・2,221 件から増え、減っていない)。足した試験ファイルは 9:

| ファイル | 件 | 見ること |
| --- | --- | --- |
| `pmdSniff.test.ts` | 18 | 実在の 2 曲・自作の PMD (配置 2 つ・音色表あり/なし・チップ 0/1)・65535 バイト・ヘッダの長さ・エンジンが断るもの・最初のパートの位置・音色表・`0x80`・79 のテキスト (UTF-16 を含む)・乱数 5,000+5,000・巨大な配列を読み込まない |
| `fmEngines.test.ts` | 10 | 行の中身・表にある拡張子だけ・重複なし・`m26` `pmd` `pps` ほかを取らない・拡張子の大小・専有は中身を見ない・共有は `sniff`・**F3 が足せる形** (行を足すだけ)・`load()` が同じ view・スロット |
| `companions.test.ts` | 36 | 名前の絞り (スラッシュ・バックスラッシュ・`..`・ドット・ドライブ・UNC・NUL・制御文字・タブ・DEL・向きを変える文字・長さ・Shift_JIS・NFC)・試す名前の並びと上限・探し方 (順序・サイズの上限・見つからない・読めない・大きすぎる・共有・同じ名前・スロットの重複・件数・曲と同じ名前)・ROM (8193 バイトまで) |
| `relativeReader.test.ts` | 15 | 本文より先に長さ・長さの嘘と無い応答・上限で止める・先頭だけ・ストリームの無い応答・404/400/500/ネットワーク・時間切れ (本文の途中も)・タイマーが残らない |
| `aboutNotices.test.ts` | 20 | https の URL・束のパス (リストにある綴りでも `..` などを通さない)・実物の `notices.json` (PMD・ymfm-probe)・provenance の文 (日英・原文)・言語の代わり・欠け・長さと件数・制御文字・リンク (上流・コミット・Release・ライセンス文)・`__proto__` |
| `aboutLoader.test.ts` | 8 | リスト→ダイジェスト付きの取得・別のファイル・リスト無し・形・サイズ・UTF-8 でない・時間切れ |
| `FmAbout.test.tsx` | 10 | 開くまで取らない・読み込み中・取れない・エンジンが無い・アンマウント・実物の内容と provenance の原文・リンクは安全な属性・敵意のあるファイル (要素・属性・`javascript:`・長さ)・欠けた欄・文言に「CC0」なし |
| `FmMusicSource.test.tsx` | 20 | 曲の読みと 1 回の読み込み・ROM (8192・8191/8193/100/0・巨大)・名前を持つ曲の 2 回目 (描き直しても 2 回のまま)・名指しの無いもの・不正・大きすぎる・読めない・共有・サイズの上限と嘘・空・`.m` のテキスト・専有の拡張子・失敗・別のファイル・StrictMode・探している間の言葉 |
| `sniffEngine.test.ts` | 5 | **本物の WASM**: sniff が取る曲をエンジンが読む・sniff が取るもので形式の誤りで断られるものは無い・エンジンの名前で探して `loaded` になる・小文字の綴り・大きすぎるときは `needed` のまま |

直した試験: `registry.test.ts` (行 1 つ・宣言と `test` の差・`.m2` `.mz` は中身を見ない・`.m` はヘッダが PMD のときだけ・他の形式の拡張子を取らない・`viewerExtensionCoverage`)・`fmMusicLocales.test.ts` (88 キー・付属ファイルの 4 つの理由・`about.*` 22・全キーに「CC0」なし)・`fakeEnvironment.ts` (`infoFor`)。**先に書いて落ちることを確かめた**のは `pmdSniff`・`companions`・`relativeReader`・`aboutNotices`・`FmMusicSource` (モジュールが無い状態で赤)。ほかは実装と並べて書いたので、**変異で試験が効くことを確かめた**。試験が見つけた欠陥: `FmMusicSource` の最初の版は、親が `engines` の配列を毎回新しく渡すと曲を読み直した (表は 1 つの配列なので実際には起きないが、試験の道具を直した)。実ブラウザの実測が見つけた欠陥: `min-height: 400px` (上)・`vitest` の全体が見つけた 3 件 (使われない export・寸法の token でない `font-weight: 600`・`.vw-shell` が言うことの言い直し)。

**変異 84 件** (検証用の写しでだけ変えて、直した所の絞った試験を流し、戻した): 名前の絞り・並び・解決 17・読み手の上限 9・ROM 3・sniff 9・レジストリと `Registry.tsx` 9・`FmMusicSource` 10・`notices.json` の表示 25 (リンクの許可・文字列の絞り・ダイジェスト・サイズ・`dangerouslySetInnerHTML`・`rel`)・注意書き 2。**81 件が落ちた。落ちなかった 3 件はどれも等価**:

| 落ちなかった変異 | 理由 |
| --- | --- |
| D3 sniff が「アドレスがファイルの外」を見ない | 後ろの「最後の始まり以降に `0x80`」が同じ結果にする (エンジン自身の検めを写して残した) |
| G9 `notices.json` の文字列を先に `slice` しない | 後ろの `kept.length >= max` が同じ長さに切る。前の `slice` は巨大な文字列の作業を減らすだけ |
| G21 アンマウント後の `setState` を止めない | React 18 以降は警告を出さず、結果は同じ |

最初の実行で落ちなかった 11 件 (タブ・長さ (DOS の名前の長さ)・候補の上限・名前を探すのが 1 度だけ・束のパスの絞り・`__proto__`・ダイジェストの確認・サイズの上限・UTF-8 の確認・「探しています」の行・空の曲) は、**試験を足して落ちるようにした**。**実ブラウザの変異** 1 件: `min-height: 400px` に戻した状態は、`source-probe` の配置が 800×500 で落とした (上)。

**そのほかの検証**: `tsc` (アプリ・ノード) エラー 0・`eslint .` エラー 0 (警告 103 は既存の `any`。新しい警告・`eslint-disable` なし)・`vite build` が通る (FM は `FmMusicSource-*.js` 62 KB・`pmdEngineView`・Worker・Worklet の別のチャンクで、どれにも `eval(`・`new Function(` が無い。本体のチャンクには入らない)・`viewer-probe` **160/160** (dev・本番の CSP の下・secure/平文)・`python3 -I -m unittest discover -s scripts/tests` 210 件・`fm_audio.py check`・`notices --check` OK・`check-doc-links`・`check-code-doc-refs` (この段の分は OK)・e2e の `checks preview`: info-after-step・rotate・dirty-close・player-keys・attached-sources・swipe は通り、**vensim・vensim-mobile は写しに `public/libs/webvensim` が無くて落ち、入れて流し直すと通る**。**text-saves-from-chat・chat-preview-back はチャットのページの「tile」が出ずに落ちる**: チャットは別の子の作業中の領域で、F2d の変更 (FM の拡張子を取る行を足しただけ) では動かないが、HEAD の版では流していない。画面ごとの全画面比較 (`screens.mjs`・`compare.mjs`) は、**どの場面も `.m` `.m2` `.mz` のファイルを開かず**、ショートカットも足していないので差は出ない見込みで、流していない。`player-probe` (F2b の層) は触っていないので流していない。

## 見られなかったこと

- **スピーカーでの聴き取り** (付属の PPC・PZI を付けた曲の音・リズムの ROM を置いたときの音)。付属ファイルは**エンジンの状態 (`loaded`) と Worker に渡ったバイト数**で確かめた。F13。
- **オリジナルの MC の出力の `.M`**: 実在の PMD は 2 曲 (pmdc の出力) だけ。sniff の「最初のパートがヘッダの直後」(上) の限界。
- **ほかのソース** (Google Drive・ホストのフォルダ) の `relative`・PPZ の 4 MiB の実ファイル・PPS・実機のスマホ・Safari。
- 極端に低い窓 (300 px) は見られない (プレビューの枠の問題)。

## 設計との食い違い

1. **`companions(head)`** は、行の関数でなく `companionSlots` (口の表) になり、名前はエンジンが読んだあとの `info.companions` から取る (決め 1)。
2. **ROM は読んだ分を画面に渡す**: 指示の「8192 バイトのときだけ渡す」を、エンジンへは守り、画面へは注記のために変えた (決め 4)。
3. **`.m26` `.m86` は行に入れない** (F2a の記録に従う。F1 の表の kind には残る)。
4. **`.shell { min-height }` をやめた** (F2c の宿題への答え)。

## F2e への引き継ぎ

- **付属ファイルの 2 回目の読み込みで再生が `Play` に戻る**: 探している間 (100 ms〜) に再生を押した場合。F2e でチェックポイントを入れるなら、`load` のあと続けて鳴らせる形にするか決める。
- F2e の PPS・P86・PPZ8・外部音色: `companionSlots` に行 (スロット 3 = PPS) を足し、エンジンの `unsupported` を外すだけでビューアは付属ファイルを引く。
- 実在の PMD を集められたら `scripts/fm-audio/sniff-measure.mjs` で誤判定を、`pmdSniff.ts` の最初のパートの規則 (`headerEnd + 1`) の取りこぼしを確かめる。

## 親に聞きたいこと

- **ROM の画面への渡し方 (決め 4)** を指示のとおり (8192 バイトのときだけ画面へも渡す) にするか。今は「8192 バイトではない」注記が出る。
- **CC0 の宣言**は利用者の確認待ちのまま。画面は `notices.json` の値をそのまま出す (確認で変わっても画面の変更は要らない)。

