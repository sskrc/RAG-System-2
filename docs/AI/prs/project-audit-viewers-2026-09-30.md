# 監査 段 17: ビューア (2026-09-30)

方針: [project-audit-fixes-remaining-2026-09-28.md](../plan/done/project-audit-fixes-remaining-2026-09-28.md) の段 17。
調査: [project-audit-2026-09-25.md](../research/done/project-audit-2026-09-25.md) (直した項目は本文から消した)。1 件ずつコミットし、ここに追記する。

## PA-264 (low): pcapng の末尾に短いブロックが 1 つあると、ファイル全体が開けない

pcapng の読み込みは、ブロックの長さが 12 以上・4 の倍数・ファイルに収まることしか見ていなかった。長さ 12 の EPB / IDB (ヘッダと末尾の長さだけ) がファイルの最後にあると、固定の欄を読むところで DataView の範囲外になり、RangeError でそれまでの正常なパケットも含めて全体が開けなかった。ファイルの途中なら、次のブロックのヘッダを欄として読んだ作り物のパケットができた。

| 何を変えたか | どこ |
| --- | --- |
| 固定の欄を読むブロック (SHB 28・IDB 20・EPB 32・SPB 16・旧 PB 32) の最小の長さを表にし、それより短いブロックはそこで打ち切る (`truncated = 'cut'`、それまでのパケットは残る) | `Viewers/Specialized/pcap/capture.ts` |

### 確認

- vitest: 正常なパケット 2 つの後に長さ 12 の EPB・IDB・SPB・旧 PB を置いたファイル (末尾と途中の両方) で、2 パケットと `cut` になる (`pcap/__tests__/capture.test.ts`)。直す前の capture.ts では、このテストが RangeError で落ちることも確かめた。pcap のテスト 54 件が通る。eslint・tsc (該当ファイル) は 0 件。

## PA-192 (high): 緯度 ±90 の点を含む地図ファイルを開くと、タイルのループが止まらずタブが固まる

project() は緯度を丸めずにメルカトルの式に入れていたので、±90 で y が ±Infinity になった。bounds に極が入ると、どのズームでも収まらず、最後のフォールバックで中心が極に置かれ、描画のたびに `for (tileY = Inf; tileY <= Inf; tileY += 1)` が回り続けた。北極点のウェイポイントを持つ GPX や、南極を含む世界地図の GeoJSON を開くだけで起きた。

| 何を変えたか | どこ |
| --- | --- |
| 投影・逆投影・全体表示のビューと、見えているタイルの一覧を 1 つのモジュールに出した。project() は緯度を ±85.05112878 (Web メルカトルの正方形の端) に丸める | `Viewers/Specialized/geomap/mercator.ts` (新規)、`GeoMapPreview.tsx` |
| タイルの一覧 `visibleTiles` は、行を世界の内側 [0, 2^z) に切り、角が有限でなければ空を返し、列と行をインデックスで数え、枚数を 2048 枚で打ち切る。経度 1e300 のような巨大な有限値でも `x += 1` で止まらない | 同上 |

### 確認

- vitest `geomap/__tests__/mercator.test.ts` 5 件: ±90・±1000 度の投影が有限 / 極を含む bounds 4 通り ({90,90}・{-90,83.6}・{35..90}・{-90..90}) の全体表示が有限 / 極に中心を置いたビューのタイルが返り、行が世界の内側 / 角が ±Infinity・NaN なら空、1e300 でも上限以下、幅 1e9 px のビューは 2048 枚で止まる / 列の折り返し。
- 実画面: dev の Vite を headless Chrome で開き、/api/* を CDP で模擬して、`[0, 90]` の Point と線を持つ GeoJSON をプレビューした。タブは固まらず、極の点は地図の上端に、線とタイルの枠が描かれた (タイルの取得は外に出さずに止めた)。
- eslint・tsc (該当ファイル) 0 件。

## PA-191 (high): G-code のレイヤーを Z が変わるたびに切り、Z ホップや vase モードでレイヤーとメッシュが数十〜数千倍になる

parseGCode は直前と Z が違えば新しいレイヤーを積んでいた。リトラクトの Z ホップは移動のたびに Z を上げ下げするので 1 回で 2 レイヤー増え、vase モードは G1 ごとに 1 レイヤーになった。レイヤーごとに LineSegments を 2 本 (押出し側は専用の material 付き) シーンに足すので、実層 200・1 層 30 回のホップで 24 400 本になり、スライダーもホップ区間の単位だった。

| 何を変えたか | どこ |
| --- | --- |
| パーサをモジュールに出した。レイヤーは、スライサーのレイヤーのコメント (`;LAYER:n`・`;LAYER_CHANGE`・`; CHANGE_LAYER`・`; layer n,`) があればそれで切り、最初のコメントより前 (開始 G-code・パージ) は最初のレイヤーに入れる。コメントが無ければ、押出しを伴う XY 移動が今のレイヤーと違う Z で走ったときに切る (ホップ中は押出さないので同じレイヤーのまま) | `Viewers/Specialized/gcode/parseGCode.ts` (新規) |
| 頂点は押出しと移動の 2 本の Float32Array に積み、レイヤーはその頂点数の区切りだけを持つ。数として読めない値 (`X-` など) は前の値のまま | 同上 |
| 描画は押出し 1 本 (レイヤーの色は頂点色) と移動 1 本の LineSegments にし、スライダーは `setDrawRange` を動かすだけにした。後始末は 2 本の geometry と material を捨てる | `GCodeViewer.tsx` |

vase モードでレイヤーのコメントが無いファイルは、押出しの Z が行ごとに変わるので、今も 1 行 1 レイヤーになる。描画は 2 本のままなので重くはならず、スライダーが細かいだけ。

### 確認

- vitest `gcode/__tests__/parseGCode.test.ts` 5 件: 5 層 × 30 回のホップが 5 レイヤー (Z は 0.2〜1.0) / vase モードで `;LAYER:` が 3 つなら 3 レイヤー、パージは最初のレイヤーに入る / PrusaSlicer と Simplify3D の印が効き、Cura の `;LAYER_COUNT:` は印にならない / 調査の形 (200 層 × 30 回、約 33 万行) が 200 レイヤーで 5 秒未満 (実際は数十 ms) / `X-` で頂点が NaN にならない。
- 実画面: dev の Vite を headless Chrome で開き、/api/* を CDP で模擬して、50 層 × 10 回のホップを持つ G-code (コメント無し) を開いた。「レイヤー 50 / 50」と出て、スライダーを 20 に動かすと下の 20 層だけが描かれた。
- eslint・tsc (該当ファイル) 0 件。

## PA-268 (low): LaTeX のプレビューが数式の中の `\\` まで改行にして、行列・align・cases を 1 行に潰す

プレビューは本文の `\\` と `\newline` を全部改行に置き換えてから KaTeX の auto-render に渡していた。数式の中の `\\` は行の区切りなので、align・cases・pmatrix などが 1 行の誤った式になった。数式の中にも `\textbf` などの本文向けの置き換えが効いていた。

| 何を変えたか | どこ |
| --- | --- |
| 変換を純粋な関数 `latexToHtml` に移し、コメントを消した直後に数式の区間 (`$`・`$$`・`\(`・`\[`・数式の環境) を `@@MATH_n@@` に退避する。`\\` の置き換えと本文向けの置き換えの後に、HTML のエスケープだけをして戻す (表のセルの中の数式も戻る)。`\$` や `\\[2pt]` は区切りとみなさない | `Viewers/Code/latexToHtml.ts` (新規)、`LatexPreview.tsx` |
| auto-render の区切りと退避する区切りを 1 つの表 `LATEX_MATH_DELIMITERS` にした。KaTeX が組める `equation*`・`align*`・`gather*`・`alignat`・`alignat*` を足した (前は星付きの環境を組まなかった) | 同上 |

### 確認

- vitest `Code/__tests__/latexToHtml.test.ts` (6 件): 本文の `\\` は改行になり、align・cases・pmatrix の `\\` はそのまま残る / 数式の中の `\textbf` は置き換えない / 表のセルの中の数式が戻る / 区切りの種類ごとの退避、閉じていない `$` はテキストのまま / `\$` と `\\[2pt]` は数式ではない / コメントの中の `$` は区切りにならない。eslint・tsc (該当ファイル) はエラー 0 件。
- KaTeX での実際の組版は画面では見ていない (auto-render に渡る文字列が数式の `\\` を保つことをテストで見た)。

## PA-269 (low): 1 行目にカンマがあるだけで CSV とみなし、JSON 配列・YAML・ソースコードを表にする

テキストエディタは、拡張子が csv でなくても「本文にカンマがあり、1 行目にもカンマがあり、`{` で始まらない」だけで CSV の表のプレビューにしていた。JSON 配列・YAML・カンマのあるソースコードが表になり、編集のたびに全行を正規表現で分割した。

| 何を変えたか | どこ |
| --- | --- |
| 中身から CSV と推定するのは、言語が plaintext (拡張子にも中身の JSON / XML / YAML の判定にも当たらない) で、ほかのプレビューが名乗らないときだけにした。さらに `looksLikeCsv` で、レコード (引用符の中のカンマと改行はフィールドの中) が 2 つ以上あり、フィールドの数が 2 以上で全部揃うことを見る。見るのは先頭 64 KiB・50 レコードまで (編集のたびに走るので)、切れ目のレコードは数えない | `Viewers/Code/csvDetection.ts` (新規)、`TextEditor.tsx` |
| 表のための全行の分割は、プレビューが画面にあるとき (edit 以外) だけにした | `TextEditor.tsx` |

### 確認

- vitest `Code/__tests__/csvDetection.test.ts` (3 件): 揃ったレコード・CRLF・引用符の中のカンマと改行と `""` は CSV / JSON 配列 (1 行・複数行)・YAML・ソースコード・カンマのある文章・1 行だけ・カンマ無しは CSV でない / 1.2 MB の本文でも先頭だけを見て、切れ目の不揃いなレコードを数えない。eslint・tsc (該当ファイル) はエラー 0 件。
- 拡張子が csv のファイルは前と同じく必ず表になる (条件の先頭に残した)。画面での確認はしていない。

## PA-270 (low): Unity の .meta (YAML) が TensorFlow の .meta として Netron に回される

`.meta` は `model` と `unity` の両方の種類に入っていて、レジストリは拡張子だけで Netron に渡していた。Unity がアセットごとに置く .meta (YAML のテキスト) は Netron では読めず、テキストでも Unity の構造ビューでも見られなかった。オーバーレイはモデルのファイルの本文を読まない (ビューアが自分で読む) ので、PA-190 の `acceptsText` もここでは効かなかった。

| 何を変えたか | どこ |
| --- | --- |
| `.meta` だけのエントリ `netron-meta` を `netron` の前に置き、`acceptsText` で `%YAML` か `fileFormatVersion:` で始まる本文を断る。断られた .meta はテキストエディタに行き、Unity のビューで見られる。バイナリの .meta (TensorFlow の MetaGraph) は先頭がバイナリと判定され、そのまま Netron | `Viewers/Registry.tsx` |
| `needsPreviewText` に「ビューアが本文を見て決める」を足し、モデルのファイルでもそのときは先頭を読む。オーバーレイは見つけたビューアに `acceptsText` があるかを渡す。ほかのモデルのファイル (onnx・pbtxt など) は前と同じく読まない | `utils/previewText.ts`、`FullPreviewOverlay.tsx` |
| Netron の propsMapper は 2 つのエントリで共有する | `Viewers/Registry.tsx` |

### 確認

- vitest `Viewers/__tests__/registry.test.ts` に 3 件: `.meta` は `netron-meta` に解決し、先頭を読む (onnx・pbtxt は読まない) / Unity の YAML (BOM 付きの `%YAML` も) は断る / テキスト形式の MetaGraph は受ける。拡張子の重なりの一覧に `meta: netron-meta > netron` を足した。`previewText.test.ts` 30 件もそのまま通る。eslint・tsc (該当ファイル) はエラー 0 件。
- 画面では見ていない (オーバーレイの分岐は PA-190 の `.xml` と同じ経路)。

## PA-271 (low): 64bit PE の逆アセンブルでアドレスを 32bit に切り詰めて表示する

`startAddress` を `>>> 0` で 32bit にしていたうえ、@alexaltea/capstone-js 3.0.5 自体が cs_disasm に開始アドレスの上位 32bit を 0 固定で渡し、命令のアドレスも符号付きの 32bit で読み戻す。0x140001000 は 0x40001000 と表示され、`call` / `jmp` の飛び先も上位が欠けた。ImageBase は number で読んでいたので、2^53 を超えるもの (カーネルの 0xfffff8...) は桁も落ちた。

| 何を変えたか | どこ |
| --- | --- |
| PE の解析と逆アセンブルのループを `peDisasm.ts` に移した。アドレスは bigint (ImageBase は 64bit のまま読み、32bit の像は 32bit で、64bit の像は 64bit で折り返す) | `Viewers/Code/peDisasm.ts` (新規)、`BinaryPreview.tsx` |
| `disassembleX86` は 128 バイトの塊ごとに下位 32bit だけを Capstone に渡し、上位を取っておいて、表示するアドレスと直接の分岐 (call・j*・loop*・xbegin で、オペランドが即値だけのもの) の飛び先に足す。塊が 4 GiB の境目をまたぐと下位が折り返すので、そこで上位に 1 を足す。RIP 相対のオペランドは変位なので触らない | 同上 |

### 確認

- vitest `Code/__tests__/peDisasm.test.ts` (4 件、ビューアと同じ capstone.min.js を node で動かす): ImageBase 0x140000000 の PE32+ を組み立て、`140001000: call 0x140000ff5`・`jmp 0x140001009` になり、`[rip + 0x10]` はそのまま / ImageBase 0xfffff80000000000 でも桁が落ちない / 32bit の PE (0x400000) は前と同じ表示 / 0x1fffffff8 から始まる NOP の列で、アドレスが 1ffffffff の次に 200000000 になる。eslint・tsc (該当ファイル) はエラー 0 件。
- 画面では見ていない (表示の文字列は `disassembleX86` がそのまま作る)。

## PA-273 (low): xschem の参照シンボルを basename に削ってから解決するので、サブフォルダの .sym が読まれない

回路図の `C {cells/inv.sym} ...` は回路図からの相対パスだが、足りないシンボルの一覧は basename (`inv.sym`) で持っていて、相対パスの解決器にもそれを渡していた。`cells/inv.sym` は一度も読まれず、代替のシンボルで描かれた。ライブラリも basename を鍵にしていたので、別のフォルダの同名のシンボルが互いの代わりになった。

| 何を変えたか | どこ |
| --- | --- |
| シンボルのライブラリと足りない一覧の鍵を、回路図が書いた参照 (区切りを `/` にそろえたもの、`symKey`) にした | `Viewers/Specialized/ic/xschemParser.ts` |
| 取りに行くのは書かれたパスが先で、見つからなければ回路図と同じフォルダの basename (ライブラリのシンボルを横に置いた場合) | `Viewers/Specialized/XschemPreview.tsx` |

### 確認

- vitest `ic/__tests__/xschem.test.ts` (2 件): 足りない一覧が `cells/inv.sym`・`other/inv.sym`・`devices/lab_pin.sym` (バックスラッシュもそろえる) になる / `cells/inv.sym` を読み込むと、それだけが当たり、`other/inv.sym` は当たらない。ic のテスト 102 件が通る。eslint・tsc (該当ファイル) はエラー 0 件。
- 取得の順 (書かれたパス → basename) は画面では見ていない。足りないシンボルの注記の文言 (`preview.ic.missingSymbolsNote`「同じフォルダに無い」) は、翻訳のファイルを別の作業が編集中なので直していない。

## 共通部品 (v1: 範囲の読み出し)

| 何を作ったか | どこ |
| --- | --- |
| `fetchHead(url, maxBytes)`: ファイルの先頭 `maxBytes` バイトを 1 回の Range 要求で読む。返すのは `bytes`・`buffer` (余りの無い ArrayBuffer)・`totalBytes` (Content-Range か、本文が尽きたときの長さ)・`truncated`。Range を無視して 200 を返すサーバーでも、上限まで読んだら本文を cancel する。空のファイル (416) は空で返す | `src/lib/rangeBuffer.ts` (新規) |
| `openRangeBuffer(url)`: hyparquet などに渡す AsyncBuffer (`byteLength` と非同期の `slice`)。大きさは 1 バイトの Range で確かめ、`slice` ごとに Range を 1 回送る。200 のときはその slice の終わりまでしか読まない | 同上 |
| テスト用の偽サーバー `serveFile`: `fetch` を差し替え、Range に 206 / 416 で答え、要求ごとに本文から実際に渡したバイト数を記録する | `src/lib/__tests__/fakeRangeServer.ts` (新規) |

## PA-188 (high): Parquet のプレビューが、先頭 100 行のためにファイル全体をダウンロードする

冒頭のコメントは「列チャンクを必要な分だけ読む」と書いていたが、実装は `res.arrayBuffer()` で全体を読み、その ArrayBuffer を state に持ってページ送りのたびに hyparquet に渡していた。数 GB のファイルではタブのメモリを使い切り、2 GB を超えると確保そのものに失敗した。

| 何を変えたか | どこ |
| --- | --- |
| `openParquet(url)` は `openRangeBuffer` を hyparquet の `cachedAsyncBuffer` で包み、`parquetMetadataAsync` で末尾 (既定 512 KiB) からメタデータを読む。`readParquetRows` はそのページが当たる行グループの列チャンクだけを読む (オフセット索引があればページ単位)。同じページを開き直しても読み直さない | `Viewers/Code/parquetSource.ts` (新規) |
| プレビューはこの 2 つを使い、ファイルが替わったら AbortController で読みかけの Range 要求を止める | `Viewers/Code/ParquetPreview.tsx` |

バックエンドは本文の Range に 206 で答える (共有リンクも `Range` を所有者の要求に引き継ぐ) ので、バックエンドの変更は要らない。

### 確認

- vitest `lib/__tests__/rangeBuffer.test.ts` 7 件: 4 GiB のファイルの先頭 1 KiB は 1 回の要求で 1 KiB だけ / 小さいファイルは全体で `truncated: false` / 空のファイル (416) / Range を無視する 2 GiB のサーバーでも上限 + 2 チャンクまでしか読まない / AsyncBuffer は 1 バイトの probe で大きさを知り、末尾 8 バイトと途中 10 バイトをそれぞれ Range で読む (合計 19 バイト) / 範囲外の slice は要求を出さない / Range を無視するサーバーでも slice の終わりまで。
- vitest `Code/__tests__/parquetSource.test.ts` 2 件: pyarrow で書いた 400 行・4 行グループの fixture を偽サーバーから読み、200〜299 行目が正しく、読んだのはファイルの半分未満 (probe・footer・1 行グループ) / 同じページの 2 回目は要求を出さない。
- 実画面: dev の Vite を headless Chrome で開き、/api/* を CDP で模擬して、400 万行・20 行グループ・152 MB の Parquet をプレビューした。要求は `bytes=0-0`・末尾の 512 KiB・最初の行グループの 3 列 (計 7.7 MB) の 5 回で、1 ページ目の 100 行が出た。次のページは同じ行グループなので要求が増えなかった。
- eslint・tsc (該当ファイル) 0 件。

## PA-275 (low): UI ツリーのプレビューが子に depth=0 を渡し、全ノードを初期展開する

XIB / storyboard / .ui / QML のツリーは「2 階層まで開く」(`depth < 2`) つもりだったが、子にいつも `depth={0}` を渡していたので、どの階層も 0 段目として全部開いた。字下げは `.vw-tree-children` が持っていて、`marginLeft: depth * 16` はいつも 0 だった。

| 何を変えたか | どこ |
| --- | --- |
| 子に `depth + 1` を渡す。効いていなかった `marginLeft: depth * 16` は消した (残すと、深さを渡した途端に CSS の字下げと二重になる) | `Viewers/Specialized/UITreePreview.tsx` |

### 確認

- vitest `Specialized/__tests__/uiTreePreview.test.tsx` (react-dom/server で描く): 4 段の QML で、1・2 段目は開き、3 段目は閉じて見え、4 段目は描かれない。eslint・tsc (該当ファイル) はエラー 0 件。viewerColors / styleConventions のテストも通る。

## PA-276 (low): Gaussian cube の「ボリューム」プレビューが、中身を読まずに作り物の雲と白点を「Slice View」として出す

VolumePreview はヘッダーの数を読むだけで、ボクセルは読まずに、スライダーで動く放射グラデーションの雲と、位置の決まった 20 個の白点を「VOLUME SLICE VIEW」として描いていた。3D LUT の `.cube` にも同じ絵を出した。ヘッダーの解析は `parseInt` の NaN を弾かず、毎回の描画で `console.log` を出していた。

| 何を変えたか | どこ |
| --- | --- |
| 作り物の絵 (雲・白点・箱のワイヤーフレーム)・動かしても何も変わらないスライダー・「Slice View」の札を消し、ヘッダーから分かること (タイトル・コメント・格子・原子の数) だけを出す | `Viewers/Specialized/VolumePreview.tsx` |
| ヘッダーの解析を `parseCubeHeader` に分けた。4 つの数が整数で、格子の軸が 0 でないときだけ受け、符号 (軌道のデータ・単位) は大きさにする。3D LUT は解析の失敗 (既存の「ヘッダーの解析に失敗」) になる | `Viewers/Specialized/cubeHeader.ts` (新規) |
| 色のリテラルが無くなったので、viewerColors のテストの許可リストから VolumePreview を外した | `theme/__tests__/viewerColors.test.ts` |

本当のスライスの表示 (ボクセルを読んで描く) は、計画のとおりこの項目の外。

### 確認

- vitest `Specialized/__tests__/cubeHeader.test.ts` (2 件): 負の原子数・負の軸を含む cube を大きさで読む / 3D LUT と短すぎる本文は null。viewerColors を含むテーマのテストも通る。eslint・tsc (該当ファイル) はエラー 0 件。
- 使われなくなった翻訳のキー (`preview.specialized.slice`・`volumeHint`・`volumeSliceView`) は、翻訳のファイルを別の作業が編集中なので残した。

## PA-292 (low): MIDI のポリフォニー分割で、最後の note-off が End-of-Track の後ろに出て、メタイベントの後のランニングステータスも読み違える

- 分割は、元のトラックの End-of-Track (メタ 0x2f) を音符以外のイベントとして各トラックに写し、時刻で並べてから書き出し、最後にもう 1 つ EOT を足していた。最後の note-off と EOT が同じ tick だと、安定な並べ替えで EOT が先になり、note-off がトラックの終わりの後ろに出た (EOT も 2 つ)。
- 読み込みは、メタイベントと sysex でもランニングステータスを更新していた。テンポの変更の後にステータスを省いた note は、ノート番号を種類とするメタイベントとして読まれた。

| 何を変えたか | どこ |
| --- | --- |
| 書き出しは元の EOT を並べ替えから外し、最後に 1 つだけ、元の EOT の時刻 (最後のイベントより前ならその後) に書く | `utils/midiPolyphonySplitter.ts` |
| ランニングステータスを更新するのはチャンネルのメッセージ (0x80〜0xEF) だけにした | 同上 |

### 確認

- vitest `utils/__tests__/midiPolyphonySplitter.test.ts` (3 件): 2 音が重なり、間にテンポの変更があり、note-off がランニングステータスで、EOT が最後の note-off と同じ tick の SMF を組み立てる。読み込みが note-off を note-off として読む / 分割した 2 トラックを書き出して読み直すと、どちらも EOT が 1 つで最後、時刻 960、note-on と note-off が 1 つずつ (ランニングステータスの版と、ステータスを全部書いた版の両方)。直す前のコードでは 3 件とも落ちることも確かめた。eslint・tsc (該当ファイル) はエラー 0 件。

## PA-221 (high): PSD のクリッピングレイヤーを上下逆の相手に付け、しかも下の層まで塗る

ag-psd の `children` は下から上の順で、クリッピングレイヤーは直下の非クリッピングレイヤーに付く。木は上から作り、最後に見た非クリッピングレイヤー (= 上の層) に付けていたので、一番上のクリッピングレイヤーは相手が無くて消え、残りは 1 つ上のレイヤーに付いた。合成も、合成済みのキャンバス全体に `source-atop` で重ねていたので、付け先が正しくても下の不透明な層まで塗られた。

| 何を変えたか | どこ |
| --- | --- |
| 木は下から作り、クリッピングレイヤーは同じ階層の直下のベースの `clippingLayers` に入れる。下にベースが無いクリッピングレイヤー (他のツールが書くことがある) は普通のレイヤーとして出す | `Viewers/Image/psdComposite.ts` (新規) の `buildPsdLayerTree` |
| ベースとそのクリッピング群を、深さごとに使い回す別のキャンバスで合成し (ベースは不透明度 1、クリップは `source-atop` とそれぞれの不透明度)、それをベースの不透明度で下の層に重ねる。フォルダをベースにしたときはフォルダの中身の合成に付く。ベースが非表示ならクリップも出ない | 同上の `composePsd`、`PsdPreview.tsx` (クリップごとの全面バッファのキャッシュは要らなくなったので消した) |

描画モード (乗算など) は前と同じく扱わない。

### 確認

- vitest `Image/__tests__/layeredImages.test.ts` 6 件 (RGBA の配列だけの偽のキャンバスで合成する): 直下への付け方 (一番上のクリッピングレイヤーも付く) / 下にベースが無いクリッピングは普通のレイヤー (フォルダの中でも) / 赤の背景・画素 1〜2 だけの青のベース・全面の緑のクリップで、緑は 1〜2 だけ、0 と 3 は赤のまま / ベースの不透明度はグループに、クリップの不透明度はクリップに効く / 非表示のベースはクリップごと消え、非表示のクリップは飛ばす / フォルダに付けたクリップ。
- 実画面: ag-psd で書いた PSD (赤の背景、青の円のベース、全面の緑の縞と黄の帯の 2 枚のクリッピング) を、dev の Vite を headless Chrome で開き /api/* を CDP で模擬して表示した。縞と帯は円の中だけに出て、円の外の赤は塗られず、一番上の帯も描かれた (キャンバスの画素を読んで確かめた)。
- eslint・tsc (該当ファイル) 0 件。

## 共通部品 (v2: 件数と展開の上限)

| 何を作ったか | どこ |
| --- | --- |
| `boundedCount(value, available, hardMax)`: ファイルに書かれた数を、実際にデータが入る数 (行に残った語・残りの行・残りのバイト ÷ 1 件の大きさ) とビューアの上限の小さい方に切る。NaN・負・無限の値は 0。`available` と `hardMax` の Infinity は「その種類の上限なし」 | `Viewers/Common/parseLimits.ts` (新規) |
| `ExpansionBudget(maxVisits, maxDepth)`: 参照の展開の予算。`take(n)` は展開の回数を数え、上限を超えたら拒み、以後ずっと `exhausted` のまま (ファイルの数で回るループが次の確認で止まれる)。`enter(key, fn)` は 1 回を数えて `key` を祖先のスタックに積んで `fn` を走らせる。祖先にある `key` (循環) は `cyclic`、深さの上限はその枝だけを落として `tooDeep`。一度でも訪れた集合ではなく祖先のスタックなので、同じ部品の 2 回目の参照は通る | 同上 |

## PA-218 (medium): バイナリ plist の trailer の個数を信じて、数十バイトのファイルでタブが固まる

parseBinaryPlist は trailer の numObjects (u64) をそのままオフセットの表を作るループの回数にし、範囲外の読み出しは NaN になるだけで止まらなかった。オブジェクトの参照にも循環の確認と個数の上限が無く、「次の配列を 2 回並べた配列」を 40 段重ねると、数百バイトで 2^40 個のノードを作ろうとした (直す前のコードでは 10 秒で終わらなかった)。

| 何を変えたか | どこ |
| --- | --- |
| バイナリの解析を `binaryPlist.ts` に出した。trailer の整数の大きさ (1〜8)、オフセットの表がヘッダと trailer の間に収まること、トップのオブジェクトが表にあることを確かめ、外れたら「Corrupt binary plist: …」で断る | `Viewers/Code/binaryPlist.ts` (新規)、`PlistPreview.tsx` |
| 配列・集合・辞書・文字列の長さは、表の手前までに入る参照・文字の数に `boundedCount` で切る。辞書は長さが入りきらなければ `(bad reference)`。オブジェクトの位置が表の外なら `(bad reference)` | 同上 |
| 参照は `ExpansionBudget` (20 万ノード・深さ 64) の `enter` で展開する。祖先への参照は `(cycle)`、予算を使い切ったら `(truncated)` を置いて残りを飛ばす。兄弟で同じ子を共有するのは循環ではないので、そのまま両方に出る | 同上 |

### 確認

- vitest `Common/__tests__/parseLimits.test.ts` 11 件: 切り方 / 兄弟での同じ key は通り、祖先の key は `cyclic` / 1 段 2 参照 × 30 段が 1 万回で止まり 1 秒未満 / 拒んだ後は小さい charge も拒む / NaN・Infinity の charge / 深すぎる枝だけを落とす / 例外でスタックが戻る。
- vitest `Code/__tests__/binaryPlist.test.ts` 7 件: 小さな辞書 / numObjects = 2^53 を 100 ms 未満で断る / trailer の不正 4 通り / 自分を含む配列が `(cycle)` / 共有の子が 2 回出る / 40 段の倍々の DAG が 5 秒未満で `(truncated)` を含み、ノード数が上限以内 / 長さ 0x7fffffff で参照の無い配列が空。直す前の parseBinaryPlist を node で走らせると、40 段の DAG は 10 秒で終わらなかった (2^53 の方は 2 秒で配列の長さの RangeError)。
- 実画面: dev の Vite を headless Chrome で開き、/api/* を CDP で模擬して、plistlib で作った普通のバイナリ plist (木が出る)・numObjects = 2^53 のもの (「Corrupt binary plist: the offset table does not fit in the file」)・40 段の DAG (木の途中に `(truncated)`、すぐに開く) を開いた。
- eslint・tsc (該当ファイル) 0 件。

## PA-265 (low)・PA-266 (low): 音声と歌声のプレビューが止まっていても毎フレーム描き、歌声の読み込みの失敗が見えない

- PA-265: 音声のプレビュー (AudioAnalysisPlayer) の可視化とメーター、歌声のプレビュー (VocaloidPreview) のピアノロールは、requestAnimationFrame のループを無条件に回し、一時停止中も開いている間ずっと毎フレーム描いていた。
- PA-266: 歌声のプレビューは、ファイルの読み込みや解析、合成エンジン (world.js) の読み込みに失敗しても、コンソールに出すだけで空のプレイヤーを出した。world.js の読み込みは script タグと 50 ms ごとのグローバルの確認で、一度失敗するとタグが残り、次のプレビューからは永久にスピナーのまま確認が続いた (アンマウントしても止まらなかった)。

| 何を変えたか | どこ |
| --- | --- |
| 可視化のループは、再生中と、止まってからメーターが下限 (-60 dB) に落ちるまで (ピークの保持と減衰で数秒) だけ回す。可視化の種類とレイアウト (メーターの大きさが変わる) の変化で描き直す | `Viewers/Audio/AudioAnalysisPlayer.tsx` |
| ピアノロールは、表示に効く state (再生中は `currentTime` が動く、音符の色は `synthesisProgress`)・スクロール・大きさの変化のときだけ、1 フレームにまとめて描く | `Viewers/Audio/VocaloidPreview.tsx` |
| world.js の読み込みをページで 1 本の Promise にした。失敗は待っている全員に届き、残ったタグを消して忘れるので、次のプレビューが読み直す。ポーリングは無くした | `lib/webutau/WorldSynth.ts` |
| 読み込みの失敗を 2 つに分けて出す: ファイルが読めない・解析できないときはエラーの画面、合成エンジンが読めないときは音符を出したまま、バーに「音を出さずにノートだけを表示」と出して再生ボタンを止める。アンマウントの後は state を書かない | `Viewers/Audio/VocaloidPreview.tsx`、`locales/{en,ja}/translation.json` |

同じコミットで、PA-276 で使われなくなった翻訳のキー (`preview.specialized.slice`・`volumeHint`・`volumeSliceView`) を消し、PA-273 で変わった xschem の注記 (`preview.ic.missingSymbolsNote`) を「回路図からのパスにも同じフォルダにも無い」に直した (どちらもそのときは翻訳のファイルを別の作業が編集中だった)。

### 確認

- 実機のフロント (dev の Vite が配る本物のモジュール) を headless Chrome の空のページに直接マウントし、`/api/*` は CDP で答えて (GET だけ、GET 以外は 0 件)、requestAnimationFrame の呼び出しを数えた:
  - 音声 (3 秒の WAV): 再生前の 3 秒で 0 回、再生中は 1 秒で 60 回、止めて 7 秒後からの 3 秒で 0 回。
  - 歌声 (手で書いた 3 音の UST): world.js を 404 にすると、バーに合成エンジンのエラーが出て再生ボタンが disabled、script タグは残らない。アンマウントして world.js を戻して開き直すと、world.js をもう一度取りに行き (2 回目の要求)、エラー無しで読み込みが終わる。読み込んだ後、止まったままの 3 秒で 0 回、スクロールのイベント 2 回で 1 回だけ描く。
- eslint (エラー 0 件)・tsc (該当ファイル)、翻訳のキーのテストとテーマのテスト (137 件) が通る。

## PA-219 (medium): Netpbm (.pbm/.pgm/.ppm) と XBM のプレビューが、画像を描かずに空の 300×150 のキャンバスを出す

両ビューアとも、取得と解析が終わったその場で `canvasRef.current` に描き、その後で `setLoading(false)` していた。loading の間はコンポーネントが StatusPane を返しているので `<canvas>` はまだ無く、`canvasRef.current` は null で、描画も初期のズーム合わせも何もしなかった。

| 何を変えたか | どこ |
| --- | --- |
| 解析した画像 (Netpbm は作業用のキャンバス、XBM は `ImageData`) を state に置き、描画と初期のズーム合わせは、canvas がマウントされた後の effect (`[decoded, loading]`) でする。XBM の `ImageData` は解析の側で作るので、大きさが不正なら今までどおりエラーの表示になる | `Viewers/Image/NetpbmPreview.tsx`、`XbmPreview.tsx` |
| ファイルを切り替えたときに前の取得の結果で上書きしないよう、取得に `cancelled` を付けた | 同上 |

### 確認

- 実画面: dev の Vite を headless Chrome で開き、/api/* を CDP で模擬して、64×48 の P6 (グラデーション)・16×16 の P1 (市松)・16×16 の XBM (×印) を開いた。canvas の大きさはどれも画像の大きさになり、画素を読むと P6 の (10,10) は (40,50,128)、P1 は白と黒、XBM は対角線が不透明の黒でそれ以外が透明だった。
- eslint (該当ファイル、既存の `any` の警告だけ)・tsc 0 件。

## PA-220 (medium): XPM のヘッダの色数をそのままループの回数にして、数十バイトのファイルでタブが止まる

parseXpm はヘッダの ncolors を parseInt したまま `for (i = 1; i <= ncolors; i++)` の上限にし、無い行は `continue` で飛ばすだけだったので、`ncolors = 999999999999999999` は事実上終わらなかった。高さも同じで、行が足りないと `break` で抜けるため、描画の側が `pixels[y][x]` で undefined を読んで落ちた。

| 何を変えたか | どこ |
| --- | --- |
| 解析を `xpmParse.ts` に出した。色数は「ヘッダの後の文字列の数」、高さは「色の後の文字列の数」、幅は「いちばん長い画素の行 ÷ cpp」に `boundedCount` で切る (高さと幅は 32767 まで)。cpp は 1〜16 でなければ断る。幅か高さが 0 なら「No pixel data」で断る (描画の `createImageData(0, …)` が effect の中で投げていた) | `Viewers/Image/xpmParse.ts` (新規)、`XpmPreview.tsx` |
| 短い行・空の行は透明の画素で埋めて場所を残すので、画素の行はいつも高さの数だけある | 同上 |

### 確認

- vitest `Image/__tests__/xpmParse.test.ts` 4 件: 小さな画像 / ncolors = 999999999999999999 を 100 ms 未満で断る / 幅と高さ 999999999 が実際の 3×2 になり、短い行は透明で埋まる / cpp = 0 を断る。
- 実画面: dev の Vite を headless Chrome で開き、/api/* を CDP で模擬して、8×8 の XPM (canvas が 8×8、(3,1) が #ffcc00) と ncolors = 999999999999999999 の XPM (すぐに「Invalid XPM format: No pixel data」) を開いた。
- eslint (該当ファイル、既存の `any` の警告だけ)・tsc 0 件。

## PA-267 (low): XCF でファイル上は非表示のレイヤーを、目のアイコンで表示にしても描かれない

プレビューは UI で表示にしたレイヤーの番号を xcfreader の `createImage(image, indices)` に渡していたが、ライブラリは番号で絞ったあと、各レイヤーの `makeImage` でファイルの VISIBLE の値をもう一度見て、切ってあれば何も描かなかった。

| 何を変えたか | どこ |
| --- | --- |
| `renderXcfLayers(parser, indices)`: 渡した番号のレイヤーのうちファイル上で非表示のものは、呼び出しの間だけインスタンスに `isVisible: true` を被せ (プロトタイプの getter を隠す)、終わったら消してファイルの値に戻す | `Viewers/Image/xcfRender.ts` (新規)、`XcfPreview.tsx` |

### 確認

- vitest `Image/__tests__/layeredImages.test.ts` (PA-221 と同じファイル) に 2 件: 手で書いた 8×8 の XCF (青の背景と、非表示で保存した赤の 4×4) で、両方の番号を渡すと (3,3) が赤になり、呼んだ後のレイヤーの `isVisible` は false に戻る / UI で外したレイヤーはファイルの値にかかわらず描かない。直す前の `createImage` に同じ番号を渡すと (3,3) は青のままだった (node で確かめた)。fixture は `Image/__tests__/fixtures/hidden-layer.xcf` (329 バイト、RLE のタイル)。
- 実画面: 同じ XCF を dev の Vite + /api/* の CDP 模擬で開き、`hidden-red` の目を押すと、キャンバスの (3,3) が青から赤になった。
- eslint・tsc (該当ファイル) 0 件 (XcfPreview の `any` の警告 3 件は前から)。

## PA-223 (medium)・PA-224 (medium)・PA-226 (medium)・PA-225 (medium): KiCad・xschem・GDS のパーサがファイルに書かれた数をそのまま回す

- PA-223: KiCad 旧形式のシンボルライブラリ (.lib) の `P <cnt> …` と `B <cnt> …` は、cnt を行の語数と照らさずに for の回数にし、足りない座標は NaN として積んだ。20 バイトの 1 行で数秒固まり、描画のたびにまた固まった。
- PA-224: シンボルのユニット数は、旧形式では DEF 行の unit_count、S 式では子シンボル名 `_<n>_<m>` の n の最大で、どちらも上限が無かった。サイドパネルのユニットの切替ボタンを `Array.from({ length: units })` で作るので、ライブラリを開いただけで OOM になった。
- PA-226: xschem の `P <layer> <nv> …` も nv をトークン数と照らさず、欠けた座標を 0 として積み続けた (直す前のコードは配列の長さの上限の RangeError まで回った)。
- PA-225: GDS の平坦化の打ち切りは出力の図形数と深さ 24 だけで、訪問の数を数えなかった。AREF の cols × rows (最大 32767 × 32767) を二重に回し、参照先が図形を持たない (空のセル・ファイルに無いセル) と出力が増えないので、打ち切りが一度も効かなかった (直す前のコードは 232 バイトのファイルで 15 秒たっても終わらなかった)。

| 何を変えたか | どこ |
| --- | --- |
| `P` / `B` の点数を、行にある座標の組の数と 10 万に `boundedCount` で切る (`legacyPoints`)。塗りの位置も切った点数から数える | `Viewers/Specialized/ic/kicadSym.ts` |
| ユニット数を、書かれた数・図形とピンが実際に属する最大のユニット・256 (`MAX_SYMBOL_UNITS`) の小さい方にする (`clampUnits`、旧形式と S 式の両方の最後)。自分の図形もピンも無いユニットはユニット 1 と同じ絵なので、数えなくても見え方は変わらない | 同上 |
| xschem の `P` の頂点数を、行にある座標の組 (末尾の `{…}` を除く) と 10 万に `boundedCount` で切る | `Viewers/Specialized/ic/xschemParser.ts` |
| `flattenGDS` を `ExpansionBudget` (500 万・深さ 25) で回す。セルの実体化は `enter` (祖先のスタックが前の `stack` の代わり)、見た要素は 1 つずつ `take` する。図形を持たないセル (再帰的に、メモ付きで判定) への参照は展開する前に飛ばすので、空のセルの巨大な AREF は 1 回の判定で済む。AREF の二重ループは予算か図形の上限に達したら止まる | `Viewers/Specialized/ic/gdsParser.ts` |
| `flattenGDS` は `{ shapes, truncated }` を返す。打ち切ったときは、レイアウトの下の表示に 3D と同じ「図形が多いため一部のみ描画しています」(`preview.ic.clipped`) を出す | 同上、`Viewers/Specialized/IcLayoutPreview.tsx` |

### 確認

- vitest `ic/__tests__/limits.test.ts` 12 件: `P 999999999` と `B 999999999` が行にある点だけになり NaN が無い / 普通の `P` と塗り / DEF の unit_count 999999999 がピンの 2 に / 子シンボル `X_999999999_1` が 256 に / xschem の `P 4 999999999 0 0 10 10 {}` が 4 つの座標 / 閉じた多角形はそのまま / GDS: 空のセルと無いセルへの 32767 × 32767 の AREF が 1 図形で即座に終わり truncated でない / 図形を持つセルへの 32767 × 32767 の AREF が 40 万で止まり truncated / 1 段 2 参照 × 20 段 (各段に空のセルへの参照 200) が作業の予算で止まり、図形は上限より少ない / 兄弟から 2 回置いたセルは 2 回描き、自分を置くセルは 1 回だけ。ic のテスト全体 114 件が通る。
- 実画面: dev の Vite を headless Chrome で開き、/api/* を CDP で模擬した。`Bomb_999999999_1` を持つ .kicad_sym はユニットのボタンが 256 個 (ユニット数 256)、unit_count 999999999 と `P 999999999` を持つ旧形式の .lib はボタン 2 個ですぐに描けた。空のセルの AREF の GDS は「図形 1」ですぐに開き、図形を持つセルの 32767 × 32767 の AREF は「図形 400000」と「図形が多いため一部のみ描画しています」が出た。
- eslint・tsc (該当ファイル) 0 件。

## PA-187 (medium): PDB の CONECT を、開いた時点で全モデルについて全 CONECT 行で解決する

parsePdb は最後に、空でない全モデルについて `buildConect(m.atoms, conect)` を呼んでいた。1 回ごとにそのモデルの serial の表を作ってファイル全体の CONECT 行を走査するので、仕事量はモデル数 × CONECT 行数になり、2 原子 × 5 000 モデルと 50 000 行の 1.7 MB で 11 秒かかった。モデルの中に書かれた CONECT も全モデルに当てていたので、モデルごとに CONECT を書く writer のファイルでは、同じ組がモデルの数だけ数えられて二重・三重結合になった。

| 何を変えたか | どこ |
| --- | --- |
| CONECT はモデルの中 (MODEL〜ENDMDL) で読んだものをそのモデルに、モデルの外 (最後の ENDMDL の後など、PDB の標準の置き場所) のものを全モデルに振り分ける | `Viewers/Specialized/molecule/pdb.ts` |
| CONECT のあるモデルは SDF の記録と同じく `load` にし、表示するモデルの分だけ解決する | 同上 |

### 確認

- vitest `molecule/__tests__/limits.test.ts` (段 17 の分子の上限のテストを置く新しいファイル) に 3 件: 調査の形 (5 000 モデル・50 000 行) の解析が 1.5 秒未満 (直す前は 11 秒)、表示したモデルだけが解決され、他のモデルの `mol` はまだ無い / モデルの中の CONECT はそのモデルだけ (前は各モデルで二重結合) / 最後のモデルの後の CONECT は全モデルに付く。既存の `molecule.test.ts` 26 件も通る。
- eslint・tsc (該当ファイル) 0 件。

## PA-230 (medium): DXF の INSERT を毎回その場で再帰して展開し、3.6 KB のファイルでタブが固まる

drawEntity は INSERT に出会うと `block.entities.forEach(drawEntity)` でブロックをその場で再帰して描いた。深さ・展開数の上限も、自分を含むブロックの検出も無く、パンやズームのたびに全部をやり直した。1 つのブロックが次のブロックを 2 回参照する入れ子を 30 段重ねると 2^30 回の描画になった。

| 何を変えたか | どこ |
| --- | --- |
| エンティティの走査を `walkDxfEntities` に出した。INSERT は `ExpansionBudget` (展開したエンティティ 50 万・深さ 32) の `enter` で展開するので、祖先にあるブロックは展開せず、深すぎる枝は落とし、展開したエンティティは 1 つずつ数える。最上位のエンティティは数えない (大きな平らな図面は切らない) | `Viewers/Specialized/dxfWalk.ts` (新規) |
| 描画は INSERT の変換 (位置・回転・倍率・基点) だけを持ち、中身は walker の `expand` で描く。読み込んだときに 1 回だけ空の描画で walker を回し、上限で切れたら左上の表示に「ブロックの参照が多すぎるため一部のみ描画しています」を出す (`preview.dxf.blocksLimited` を足した) | `Viewers/Specialized/DxfPreview.tsx`、`locales/{ja,en}/translation.json` |

### 確認

- vitest `Viewers/__tests__/dxfWalk.test.ts` 6 件: 同じブロックを 2 つの INSERT から置くと 2 回描く / 1 段 2 参照 × 30 段が 2 秒未満で上限以内に止まり truncated / 別のブロックを通じた自己参照は 1 周だけ / 2 万段の鎖が深さの上限で止まる (呼び出しのスタックで落ちない) / 最上位のエンティティは予算に数えない / dxf-parser が作った入れ子のブロックを walker で 2 本描く。翻訳のキーのテストも通る。
- 実画面: dev の Vite を headless Chrome で開き、/api/* を CDP で模擬して、正方形のブロックを 3 回置いた DXF (3 つの正方形と線が出る) と、30 段の倍々のブロックを持つ 3.6 KB の DXF (5 秒以内に開き、ページは応答し、警告が出る) を開いた。
- eslint・tsc (該当ファイル) 0 件。

## PA-205 (medium): FITS の NAXISn が巨大な (途中で切れた) 画像で、strideFor の 1 ずつ増やすループが固まる

parseFits は NAXISn を上限なしで受け取り (dataBytes が有限なら通す)、データが足りなければ truncated の画像として残した。strideFor は表示の予算に収まる間引きを `s++` で探したので、10^15 × 10^15 と書いたヘッダーでは約 2.4 × 10^11 回まわった。

| 何を変えたか | どこ |
| --- | --- |
| strideFor は、間引きを増やすと画素数が減ることを使い、[1, 長い辺] の二分探索で最小の間引きを探す (50 回ほど)。結果は前の数え上げと同じ | `Viewers/Specialized/fits/fitsImage.ts` |
| NAXISn が `MAX_AXIS` (2^31 − 1) を超えるか、データの大きさが安全な整数でない画像の HDU は、ヘッダーだけの `unknown` にする (画像としては開かない) | `Viewers/Specialized/fits/fitsParser.ts` |

### 確認

- vitest `fits/__tests__/fits.test.ts` に 3 件: 10^15 × 10^15 の間引きが 50 ms 未満で、予算に収まる最小の値 / 5 通りの大きさで前の数え上げと同じ値 / NAXIS1 = 10^12 の途中で切れたヘッダーは `unknown`。既存の 32 件も通る。
- eslint・tsc (該当ファイル) 0 件。

## 共通部品 (v1: 目盛りと浮動小数のループ)

| 何を作ったか | どこ |
| --- | --- |
| `tickValues(lo, hi, step, maxTicks)`: [lo, hi] の step の倍数を `first + i * step` のインデックスで数えて返す。数は `MAX_TICKS` (1000) で打ち切り、`first + step === first` (刻みがその値の浮動小数の間隔より細かい) なら目盛り 1 つだけにする。範囲か刻みが有限でなければ空 | `Viewers/Common/ticks.ts` (新規) |
| `niceStep(raw, 'up' \| 'nearest')` と `niceTicks(lo, hi, count, rounding)`: 1-2-5 の刻みと、その目盛りと刻み。Touchstone の丸め (以上で最小) と Vensim の丸め (最も近い) の両方を持つ | 同上 |
| テスト用の `countingContext()`: 何も描かずに呼び出しを名前ごとに数える 2D context。描画関数が返ることと、描いた量を確かめる | `Viewers/Common/__tests__/fakeCanvas.ts` (新規) |

## PA-206 (medium): Touchstone の軸の値域が数 ulp しかないと、niceTicks の `v += step` が進まずタブが固まる

niceTicks は `for (v = ceil(lo/step)*step; v <= hi + ε; v += step) out.push(v)` で目盛りを作っていた。刻みが v の ulp の半分より小さいと v が変わらず、終わらないまま配列を伸ばし続けた。x 軸は周波数の最小・最大をそのまま渡すので、2 点の周波数が 1 ulp 違うだけのファイル、y 軸は幅 1e-12 未満しか広げないので、dB が 6000 付近で 2 ulp 違うファイルで起きた。

| 何を変えたか | どこ |
| --- | --- |
| 自前の niceTicks を消し、共通の `niceTicks(...).ticks` (丸めは前と同じ `'up'`) を使う | `Viewers/Specialized/touchstone/plot.ts` |

### 確認

- vitest `Common/__tests__/ticks.test.ts` 7 件: 倍数と 0 への吸着 / 刻みと範囲が不正なら空 / 1e16 に 0.5、6000 に 1e-13 のように刻みが間隔より細かいと 1 つ / 数の打ち切り / 2 つの丸め方 / `niceTicks(0, 10, 5)` が前の Touchstone と同じ `[0, 2, …, 10]` / 5 つの大きさで幅 3 ulp の範囲が 20 ms 未満で返る。
- vitest `touchstone/__tests__/touchstone.test.ts` に 1 件: 1e9 Hz の 2 点が 2 ulp 違い、dB が 6000 で 2 ulp 違う系列を `drawXYPlot` で描いて 1 秒未満で返り、文字の描画が 100 回未満 (前は x 軸の目盛りの配列が伸び続けた)。既存の 25 件も通る (前の niceTicks の値の確認は ticks.test.ts へ移した)。
- eslint・tsc (該当ファイル) 0 件。

## PA-236 (medium): 3MF の組立で同じ部品を 2 つのコンポーネントから使うと、2 つ目以降が描かれない

resolveObject は循環よけの `visited` を再帰全体で共有し、兄弟の枝をまたいでも消さなかった (祖先の経路ではなく「一度でも訪れた」集合)。3MF は同じ objectid を別の transform で何度も参照すること (同じ部品の繰り返し) を認めているので、2 回目の参照は null になって黙って消えた。visited を祖先のスタックに変えるだけだと、1 段 2 参照 × 30 段で 2^30 個の複製になる。

| 何を変えたか | どこ |
| --- | --- |
| 組立を `assemble3mf` に出した。オブジェクトは `ExpansionBudget` (5 万ノード・深さ 32) の `enter` で 1 回だけ組み、結果をメモする (祖先への参照は組まない)。最初の使用はその木そのもの、2 回目からは `clone()` (geometry と material は共有) で、複製はその大きさの分だけ予算から引く。transform は入れ物の Group に付け、組んだ木は単位行列のまま複製に使う | `Viewers/Specialized/threeMfAssembly.ts` (新規) |
| `parse3mfTransform` もそこへ移した。ThreeDPreview は、組み立て以外 (XML の読み取り・メッシュと色・Bambu の色) を今のまま持ち、予算で切れたときは左下の情報に「部品の参照が多すぎるため一部を省いています」を出す (`preview.specialized.assemblyLimited` を足した) | `Viewers/Specialized/ThreeDPreview.tsx`、`locales/{ja,en}/translation.json` |

### 確認

- vitest `Viewers/__tests__/threeMfAssembly.test.ts` 5 件: 1 つの組立が同じボルトを x = 0 と 10 に使うと 2 つとも出て、geometry は同じもの / 3 回 × 2 か所で使ってもメッシュを組むのは 1 回ずつ / 1 段 2 参照 × 30 段が 5 秒未満 (実際は 0.3 秒) で truncated、ノード数は上限程度、メッシュは 1000 個より多く描く / 互いを含む 2 つは両方 1 回ずつ描いて `cyclic` / 無いオブジェクトへの参照は飛ばす。翻訳のキーのテストも通る。
- 実画面: dev の Vite を headless Chrome で開き、/api/* を CDP で模擬して、立方体を 3 か所に置く組立の 3MF (直す前は 1 個) を開くと立方体が 3 個 (24 vertices)、30 段の倍々の組立の 3MF は立方体 8192 個と警告を出し、ページは応答した (swiftshader では 8192 個の描画が遅く、スクリーンショットは時間切れ)。
- eslint (該当ファイル、既存の `any` の警告だけ)・tsc 0 件。

## PA-229 (medium): Vensim のグラフの目盛り niceTicks が前進を確かめず、値の幅が浮動小数の刻みほどだと固まる

niceTicks は `for (x = ceil(lo/st)*st; x <= hi; x += st) out.push(x)` で目盛りを積んでいた。lo と hi が大きく (例 1e16) 幅が数 ulp しかないと、刻みが ulp の半分未満になって x が進まず、グラフを描くたびに固まり、配列の長さの例外で落ちた。

| 何を変えたか | どこ |
| --- | --- |
| niceTicks は共通の `niceTicks(lo, hi, n, 'nearest')` (丸めは前と同じ、最も近い 1-2-5) の薄い包みにした。呼び手 (グラフの x・y 軸と、パラメータのスライダーの刻み) はそのまま | `Viewers/Specialized/vensim/vensimDraw.ts` |

### 確認

- vitest `vensim/__tests__/vensimDraw.test.ts` (新規) 2 件: 丸めが前と同じ (0〜100 を 4 つで 20 刻み、0〜1 を 100 で 0.01) / 時刻と値が 1e16 から 2 ずつしか動かない系列を `drawPanels` で描いて 1 秒未満で返り、文字の描画が 100 回未満 (前は `x += 0.5` が 1e16 で進まなかった)。
- eslint・tsc (該当ファイル) 0 件。

## PA-235 (medium): VCD の時刻が 1.1e15 tick を超えると、ルーラーとグリッドのループが進まずタブが固まる

drawWaves は縦のグリッド・ルーラー・副目盛りを `for (let t = first; t <= tEnd; t += step)` で回していた。step は `niceStep(90 / k)` で、k は 400 px/tick まで上がるので step は 0.5、副目盛りは 0.1 まで細かくなる。時刻が 1.1e15 を超えると 0.1 が ulp の半分を下回り、t が進まなかった。

| 何を変えたか | どこ |
| --- | --- |
| 3 つのループを共通の `tickValues(t0, tEnd, step)` (インデックスで数え、上限と前進の確認つき) で回す。主目盛りの一覧はグリッドとルーラーで共有する | `Viewers/Specialized/vcd/vcdDraw.ts` |

### 確認

- vitest `vcd/__tests__/vcd.test.ts` に 2 件: t0 = 1.2e15・k = 400 で `drawWaves` が 1 秒未満で返り、線は 1000 本未満 (前は副目盛りの `t += 0.1` が進まなかった) / 普通の表示 (0〜900、k = 1) では主目盛り 10 本 (ラベル 10 個)・副目盛り 46 本で、前と同じ数を描く。既存の 25 件も通る。
- eslint・tsc (該当ファイル) 0 件。

## 共通部品 (v2: 外部のパーサに渡す前の検査 — Gerber)

| 何を作ったか | どこ |
| --- | --- |
| `stepRepeatFits(text, budget)`: Gerber の `%SRX<x>Y<y>` の x × y を、レイヤーごとの `ExpansionBudget` (2 万) で数える。gerber-parser と同じく印字できる ASCII 以外を捨ててから探す (改行で割った数字も数える)。パーサが読まない所の `%SR` も数えるので、多く見積もる側にしか外れない | `Viewers/Specialized/gerber/gerberStack.ts` |

## PA-227 (medium): Gerber の %SR の回数に上限が無く、メインスレッドで同期に展開されてタブが固まる

GerberViewer は zip の各レイヤーをそのまま pcbStackup() に渡していた。gerber-plotter は `%SRX<x>Y<y>I..J..*%` を受けると x × y 個のオフセットの配列を二重ループで作り、gerber-to-svg はその 1 つずつに `<use>` を積む。どれも同期でメインスレッドを占めるので、30 秒のタイムアウトは割り込めなかった。

| 何を変えたか | どこ |
| --- | --- |
| 取得したレイヤーを、パーサに渡す前に `stepRepeatFits` で確かめ、超えるレイヤーは入力から除く | `Viewers/Specialized/GerberViewer.tsx` |
| 除いたレイヤーは、サイドパネルに「ステップ&リピートの繰り返しが多すぎるため描いていないレイヤー: <名前>」と名前で出す (`preview.gerberTooManyRepeats` を足した)。全部のレイヤーが除かれたときは、同じ文言をエラーとして出す | 同上、`locales/{ja,en}/translation.json` |

### 確認

- vitest `gerber/__tests__/gerberStack.test.ts` に 6 件: 10 × 10 と SR 無しは通る / `%SRX99999Y99999` を 50 ms 未満で断る / 100 × 100 を 3 つ持つレイヤーは合計で断り、1 つなら通す / 改行で割った `X999\n99` を 99999 と読む / 400 桁の数を断る / gerber-to-svg に `%SRX2Y3` を渡すとブロックの `<use>` がちょうど 6 個 (数え方がライブラリと合う)。gerber のテスト 35 件が通る。翻訳のキーのテストも通る。
- 実画面: dev の Vite を headless Chrome で開き、/api/* を CDP で模擬して、外形・表の銅とレジスト・裏の銅 (`%SRX3Y2`)・シルク (`%SRX99999Y99999`) を持つ基板の zip を開いた。基板はすぐに描かれ、サイドパネルに「… board.GTO」が出た。
- eslint (該当ファイル、既存の `any` の警告だけ)・tsc 0 件。

## PA-176 (medium)・PA-247 (medium): TSX / JSX のプレビューが、import のあるファイルでも無いファイルでも動かなかった

- PA-176: プレビューは sandbox (allow-same-origin 無し) の srcDoc の iframe で動き、import map で /libs/tsx-preview/*.js を type=module で読む。opaque origin からの module script の取得は必ず CORS なので、応答に Access-Control-Allow-Origin が無いと失敗した。本番の Caddy も dev の Vite も付けていなかった。
- PA-247: sucrase を `typescript`・`jsx` の 2 つだけで呼んでいたので、import / export がそのまま残り、それを module script の中の try ブロックに埋め込んでいた。import のあるファイル (React を使うファイルはほぼ全部) は構文エラーになり、module script ごと走らず、8 秒後に「ランタイムを読み込めませんでした」と誤って出た。

| 何を変えたか | どこ |
| --- | --- |
| /libs/tsx-preview/* にだけ `Access-Control-Allow-Origin: *` を付ける (Caddy に 1 行、Vite のミドルウェアに 1 行) | `async-setup.sh` (`write_caddyfile`)、`apps/frontend-web/vite.config.ts` |
| 変換を `compileTsxPreview` (tsxPreviewModule.ts) に移し、`imports` を足した。出力は `require()` と `exports.x =` になる。`</script` はエスケープする | `Viewers/Code/tsxPreviewModule.ts` |
| フレームの module script は、ランタイムを名前空間で import し、`TSX_PREVIEW_PRELUDE` が `module`・`exports`・`require` を置く。`require` は import map にある 3 つ (react・react-dom/client・lucide-react) だけを `__esModule` 付きで渡し、ほかを import したファイルには、使える名前を挙げたエラーを出す。描く部品は default export、`export =`、トップレベルの `App` の順に探す | 同上、`Viewers/Code/TextEditor.tsx` |

Caddy の行は次のセットアップから効く。dev は Vite が付けるので、今もう効いている (vite.config.ts を変えると Vite は自分で読み直す。dev の `/libs/tsx-preview/react.js` の応答に Access-Control-Allow-Origin: * が付くのを見た)。

### 確認

- vitest (tsxPreviewModule.test.ts、6 件): import / export が残らない / 前の 2 つだけの変換の出力は構文エラーになる (直す前の不具合) / React の default import・フック・アイコンの named import を使うファイルが default export を描く / export の無いトップレベルの `App` も見つける / 他のモジュールを import すると使える名前を挙げて止まる / `</script>` を含む文字列が変わらずに通る。eslint・tsc (直したファイル) は 0 件。
- ヘッドレス Chrome (実時間。CDP で読む): TextEditor.tsx の srcDoc のテンプレートをソースから取り出してそのまま評価し、sandbox の iframe で開いた。ランタイムは dev (Vite 経由、ヘッダ付き) と、ローカルの写し (ヘッダ無し・付き) の 3 通り。新しい変換 + ヘッダ付きは部品を描く (「answer 42」)。前の変換はヘッダ付きでも「ランタイムを読み込めませんでした」(PA-247)。新しい変換でもヘッダ無しのランタイムでは同じ表示 (PA-176)。
- 生成した Caddyfile を捨てる caddy (2.11.4) で動かし、dist の /libs/tsx-preview/react.js に Access-Control-Allow-Origin: * が付き、ほかのパスには付かないことを見た。rag-system-dev の caddy 2.6.2 で `caddy validate` (本番・dev): Valid。

## PA-207 (medium): Touchstone の [Number of Ports] に上限がなく、n³ の変換と n² 個のボタンでメインスレッドが止まる

拡張子からのポート数は 1〜64 に絞っていたが、v2 の `[Number of Ports]` は `n > 0` しか見なかった。値の総数の上限 (1600 万) は点数を削るだけで、1 点あたりの Z/Y→S 変換 (O(n³)) とペアのボタン (n² 個) は n のまま。変換の前に `new Grow(1024 * 2 * n²)` が 1 点しか無いファイルでも 2048·n² 個の Float64 を確保した (n = 300 で約 1.5 GB)。

| 何を変えたか | どこ |
| --- | --- |
| `MAX_PORTS` (64、拡張子の形の上限と同じ) を置き、`[Number of Ports]` がそれを超えたら `TOO_MANY_PORTS:<n>` で断る。画面は「ポート数 n は多すぎて表示できません (上限は 64 ポート)」 | `Viewers/Specialized/touchstone/parser.ts`、`TouchstonePreview.tsx`、`locales/{ja,en}/translation.json` (`preview.touchstone.tooManyPorts`) |
| 周波数と値の Grow の初期容量を、ファイルにある値の数から見積もった点数 (上限の点数以下) にする | `Viewers/Specialized/touchstone/parser.ts` |

### 確認

- vitest `touchstone/__tests__/touchstone.test.ts` に 2 件: `[Number of Ports] 300` のファイルは 1 秒未満で `TOO_MANY_PORTS:300` になり、`.s65p` は拡張子からも数えない / 64 ポート・1 点のファイルは読める。既存の 26 件と、i18n のキーの検査 (`translationKeys.test.ts`) も通る。
- eslint・tsc (該当ファイル) 0 件。

## 共通部品 (v2: 外部のパーサに渡す前の検査 — 3DS)

| 何を作ったか | どこ |
| --- | --- |
| `checkTdsChunkTree(buffer)`: three (r183) の TDSLoader が `while (next)` で回すチャンク (主チャンク・MDATA・NAMED_OBJECT (名前の後)・N_TRI_OBJECT・FACE_ARRAY (面の後)・MAT_ENTRY・テクスチャのマップ) だけを同じ順にたどり、大きさが 6 未満のチャンクがあれば `Corrupt 3DS file: …` で断る。どの一歩も 6 バイト以上進み、入れ子の深さは形式で決まっているので、ファイルの長さに比例する | `Viewers/Specialized/tdsChunkTree.ts` (新規) |

## PA-237 (medium): 大きさ 0 のサブチャンクを含む .3ds で、TDSLoader がメインスレッドで止まらなくなる

ThreeDPreview は .3ds を three の TDSLoader にそのまま渡していた。TDSLoader の `readChunk()` は `position += next.size` で進むだけなので、大きさの欄が 0 のサブチャンクに当たると位置が進まず、`while (next)` が同じチャンクを読み続けた (大きさ 1〜5 は自分のヘッダを次のチャンクとして読みながら 1 バイトずつ進む)。20 バイトのファイルでタブが固まった。

| 何を変えたか | どこ |
| --- | --- |
| .3ds は `loader.load(url)` ではなく、`apiFetch` で取得して `checkTdsChunkTree` で確かめてから `loader.parse(buffer, ASSET_REFERENCE_BASE)` に渡す (テクスチャの解決は前と同じ manager と resource path)。断ったときは他の形式と同じ「Failed to load: …」の表示 | `Viewers/Specialized/ThreeDPreview.tsx` |

### 確認

- vitest `Viewers/__tests__/tdsChunkTree.test.ts` 7 件: 三角形 1 枚の正しいファイルは通り、TDSLoader がメッシュ 1 つに読む / MDATA の中の大きさ 0 を断る / NAMED_OBJECT・N_TRI_OBJECT・FACE_ARRAY の面の後・MAT_ENTRY・テクスチャのマップの中の大きさ 0 をそれぞれ断る / 大きさ 3 も断る / 終わらない名前を断る / 葉のチャンクの中身が大きさ 0 のチャンクの形をしていても通し、ファイルの外まで届く大きさは (ローダーと同じく) そこで終わる / 3DS でないファイルは読まない。テストと同じ大きさ 0 のファイルを node で TDSLoader に直接渡すと、10 秒で返らなかった。
- 実画面: dev の Vite を headless Chrome で開き、/api/* を CDP で模擬して、立方体の .3ds (8 vertices・12 faces) と大きさ 0 のチャンクを持つ 20 バイトの .3ds (すぐに「Failed to load: Corrupt 3DS file: chunk 0x4000 at 12 has size 0」) を開いた。
- eslint (該当ファイル、既存の `any` の警告だけ)・tsc 0 件。

## PA-208 (medium): 分子の結合推定が、原子が 1 セルに集まると総当たりになり、座標が同じ PDB でタブが固まる

perceiveBonds の空間ハッシュが O(n) なのは原子が散らばっているときだけで、同じセルの原子は互いに全部比べる。MIN_DIST (0.4 Å) より近い組は結合にせず continue するので、結合数の上限 (200 万) による打ち切りも効かなかった。座標がすべて同じ数 MB の PDB で数十秒〜数十分固まった。

| 何を変えたか | どこ |
| --- | --- |
| 近傍の候補を見る回数に予算 (100 万 + 1 原子あたり平均 1000 回、`LIMITS.bondChecksPerAtom`) を入れ、使い切ったら結合推定を打ち切って `capped` にする (画面は既にある「結合の推定を途中で打ち切った」の注記) | `Viewers/Specialized/molecule/bonds.ts`、`model.ts` |

実際の構造は 1 原子あたり 27 セルの数百回で、予算には届かない。

### 確認

- vitest `molecule/__tests__/limits.test.ts` に 2 件: 60 000 原子がすべて同じ座標の PDB で、結合推定が 2 秒未満で打ち切られて `capped` になる (直す前は約 18 億回の比較) / 30 × 30 × 30 の格子 (1.5 Å 間隔) は打ち切られず、結合は 78 300 本。既存の `molecule.test.ts` の 6 万原子の格子の検査も通る。
- eslint・tsc (該当ファイル) 0 件。

## PA-228 (medium): Vensim のシミュレーションが式の大きさを数えず、20 KB の .mdl でメインスレッドが数分止まる

runSim の打ち切りは `nsteps * n > 3e7 || nsteps > 2e6` (n は変数の数) だけで、各ステップで評価する式の大きさは数えなかった。変数を少なくして 1 本の式を大きくすれば、仕事はいくらでも増えた。しかもスライダーを動かすたびに走り直す。

| 何を変えたか | どこ |
| --- | --- |
| ステップのループに経過時間の見張りを入れた。16 ステップごとに時計を読み、2 秒 (`SIM_TIME_BUDGET_MS`、引数で変えられる) を過ぎたらそこで止める。そこまでの結果は残し (グラフと表はその範囲を出す)、エラーに「simulation stopped after 2 s at t = … (of …) … increase TIME STEP」を出す | `Viewers/Specialized/vensim/mdlSim.ts` |

### 確認

- vitest `vensim/__tests__/mdlSim.test.ts` 2 件: 小さなモデルは最後まで走って 11 行・エラー無し / 変数 4 つで 100 万ステップ、流量が 3000 項の和のモデルを RK4・予算 200 ms で走らせると 2 秒未満で返り、「stopped after」とそこまでの行が残る。予算 200 ms で 544 行だったので、見張りが無ければ RK4 で約 6 分かかる。
- 実画面: dev の Vite を headless Chrome で開き、/api/* を CDP で模擬して、同じ形の 39 KB の .mdl を開くと約 2 秒で「simulation stopped after 2 s at t = 24975 (of 1000000)…」が出て、ページは応答した。小さなモデルは 11 行で 0.4 ms。
- eslint・tsc (該当ファイル) 0 件。

## PA-209 (medium): CIF の単位胞の充填が、原子数 × 対称操作数² の重複判定をパース時に行う

smallMolecule は対称操作の数に上限を設けず、`原子数 × 操作数 > 200 000` のときだけ充填を諦めていた。充填では原子ごとに、それまでに置いた像の全部と周期境界込みの距離を比べた (1 回ごとに fracToCart とオブジェクトの展開) ので、対称操作を数万行並べた数百 KB の CIF でタブが固まった。

| 何を変えたか | どこ |
| --- | --- |
| 対称操作は `MAX_SYMOPS` (192、空間群の最大の数) で読むのをやめる | `Viewers/Specialized/molecule/cif.ts` |
| 重複の判定は、分率座標を格子に丸めたキーで引く。格子の幅はどの方向にも 0.5 Å 以上 (各軸の逆格子ベクトルの長さから決める `cellGrid`) なので、0.5 Å 以内の像は同じか隣の升 (周期で折り返す) にあり、その中だけを前と同じ距離の式で比べる | 同上 |

### 確認

- vitest `molecule/__tests__/limits.test.ts` に 4 件: 1000 Å の胞で 25 Å ずつ離れた 20 000 個の並進 × 10 原子 (前は約 2 × 10^9 回の比較) が 1.5 秒未満で、像は 10 × 192 個 / 原点の反転と、胞の境界をまたいで 0.02 Å 離れた像を 1 つにまとめる / 乱数の三斜晶の胞 40 通り (特殊位置の近くの原子) で、像の数が前の総当たりと同じ / P21/c の胞の充填が 12 原子のまま。既存の `molecule.test.ts` 26 件も通る。
- eslint・tsc (該当ファイル) 0 件。

## 共通部品 (v1: 配列の最大・最小)

| 何を作ったか | どこ |
| --- | --- |
| `arrayMax(values)` / `arrayMin(values)` と、要素から値を取り出す `arrayMax(items, pick)` / `arrayMin(items, pick)`: ループで求め、`Math.max(...values)` のように全要素を引数に展開しない。答えは Math.max / Math.min と同じ (空なら -Infinity / Infinity、NaN が 1 つでもあれば NaN、ゼロの符号だけは区別しない)。ビューアの外 (services) からも使うので utils に置いた | `src/utils/arrayExtent.ts` (新規) |

同じ型の置き換え: HarPreview (タイムラインの始まりと終わり)、FitsPreview (ヒストグラムの山)、SequencePreview (長さのヒストグラム・組成・品質の縦軸)、MusicXmlPlaybackService (曲と各トラックの終わりの tick)。VectorPlotPreview は別の作業 (PA-274) の途中なので、後のコミットで置き換える。

## PA-210 (medium): FASTQ の品質タブが選択リードの品質値全体を Math.max に展開し、ロングリードで RangeError になる

QualityChart は縦軸の上限を `Math.max(41, ...profile.map(p => p.p90), ...Array.from(read))` で決めていた。read は選択中のレコードの品質値で、約 13 万塩基を超えるロングリードでは引数の数がスタックに載らずに RangeError になり、ビューアごと消えた。

| 何を変えたか | どこ |
| --- | --- |
| 縦軸の上限は `Math.max(41, arrayMax(profile, p => p.p90), arrayMax(read))` にした。同じファイルの長さのヒストグラムと組成の最大も arrayMax にした | `Viewers/Specialized/SequencePreview.tsx` |

### 確認

- vitest `utils/__tests__/arrayExtent.test.ts` 3 件: 空・NaN・Infinity を含む 7 通りで Math.max / Math.min と同じ / 型付き配列と取り出し関数 / 200 万要素で、`Math.max(...values)` は RangeError になり、arrayMax / arrayMin は正しい値を返す。sequence と fits の既存のテストも通る。
- 実画面: 20 万塩基のリード 1 本と 500 塩基 2 本の FASTQ を、dev の Vite + /api/* の CDP 模擬で開き、品質タブで 20 万塩基のリードを選んだまま図が描かれた (エラーの画面にならない)。
- eslint・tsc (該当ファイル) 0 件。

## 共通部品 (v2: three.js の後始末)

| 何を作ったか | どこ |
| --- | --- |
| `disposeThreeScene(scene, renderer, controls)`: controls を dispose し、シーンの中身 (下) と背景・環境のテクスチャを解放し、`renderer.dispose()` の後に `forceContextLoss()` で WebGL のコンテキストを返して canvas を外す。three は型だけを import するので、three を遅延で読むビューアにも静的には引き込まない | `Viewers/Common/disposeThreeScene.ts` (新規) |
| `disposeObject3D(root)`: 木の geometry・material と、material が持つテクスチャ (マップの欄と、ShaderMaterial の uniforms) を共有のものも 1 回ずつ解放し、SkinnedMesh の skeleton (骨のテクスチャ) と InstancedMesh・BatchedMesh のバッファも解放する。モデルを差し替えるときに使う | 同上 |

## PA-274 (low): ThreeDPreview・Vox・VectorPlot (と G-code) が閉じてもテクスチャと WebGL のコンテキストを GC まで抱える

- ThreeDPreview は geometry と material は捨てたが、material のテクスチャを捨てず、コンテキストも返さなかった。
- VoxPreview はテクスチャを持たないが、`renderer.dispose()` だけでコンテキストを返さず、InstancedMesh のバッファも捨てなかった。
- VectorPlotPreview はベクトルごとの線と点の geometry・material、球の格子、OrbitControls を捨てなかった。controls は動的 import の後で作るので、読み込み中に閉じると、外れた canvas にリスナーを付けたまま残った。
- GCodeViewer (PA-191 の後) も線とグリッドは捨てたが、コンテキストを返さなかった。

| 何を変えたか | どこ |
| --- | --- |
| 後始末を `disposeThreeScene(scene, renderer, controls)` 1 つにした。ThreeDPreview のモデルの差し替え (`clearLoadedContent`) は `disposeObject3D` | `Viewers/Specialized/ThreeDPreview.tsx`、`VoxPreview.tsx`、`VectorPlotPreview.tsx`、`GCodeViewer.tsx` |
| ThreeDPreview と VectorPlotPreview の OrbitControls は、import が返ったときに閉じていたら作らない | `ThreeDPreview.tsx`、`VectorPlotPreview.tsx` |

MMDPreview と CadPreview は PA-232・PA-272 で同じものに替える。

### 確認

- vitest `Common/__tests__/disposeThreeScene.test.ts` 3 件: 2 つのメッシュが共有する geometry と material・マップのテクスチャ・ShaderMaterial の uniform のテクスチャ・背景のテクスチャ・InstancedMesh が、それぞれちょうど 1 回 `dispose` を出し、renderer の `dispose`・`forceContextLoss`・canvas の `remove`・controls の `dispose` が 1 回ずつ呼ばれる / SkinnedMesh の skeleton が解放される / 何も無くても落ちない。
- 実画面: dev の Vite を headless Chrome で開き、/api/* を CDP で模擬し、ページが作る WebGL のコンテキストを `getContext` の包みで記録した。.3ds・.vox・.gcode のプレビューをそれぞれ開いて閉じる (Escape) と、どのコンテキストも `isContextLost()` が true で canvas は外れていた。.bvec はテキストエディタでプレートを開き、編集に戻すと同じく失われた。
- eslint (該当ファイル、既存の `any` の警告だけ)・tsc 0 件。

## PA-232 (medium): MMD のプレビューを閉じても resize のリスナーと古い WebGLRenderer が残り、ドロップした音声が鳴り続ける

シーンの組み立ては async の setup() の中にあり、最後に `window.addEventListener('resize', …)` して解除の関数を return していたが、呼び手は `setup();` で Promise を捨てていた。effect の後始末はリスナーを外さないので、閉じた後も `window` から古いレンダラー (コンテキストとテクスチャ) に届いた。ドロップした音声 (ループ再生) も止めず、後始末はテクスチャとコンテキストを解放しなかった。

| 何を変えたか | どこ |
| --- | --- |
| setup はリスナーを外す関数を外側の変数に置き、後始末がそれを呼ぶ | `Viewers/Specialized/MMDPreview.tsx` |
| 後始末で音声を止め (`stop`)、Audio と AudioListener のノードを切り離す (AudioContext は three の共有のものなので閉じない)。シーンは `disposeThreeScene` (トゥーンとスフィアのテクスチャは material の uniforms にあり、それも解放する。コンテキストも返す) | 同上 |
| 閉じた後にデコードが終わった音声は再生しない (listener と helper を後始末で null にし、読み込みの完了で確かめる) | 同上 |

物理 (Ammo のワールド) は WASM のヒープにあり、ここでは解放していない。

### 確認

- 実画面: dev の Vite を headless Chrome で開き、/api/* を CDP で模擬して、手で作った立方体 1 つの PMX を開いた。ページの初めに `window` の resize のリスナー・AudioBufferSourceNode の start / stop・WebGL のコンテキストを数える包みを入れた。開くとリスナーが 4 から 5 に、WAV を落として再生すると start が 1。Escape で閉じると、リスナーは 4 に戻り、stop が 1 になり、コンテキストは失われて canvas は外れた。
- eslint (該当ファイル、既存の `any` の警告だけ)・tsc 0 件。

## PA-213 (medium): MIDI プレイヤーが、ノートがおよそ 13 万を超えるファイルを「Maximum call stack size exceeded」で開けない

曲の長さを `Math.max(durationTicks の秒, ...allNotes.map(note => 終わりの秒))` で求めていた。全ノートの終了時刻を引数に展開するので、V8 のスタックに載る数 (12.5〜15 万) を超えると RangeError になり、読み込みがエラーで終わった。

| 何を変えたか | どこ |
| --- | --- |
| 曲の長さは `arrayMax(allNotes, note => note.startTimeSec + note.durationSec)` (段 17 の共通部品) で求める | `Viewers/Audio/MidiDAWPlayer.tsx` |

### 確認

- 実画面: 15 万ノート (1.2 MB、120 BPM で 4687.5 秒) の MIDI を、dev の Vite + /api/* の CDP 模擬で開き、「0:00 / 78:07」と曲の長さが出た (音色の取得は外に出さずに止めた)。
- `arrayMax` の 200 万要素のテストは `utils/__tests__/arrayExtent.test.ts` (PA-210)。
- eslint・tsc (該当ファイル) 0 件 (MidiDAWPlayer の `any` の警告 10 件は前から)。
- 見つけたこと: 同じファイルは開くまでに十数秒かかる。CPU プロファイルでは 43% が @tonejs/midi の Track の構築 (`_loop_1`、note on と off の組み合わせ) で、ライブラリの中の二乗の処理。この項目とは別に報告した。

## PA-272 (low): CadPreview の requestAnimationFrame を止めず、閉じた後も捨てたレンダラーで毎フレーム描き続ける

CadPreview (テキストエディタのプレートで .stp / .step に出る置き台の立方体) は `requestAnimationFrame(animate)` の id を持たず、後始末は `renderer.dispose()` と canvas を外すだけだった。閉じた後もループが回り、捨てたレンダラーで描画を出し続けた。コンテキストも GC まで残った。

| 何を変えたか | どこ |
| --- | --- |
| フレームの id を持ち、後始末で `cancelAnimationFrame` する。シーン (立方体・辺・グリッド) とコンテキストは `disposeThreeScene` で返す | `Viewers/Specialized/CadPreview.tsx` |

STEP の本当の表示は StepPreview がしているので、こちらを StepPreview に任せることも考えたが、CadPreview はエディタの中の文字列 (`value`) から描く作りで、StepPreview はファイルの uuid から取得する。差し替えは表示の作りを変える話なので、ここでは後始末だけを直した。

### 確認

- 実画面: dev の Vite を headless Chrome で開き、/api/* を CDP で模擬して、`part.step.gz` (GzipPreview がテキストエディタで開く) のプレートを出した。ページの初めに WebGL の `drawArrays` / `drawElements` / `clear` を数える包みを入れた。Escape で閉じた時点で 104 回、その 1.5 秒後も 104 回のまま (ループが止まった) で、コンテキストは失われて canvas は外れた。
- eslint・tsc (該当ファイル) 0 件。

## PA-233 (medium): OBJ のプレビューが同じファイルを必ず 2 回ダウンロードする

obj の経路は `mtllib` の行を探すために `apiFetch(url)` で OBJ 全体を文字列として読み、その後 `loader.load(url)` で同じ URL を取り直していた。本文の応答には ETag も Cache-Control も無いので、2 回目も全量をダウンロードした。

| 何を変えたか | どこ |
| --- | --- |
| 読んだ文字列から `mtllib` を探し、MTL を (前と同じ順と解決で) 読んでから、同じ文字列を `loader.parse(objText)` に渡す。取得の失敗は `loader.load` で取り直さずにエラーの表示にする。閉じた後に返った取得は捨てる | `Viewers/Specialized/ThreeDPreview.tsx` |

### 確認

- 実画面: dev の Vite を headless Chrome で開き、/api/* を CDP で模擬して、`mtllib cube.mtl` を持つ立方体の OBJ を開いた。OBJ の本文の取得は 1 回だけで、MTL は兄弟のファイルとして 1 回取得され、立方体は MTL の赤 (Kd 0.9 0.1 0.1) で描かれた (36 vertices・12 faces)。`mtllib` の無い OBJ も取得 1 回で描かれた。
- eslint (該当ファイル、既存の `any` の警告だけ)・tsc 0 件。

## 共通部品 (v1: AudioContext の持ち主)

| 何を作ったか | どこ |
| --- | --- |
| `useOwnedAudioContext()`: そのコンポーネントが持つ AudioContext。`acquire()` で初めて作り、アンマウントで close し、`signal()` を abort する。アンマウントの後の `acquire()` は null を返すので、読み込み中に閉じたプレビューの非同期の準備は次の await で止まれる。StrictMode の再マウントでは最初の context を閉じ、次の `acquire()` で新しいものを作る | `Viewers/Common/useOwnedAudioContext.ts` (新規) |

## PA-214 (medium): VocaloidPreview がアンマウントしても AudioContext を閉じず、読み込み中に閉じると歌声合成を裏で続ける

init は AudioContext・WorldSynth・Voicebank・TrackPlayer を作るが、クリーンアップは再生を止めてキューを空にするだけで、AudioContext.close() がどこにも無かった。プレビューはファイルごとにマウントし直すので、歌声のファイルを開くたびに context が 1 つずつ残った。合成のループは `isSynthesizingRef` だけを見ていたので、ファイルが替わると、1 音を待っていた前のループが新しいファイルのキューで目を覚まし、前のファイルの音符で合成を続けた (同じ `trackIdx_noteIdx` のキーで結果を書いた)。

| 何を変えたか | どこ |
| --- | --- |
| AudioContext は `useOwnedAudioContext` から取る (閉じるのはフック)。WorldSynth・Voicebank・TrackPlayer はマウントごとに作り直し (前の context に結び付いているので)、await のたびに取り消しを見る。クリーンアップでそれらと合成済みの音を捨てる | `Viewers/Audio/VocaloidPreview.tsx` |
| 合成のループは、始めたときのファイルの印 (`synthRunRef`、ファイルが替わるかアンマウントで捨てる) が今のものである間だけ回る。1 音の合成を待つ間に印が替わったら結果を書かずに抜ける | 同上 |

### 確認

- vitest `Common/__tests__/useOwnedAudioContext.test.tsx` 3 件 (jsdom、AudioContext は数える偽物): 1 つ作り、アンマウントで close と abort、その後の acquire は null / StrictMode の再マウントで最初の context は閉じ、2 つ目は開いたまま、アンマウントで両方閉じる / 求めなければ作らない。
- 実画面: 300 音の UST を dev の Vite + /api/* の CDP 模擬で開き、合成の途中で Esc で閉じた。ページの AudioContext は `closed` になり、合成のループの 5 ms の待ちの回数は閉じた後に増えなかった (閉じる前の 8 秒で 15 回、閉じた後 5.5 秒で 0 回)。
- eslint・tsc (該当ファイル) 0 件 (VocaloidPreview の `any` の警告 1 件は前から)。

## PA-211 (medium): pcap・FASTQ・NIfTI・EDF・Touchstone・分子のビューアが、ファイル全体を落としてから上限を当てる

どのビューアも「大きいファイルは頭だけ見せる」ための上限 (Touchstone 64 MB、分子 96 MB、pcap 50 万パケット、配列 2000 万レコード、NIfTI 1 GB) を持っていたが、`await res.arrayBuffer()` でファイル全体を受け取った後に当てていたので、通信量にもメモリにも効かなかった。数 GB のキャプチャやリードを開くとタブのメモリを使い切った。

| 何を変えたか | どこ |
| --- | --- |
| Touchstone は `fetchHead(url, 64 MB)`、分子は `fetchHead(url, LIMITS.maxBytes)` で先頭だけを読む。分子の `parseMoleculeBytes` は「先頭だけ」を受け取り、最後の行を捨てて truncated にする | `TouchstonePreview.tsx`、`MoleculePreview.tsx`、`molecule/parse.ts` |
| pcap は先頭 256 MB を読む。切ったのがこちらなら「途中で切れています」ではなく「先頭 256 MB だけを読み込みました」と出し、ファイルの大きさは本当の大きさ (Content-Range) を出す | `PcapPreview.tsx`、`locales/{ja,en}` (`preview.pcap.truncatedHead`) |
| EDF は先頭 256 MB を読み、切ったのがこちらなら「先頭 256 MB だけを読み込みました。それより後の記録は表示しません」と出す | `EdfPreview.tsx`、`locales/{ja,en}` (`preview.edf.headOnly`) |
| FASTA / FASTQ / GenBank は先頭 256 MB を読む。`parseSequenceFile(bytes, limits, headOnly)` は、切れ目にかかった最後のレコードを捨て (それしか無ければ残す)、`unterminated` の警告を出さず、統計が先頭の分だけだという既存の注記 (stoppedEarly) を出す | `SequencePreview.tsx`、`sequence/parse.ts` |
| NIfTI は本文をストリームで読み、.gz はその場で展開する。ヘッダーが入った時点でボリュームの必要な大きさ (vox_offset + データ) を出し (`niftiByteLength`)、上限を超えればそこで断り、足りたら読むのをやめる。圧縮前と展開後を両方持つことも無くなった | `nifti/fetchNifti.ts` (新規)、`nifti/niftiParser.ts`、`NiftiPreview.tsx` |

訳の 2 つのキー (`preview.pcap.truncatedHead`・`preview.edf.headOnly`) は、作業中に同じファイルを触っていた別の作業のコミット (dbc72ec) に一緒に入った。

NiftiPreview は、ファイルが替わったときの状態の戻しを effect からレンダー中の補正に移した (読み込みを関数に出したら、React compiler の lint が effect の中の同期の setState を見るようになった)。

### 確認

- vitest `nifti/__tests__/fetchNifti.test.ts` (新規) 5 件 (`fakeRangeServer` で本文を 16 KiB ずつ流す): 後ろに 8 MiB の余りがある .nii はボリュームの分 + 1 チャンクまでしか読まない / .nii.gz を展開して読める / 4096³ と書いたヘッダーは、生でも gzip でも 2 チャンク以内で TOO_LARGE / 上限を超える展開は InflateTooLargeError / NIfTI でない 16 MiB は最初のチャンクで NOT_NIFTI。
- vitest `sequence/__tests__/parse.test.ts` に 3 件: FASTQ の 7 件目の品質の行の途中で切った先頭は 6 件・警告なし・stoppedEarly (同じバイトをファイル全体として読むと unterminated) / FASTA は切れた最後のレコードを捨て、1 件しか無ければ残す / 全体を読むときは前のまま。
- vitest `molecule/__tests__/limits.test.ts` に 1 件: ATOM 行の途中で切った先頭は 2 原子・truncated。
- `lib/__tests__/rangeBuffer.test.ts` の fetchHead のテスト (PA-188) が、Range で先頭だけを取ること・Range を無視するサーバーでも上限で止まることを見ている。pcap・edf・touchstone・locales の既存のテストも通る。
- 実画面: dev の Vite + /api/* の CDP 模擬で、5 パケットの pcap (要求は `bytes=0-268435455` の 1 回、206 で 344 バイト) と 32×32×16 の .nii.gz (後ろに 4 MiB の 0) を開き、どちらも前と同じに表示された。
- eslint・tsc (該当ファイル) 0 件。

## PA-215 (medium): 歌声プレビューのノートの長さに上限がなく、長いノート 1 つで数 GB の配列を確保する

renderNote はノートの長さ (ファイルの tickOn / tickOff とテンポから出す) から 5 ms 1 フレームの totalFrames を出し、totalFrames × specSize の Float64Array を spec と aper の 2 本確保していた。声のサンプルは 44.1 kHz で specSize = 1025 なので 1 秒あたり約 3.3 MB、1 時間のノートで 11.8 GB になり、メインスレッドを長く塞ぐかタブが落ちた。

| 何を変えたか | どこ |
| --- | --- |
| 合成するノートの長さを `MAX_NOTE_MS` (10 秒) で切る (それより長いノートは 10 秒歌って休む)。キャッシュのキーも切った長さで作る。長さが NaN のノートは合成しない | `lib/webutau/TrackPlayer.ts` |

### 確認

- vitest `lib/webutau/__tests__/TrackPlayer.test.ts` (新規) 3 件 (声のサンプルと WORLD は小さな偽物で、合成に渡したフレーム数を記録する): 1 時間のノートは (10 000 + 250) / 5 + 1 フレーム以下で 3 秒未満 / NaN の長さは合成しない / 500 ms のノートは前と同じ 111 フレーム。
- eslint・tsc (該当ファイル) 0 件。

## PA-216 (medium): MusicXML の DAW タブで、長い音価のノートが 1 つあると MIDI の書き出しが数 GB の配列を作って止まる

MusicXmlPlaybackService は `<duration>` を divisions で割って PPQ 480 を掛けるだけで、上限を見なかった。buildMidi は各イベントの deltaTime をそのまま midi-file の writeMidi に渡し、その writeVarInt は `i >>= 7` (符号付き 32 bit) で回るので、2^31 以上を渡すと i が負のまま終わらず、配列の長さの上限で RangeError になるまで push を続けた (1 音で約 1.9 秒・2.4 GB)。パートのノートは `notes.push(...parsePart(...))` で足していたので、ノートが多いパートでも RangeError になった。

| 何を変えたか | どこ |
| --- | --- |
| `<duration>` から出す tick と、書き出す deltaTime を、MIDI の可変長の最大 (0x0FFFFFFF) で切る (`1e300` のような値もそこで止まる) | `services/MusicXmlPlaybackService.ts` |
| パートのノートは push(...) の展開ではなくループで足す | 同上 |

### 確認

- vitest `services/__tests__/MusicXmlPlaybackService.test.ts` (新規、jsdom) 2 件: `<duration>` が 4 473 925 (480 倍で 2^31 を超える) と `1e300` の楽譜が 1 秒未満で 1 KB 未満の MIDI になり、midi-file で読み戻した delta は 0x0FFFFFFF 以下 / 普通の 2 音の noteOn・noteOff の時刻 (0・480・480・1440) は前のまま。
- eslint・tsc (該当ファイル) 0 件。

## PA-210 の続き: VectorPlotPreview の最小・最大も arrayMin / arrayMax にした

PA-210 のときは VectorPlotPreview が PA-274 の作業中だったので後に回した。統計の最小・最大と棒グラフの高さの基準を `Math.min(...magnitudes)` / `Math.max(...magnitudes)` で出していた (棒グラフは 500 本の棒ごとに全体を展開し直していた)。

| 何を変えたか | どこ |
| --- | --- |
| 最小・最大は useMemo で 1 回だけ arrayMin / arrayMax で出し、統計と 500 本の棒で使う | `Viewers/Specialized/VectorPlotPreview.tsx` |

### 確認

- 実画面: 20 万個の数の .bval を dev の Vite + /api/* の CDP 模擬で開き、プレートの表示で最小・最大 (0.000 / 5196.152) と棒グラフが出た。
- eslint・tsc (該当ファイル) 0 件。

## PA-319 (medium): プレビューが動画の拡張子を登録表より先に動画のページへ回し、TypeScript の .ts が動画として開く

`hasInlineMediaPage` は `isVideoFile(name)` (動画の 63 拡張子) なら、ビューアの登録表を見る前に動画のページ (VideoPlayer) にしていた。`ts` はテキストと動画の両方の表にあるので TypeScript のソースが動画プレーヤーで開き、swf (Ruffle)・.dv (歌声)・flv / m2ts / mts (mpegts.js)・音声だけの webm も、登録表にある専用のビューアに届かなかった。

| 何を変えたか | どこ |
| --- | --- |
| 動画のページは、登録表に専用のビューアが無い (一致したのが汎用の `video-native` か、何も無い) ときだけにする。そのため登録表の照合 (`matchedViewer`) を判定より前に移した | `FileExplorer/FullPreviewOverlay.tsx` |
| `.ts` は先頭の 612 バイトを Range で読み、0x47 が 188 / 192 (4 バイトの前置き) / 204 バイトおきに並んでいれば MPEG-TS として動画のページへ、そうでなければテキストとして本文を読んでエディタへ。読み終わるまでは読み込み中を出す。メディア情報の種類と「元の画質で読む」の判定も同じ結果を使う | 同上、`FileExplorer/utils/mpegTsSniff.ts` (新規) |

### 確認

- vitest `utils/__tests__/mpegTsSniff.test.ts` (新規) 3 件: 188・192・204 バイトのパケットの列は MPEG-TS / `G` で始まる TypeScript はそうでない / 2 パケット未満は MPEG-TS と言わない。
- 実画面: dev の Vite + /api/* の CDP 模擬で、TypeScript の `app.ts` はテキストエディタにコードが出た (要求は 612 バイトの判定と、本文の 64 KiB)。ffmpeg で作った MPEG-TS の `clip.ts` と `clip.mp4` は前と同じ動画のページ。`clip.flv` は動画のページではなく登録表の mpegts.js のプレーヤーに届いた (ハーネスでは mpegts.js の worker の要求を模擬できないので、再生は NetworkError になる)。音声だけの webm は、豊富なメタデータを模擬していないので画面では見ていない (登録表の `audio-analysis` が一致すれば専用のビューアに行く)。
- eslint・tsc (該当ファイル) 0 件。

## PA-320 (low): 「Web に公開」が .tsx にも出るが、公開ページは .tsx をダウンロードとして返す

`isWebPublishable` は html・htm・tsx とフォルダに「Web に公開」を出していた。公開ページはファイルのバイトを名前から決めた型で返すので、.tsx は application/octet-stream になり、開くとページではなくダウンロードになった。

| 何を変えたか | どこ |
| --- | --- |
| 公開できるのは html・htm とフォルダだけにした | `utils/fileUtils.ts` |

### 確認

- vitest `utils/__tests__/webPublishable.test.ts` (新規) 1 件: html・HTM・フォルダは出し、.tsx・.md は出さない。`fileExtensions.test.ts` も通る。
- eslint・tsc (該当ファイル) 0 件。

## PA-322 (low): フォントのプレビューが「36px」「48px」の行をどちらも 32px で描く

サイズの見本の 5 行は、型の段 (`--text-2`〜`--text-7`) で大きさを指定していた。段の一番上は `--text-7` (32px) なので、「36px」「48px」と書いた行はどちらも 32px だった。

| 何を変えたか | どこ |
| --- | --- |
| 見本の行は大きさの一覧 (12・16・24・36・48) から作り、それぞれその px で描く。ラベルも同じ値から出すので、名前と大きさがずれない。見本はアプリの UI ではなく中身なので、寸法の段の検査には `off-scale:` の理由を付けた | `Viewers/Specialized/FontPreview.tsx` |

### 確認

- 実画面: DejaVuSans.ttf を dev の Vite + /api/* の CDP 模擬で開き、5 行の計算後の font-size が 12・16・24・36・48px だった。
- 寸法の段の検査 (`theme/__tests__`) 12 ファイルも通る。eslint・tsc (該当ファイル) 0 件。

## PA-325 (low): Vensim の式が 3000 項ほどの平らな和だと、変換で呼び出しのスタックがあふれてその変数が計算できない

構文解析 (parseExpr) は和・積をループで読むが、結果は項の数だけ深い左寄りの二分木になる。その木を、モデルの写し (`JSON.parse(JSON.stringify(...))`)・展開 (`lower`)・依存の走査 (`walk`)・流量の判定 (`terms`)・関数への変換 (`comp`) のどれもが 1 段 1 呼び出しで再帰していたので、数千項の和で「Maximum call stack size exceeded」になり、その変数がエラーになった (固まりはしない)。

| 何を変えたか | どこ |
| --- | --- |
| `walk` と流量の判定の `terms` を明示のスタックで回す | `Viewers/Specialized/vensim/mdlModel.ts` |
| `lower` は二項の左の背骨をループで下り、右の項だけを再帰する (前と同じ順番なので、隠れたストックの番号も変わらない)。`comp` は同じ種類の演算 (+/−、×/÷、AND、OR) の連なりを 1 本の配列にして、1 つの関数の中のループで左から評価する (2 項のときは前と同じ関数) | `Viewers/Specialized/vensim/mdlSim.ts` |
| 変換の前の JSON の往復の写しをやめた。`lower` は葉以外のノードを新しく作り、葉はどこからも書き換えられないので要らなかった | 同上 |

深い入れ子 (括弧の中に括弧が数千段) は、計画のとおり今も再帰で読む。

### 確認

- vitest `vensim/__tests__/flatExpr.test.ts` (新規) 3 件: 5000 項の和の流量で 1 ステップ後のストックが手で計算した値に合う (直す前は `inflow: Maximum call stack size exceeded`) / 3000 個の積と 3000 個の AND の連なりも計算できる / ストックの INTEG に直接 3000 個の変数を足すと、すべて流量と判定される。PA-228 の `mdlSim.test.ts` と `vensimDraw.test.ts` も通る。
- eslint・tsc (該当ファイル) 0 件。

## PA-326 (low・M): 15 万音ほどの MIDI を開くのに 15 秒を超える

MidiDAWPlayer は `new Midi(buffer)` (@tonejs/midi) で読んでいた。その Track は、note-on ごとに `noteOns.shift()` と、トラックの全 note-off への `findIndex` + `splice` で相手を探すので、トラックの音数の 2 乗になる。CPU の 43% がこのループだった (PA-213 の確認のときのプロファイル)。

| 何を変えたか | どこ |
| --- | --- |
| `parseMidiLinear(buffer)`: ライブラリのコンストラクタの手順 (midi-file で読む、絶対時刻、[プログラム, チャンネル] ごとのトラックの分割、format 1 の空の先頭トラックを落とす) をなぞり、Header と Track はライブラリのものを使う。Track には音以外のイベントだけを渡し、音は note-off を音高ごとの列に並べて 1 回ずつ前から読んで対にし、`addNote` で足す。対の決め方は同じ (各 note-on に、同じ音高の未使用の note-off のうち時刻がそれ以上で最初のもの)。チャンネルも同じく最後の note-on のもの | `Viewers/Audio/parseMidiLinear.ts` (新規) |
| MidiDAWPlayer は `new Midi(buf)` の代わりにこれを使う | `Viewers/Audio/MidiDAWPlayer.tsx` |

ライブラリの内部の手順 (2.0.28 の splitTracks など) を写したので、@tonejs/midi を上げるときは比較のテストを見る。トラックが 1 本も無い format 1 のファイルは、ライブラリだと例外になるが、こちらは空の曲になる。

### 確認

- vitest `Audio/__tests__/parseMidiLinear.test.ts` (新規) 3 件: 同じ音高の重なり・note-on より前の note-off・相手の無い note-on・速度 0 の note-on・チャンネル違いとトラックの途中のプログラム変更 (トラックの分割) を含むファイルで、`toJSON()` がライブラリと同じ / format 1 で空の指揮トラックを落とす / 15 万音が 3 秒未満 (実際は 0.45 秒)。
- node で PA-213 の 15 万音の MIDI (1.2 MB) を比べた: ライブラリ 15.7 秒、parseMidiLinear 0.21 秒で、`toJSON()` は同じ。
- 実画面: 同じファイルを dev の Vite + /api/* の CDP 模擬で開き、ダブルクリックから「0:00 / 78:07」が出るまで 1.5 秒 (前は 15 秒以上)。
- eslint・tsc (該当ファイル) 0 件 (MidiDAWPlayer の `any` の警告 10 件は前から)。
