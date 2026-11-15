# 形式の知識の残りを表に寄せ、zip の振り分けを 1 つの判定にした (AR-82・86、2026-10-31)

方針 [architecture-review-leftovers-2026-10-30.md](../plan/done/architecture-review-leftovers-2026-10-30.md) の AR-82・AR-86。調査は [architecture-review-remaining-2026-10-26.md](../research/done/architecture-review-remaining-2026-10-26.md) の同じ ID の節。
調査の挙げた 8 系統のうち、アイコン・Utaformatix・ジョブの可否は 10-16〜18 に済んでいる。コードを読み直すと、4〜7 も半分は先に直っていたので、残っていたものだけを直した。

## 何が残っていたか (今のコードで確かめた)

| 調査の項 | 今 | この段で |
| --- | --- | --- |
| 4 Monaco の言語の表 | `TextEditor.tsx` の中の 66 行の表。新しいテキストの形式を足しても、言語を書き忘れて落ちない | `utils/editorLanguages.ts` の表にした。テキストの拡張子に行が無いと落ちる |
| 5 動画の MIME の表と `'video-native'` | `'video-native'` は無かった。MIME の表の `isBrowserPlayableVideo` は、呼ぶ所が無かった | 呼ぶ所の無い `isBrowserPlayableVideo` を消した |
| 6 名指しの特例 | `.mid`・`.drawio`・`.dat`・詳細の欄の `.zip` は、登録表と計画 (`planPreviewBody`) に移っていた。残りは HEIC の正規表現 (`previewMediaSources.ts`) と、zip の `.zip` の直書き | HEIC は種別 `heic` の行にし、`isHeicFile` で引く。zip は `archiveRoute.ts` に集めた (AR-86) |
| 7 サムネイルを出すか | `FileGrid`・`FileList` の判定は `Thumbnail.tsx` の `hasServerThumbnail` 1 つに寄っていた。表はバックエンドの `media_types.rs` の写しで、`serverThumbnailExtensions.test.ts` が Rust のソースと突き合わせている | 変えない (写しと番人が既にある) |

## 何を変えたか

### AR-82

- **Monaco の言語**: `EDITOR_LANGUAGES` の表 (拡張子 → 言語)。中身から決めたい拡張子 (`.txt`・`.csv`・`.log` など) も `'guess'` の行として持つので、「どの拡張子にも行がある」を試験で言える。
  - 前は表に無い拡張子が黙って中身の判定に落ちていた。`editorLanguages.test.ts` が、テキストの種別の全部の拡張子に行があること・表のどの行も、どれかの種別が持つ拡張子であることを確かめる。
  - 表に行があるのに、種別に無かった拡張子 (`markdown`・`mdown`・`mkd`・`mkdn`・`toon`) は、テキストの種別に足した。これらは前もテキストエディタで開いていた (判定が「どの種別でもない」から「テキスト」に変わるだけ)。
- **HEIC**: 種別 `heic` (`heic`・`heif`) を足し、アイコンの規則に載せた (`fileIconRules` の番人が、全部の種別に規則があることを確かめる)。

### AR-86

zip の中身で形式が決まる 4 つの経路 (コミックの viewer・埋め込みプレビューの viewer・Gerber・ROM) を、`Preview/archiveRoute.ts` の `routeArchive` 1 つにした。答えは `comic`・`embedded-preview`・`gerber`・`emulator`・`listing`・`none` のどれか (と、エミュレータの系統)。

- 決める材料は、ファイルの拡張子と、サーバーが中で見つけたもの (`archive_type`・`rom-detect`)、選んだ開き方 (`openAs`) だけ。優先は、コミック → 埋め込み → Gerber → ROM・エミュレータ → 一覧。
- オーバーレイは Gerber の旗とエミュレータの旗を別々に計算していたが、`routeArchive` の答えを使う。`planPreviewBody` の入力は 2 つの真偽値 (`gerberArchive`・`emulator`) から 1 つの `archiveRoute` になった。
- 詳細の欄の「エミュレータで開く」の出し分けと、Gerber の zip で欄を畳む判定も、同じ関数を引く。`rom-detect` を呼ぶかの判定は `mayHoldRomSet`。
- 新しい形式を足すとき、zip の中身で決まるなら `routeArchive` の 1 か所を見る。

## 確かめ方

- 番人: `archiveRoute.test.ts` (コミック・埋め込みの全部の拡張子が、その答えと、登録表の同じ viewer の両方になること・Gerber は ROM にならない・zip の ROM は中身か指定で・一覧・offer の条件)、`editorLanguages.test.ts` (3 件)。`planPreviewBody.test.ts` は新しい入力で通る。
