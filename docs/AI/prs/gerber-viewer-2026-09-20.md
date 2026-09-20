# ガーバービュワーの修正と JLCPCB レジスト色の追加 (2026-09-20)

事実: `docs/AI/research/done/gerber-viewer-2026-09-20.md`
方針: `docs/AI/plan/done/gerber-viewer-2026-09-20.md`

> **履歴について**: この修正のソース変更の大半 (`svgSanitize.ts`、`gerber/` 一式、`viewers.css`、
> i18n、`metadata_extractor.rs`、`package.json` / lockfile、テストの許可リスト) は、作業中に
> **別セッションのコミット `3d67e47` (メッセージは動画索引の調査) に巻き込まれて push された**。
> 既に共有履歴に出ているので書き換えていない。`git log` からこの変更を追うときは
> `3d67e47` とこのファイルを入れたコミットの 2 つを見ること。

## 何が起きていたか

**銅箔・パッド・ドリルが 1 枚も描かれていなかった。** シルクと外形だけが出ていて、それらしく見えていた。

原因は `sanitizeSvgMarkup`。GerberViewer は `gerber-to-svg` の出力からルート `<svg>` を外して中身だけを
サニタイザに渡すが、外した `<svg>` が `xmlns:xlink` の宣言を持っていた。サニタイザは断片を
`<svg xmlns="...">` だけで包み直して `image/svg+xml` (= 厳密な XML) でパースするので、未宣言の
`xlink` 接頭辞は**致命的エラー**になる。`parsererror` を見て `''` を返す作りなので、
`<use xlink:href>` を 1 つでも含むレイヤーは丸ごと消えていた。

`gerber-to-svg` はパッドを `<defs>` に置いて `<use xlink:href>` で配置する。つまり
**パッドを持つレイヤー = 実在する基板の銅箔・レジスト・ペースト・ドリル全部**が消え、
フラッシュを 1 つも持たないシルクと外形だけが残っていた。何もログに出ない。

同時に見つかった 5 件 (詳細は research):

- レイヤーごとの単位 (inch / mm) を無視 → mm 基板にインチのドリルだと 25.4 倍ずれる
- 画像を持たないファイル (README.txt など) の `viewBox [0,0,0,0]` が外接矩形に混ざる
- 色と重ね順が zip の並び順まかせ (種別を見ていない)
- 合成 SVG に寸法が無く、flex の中で伸びる
- バックエンドの拡張子表に内層 `.g1`〜`.g16`・ペースト・`.gko`・Eagle が無い

## 直したもの

### 主因

`src/utils/svgSanitize.ts` — 包み直す `<svg>` に `xmlns:xlink` を宣言。
理由 (消すと何が起きるか) をコメントで残した。呼び出しは GerberViewer 1 か所。

### 新しい土台: 1 回パースして 2 通りに描く

`pcb-stackup@4.2.8` / `whats-that-gerber@4.2.7` を追加 (`gerber-to-svg` と同じ tracespace 4.2.x 系)。
`pcbStackup()` 1 回で

- `stackup.top.svg` / `stackup.bottom.svg` … 実基板の合成 (基板モード)
- `stackup.layers[]` … 種別・面つきの per-layer コンバータ (レイヤーモード)

の両方が取れる。自前合成をやめたのでパース回数はむしろ減った。

`src/.../Specialized/gerber/gerberStack.ts` (新規、純ロジック):

- `isIgnoredEntry` … `__MACOSX/._*` (AppleDouble。名前だけ見ると `copper top` に化ける)、`.DS_Store`、ディレクトリ
- `looksLikeExcellon` … `.txt` の中身を見て Excellon か fab notes かを決める
- `unitScale` / `overlayTransform` … 単位換算と Y 反転の付け直し。
  `translate(0, C - s*L) scale(s)` の導出をコメントに置いた
- `isRenderable` … 何も描かなかったレイヤーを落とす
- `OVERLAY_ORDER` / `sortForOverlay` … 外形が一番上、裏面が下

### JLCPCB のレジスト色

`src/.../Specialized/gerber/pcbColors.ts` (新規) にレジスト 7 色 (緑/赤/黄/青/白/黒/紫) と
表面処理 2 種 (HASL 銀 / ENIG 金)。白・黄のときシルクは黒に落とす。
レイヤーモードの種別色 (表は暖色・裏は寒色) も同居。

**色の渡し方が肝**。`pcb-stackup` は色を `<defs>` 内の `<style>` に書くが、インライン SVG の
`<style>` は文書全体に効くのでサニタイザが落とす (落とすのが正しい)。代わりに:

- `pcbStackup` に固定 id `pcbv` を渡してクラス名を確定させる
- `viewers.css` の `.pcb-board .pcbv_*` 7 本が custom property から色を取る
- 選んだ色は custom property としてラッパに inline

色の切り替えが**プロパティ 7 本の書き換えだけ**になり、再パースも再フェッチも起きない (実測で確認)。

### UI

`GerberViewer.tsx` を書き直し: 基板/レイヤーのモード切替、表裏切替、レジスト色 7 個のチップ、
表面処理 2 択、レイヤーの表示/非表示、ホイールでズーム・ドラッグでパン・ダブルクリックで全体表示。
レイヤーは**並列に** fetch (以前は 1 枚ずつ await)。レジスト層が無い基板は自動でレイヤーモードに落ちる。

i18n は ja / en に 42 キー。

### バックエンド

`scan_zip_for_gerber` — 拡張子表に内層 `g1`〜`g16`、ペースト `gtp`/`gbp`、外形 `gko`、
Eagle (`cmp`/`sol`/`stc`/`plc`...)、`ger`/`pho`/`nc`/`tap`/`exc` を追加。`__MACOSX/` と `._*` と
`.DS_Store` を除外。拡張子の取り出しを `rsplit_once('.')` にして、ドットの無い名前 (`sol` という
ファイル) が拡張子扱いされるのを止めた。

判定部を `gerber_entries(names)` に切り出したので、zip を作らずにテストできる。

## 検証

実ファイルが無いので合成基板を作った (2 層 40 x 25 mm、パッド 16・トレース 3 本・裏面ベタ・
両面シルク・ペースト・外形、**ドリルだけインチ**、README.txt 付き)。

- `pnpm vitest run` … **510 passed** (gerberStack の 16 件を追加)
- `cargo test --lib` … **400 passed** (`gerber_entries` の 6 件を追加)
- `tsc --noEmit` クリーン / `eslint src` **0 エラー**
- dev (`rag-system-dev`) に zip をアップロードし、headless Chrome + CDP で実画面を操作:

| 見たこと | 結果 |
| --- | --- |
| サニタイザを通った `<use>` | **0 → 71** (基板モード) / 96 (レイヤーモード) |
| `<mask>` | 3 個維持、`<style>` は 0 (意図どおり) |
| インチのドリル | `translate(0 -1.22) scale(25.4)` が付き、パッドに重なる |
| README.txt | レイヤー一覧に出ない (10 ファイル中 9 枚) |
| レジスト色 7 色 | `--pcb-sm` と実際の描画色が追従 |
| 表面処理 | HASL `#c3c7cc` ⇄ ENIG `#d9b757` |
| 裏面 | 左右反転して描画 |
| 描画サイズ | 151 x 94 px → **910 x 464 px** (下記) |
| モード・色・面の切替後の再取得 | **0 件** (各ファイル 1 回だけ) |

**途中で 1 つ踏んだ**: 実寸 `width="40mm"` を付けたら 1500 px のステージに 151 px で出た。
`max-width` は上限であって拡大はしない。`width/height="100%"` + `preserveAspectRatio="xMidYMid meet"`
に変更 (viewBox だけだと今度はステージの形に伸びる)。理由をコメントに残した。

## テストの許可リスト

- `viewerColors.test.ts` … 色リテラルの持ち主を `GerberViewer.tsx` → `gerber/pcbColors.ts` に付け替え。
  GerberViewer 側は drop-shadow の 1 個だけ残るので理由を書き直した
- `styleConventions.test.ts` … `EXTERNAL_SCOPES` に `pcb-board` を追加。
  `pcbv_*` は pcb-stackup が書く名前で、アプリのソースには出てこない (`growi-markdown` と同じ扱い)

## 残っていること

- 内層の色は「内層」1 色。層番号までは分けていない
- `.pcbdoc` (Altium バイナリ) の中身は読まない
- Eagle の `.drd` は `whats-that-gerber` が `outline` と誤判定する。バックエンドが拾うようになったので
  Eagle 一式を入れると外形が 2 枚に見える可能性がある (手元に実ファイルが無く未確認)
- ~~JLCPCB の「マルチカラーシルク」(フルカラー印刷) はガーバーに情報が無いので対象外~~
  → **2026-09-21 訂正**: 情報は `.FCTS` / `.FCBS` / `.FCBO` として入っていた。暗号化されていて
  復号できないため絵柄は出せないが、結論の理由が違う。対応は
  `docs/AI/prs/gerber-colorful-silkscreen-2026-09-21.md`
