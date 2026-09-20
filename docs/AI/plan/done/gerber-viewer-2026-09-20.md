# ガーバービュワーを直し、JLCPCB のレジスト色を切り替えられるようにする (2026-09-20)

事実は `docs/AI/research/open/gerber-viewer-2026-09-20.md`。ここは直し方だけ。

## 方針

2 つの要求が同じ 1 つの土台に乗る。

1. **今のモード (レイヤー重ね) を正しく描けるようにする。** 主因はサニタイザの名前空間宣言漏れで、
   直すのは `svgSanitize.ts` の 1 行。そのうえで単位・空レイヤー・レイヤー種別を扱う。
2. **実基板の見た目 (JLCPCB のレジスト色) を足す。** `pcb-stackup` を入れる。

`pcb-stackup` は `gerber-to-svg` と同じ tracespace 4.2.x 系で、**1 回のパースで両方まかなえる**:
`stackup.top.svg` / `stackup.bottom.svg` が実基板の合成、`stackup.layers[]` が種別・面つきの
per-layer コンバータ。今は「レイヤー重ねモードのために自前で合成」しているところを、
「1 回パースして 2 通りに描く」に変える。パース回数はむしろ減る。

`whats-that-gerber` を直接使うのは、パースする前にファイル名で捨てるものを決めるため。

### 色の渡し方 (要注意)

`pcb-stackup` は色を `<defs>` 内の `<style>` に `.<id>_fr4 { color: ... }` の形で書く。
`sanitizeSvgMarkup` は `<style>` を落とす — インライン SVG の `<style>` は**文書全体に効く**ので、
落とすのは正しい。なので色は別ルートで渡す:

- `pcbStackup` に **固定の `id`** (`pcbv`) を渡してクラス名を確定させる
- `src/viewers.css` に `.pcb-board .pcbv_sm { color: var(--pcb-sm); opacity: var(--pcb-sm-opacity) }` を 7 本書く
- 選んだ色は custom property としてラッパに inline で載せる

色の切り替えが custom property の差し替えだけになるので、**再パースも再サニタイズも起きない**。
合成基板で `<use>` 71 個・`<mask>` 3 個が残り `<style>` だけが落ちることは実測済み。

### 描画モード

| モード | 中身 | 既定 |
| --- | --- | --- |
| 基板 (board) | `stackup.top/bottom.svg`。JLCPCB のレジスト色 7 色 × 表面処理 2 種、表裏切替 | レジスト層があるとき |
| レイヤー (layers) | 種別ごとの色で重ねる。表示/非表示はレイヤーごと | レジスト層が無いとき |

**同時に 1 枚しか DOM に置かない**。`id` を固定した結果 `url(#...)` の参照 id も固定なので、
2 枚あると参照が壊れる。

レイヤーモードの `mix-blend-mode: screen` と固定の暗いステージ (`--media-ground`) は**今のまま**。
現行ファイルのコメントが理由を書いているとおり、加算合成は暗い地の上でしか成立しない。
通常アルファと見比べたが、裏面ベタが手前を覆って他が読めなくなるので screen のほうが良い。

## 段

| 段 | 内容 | 状態 |
| --- | --- | --- |
| 0 | `pcb-stackup` / `whats-that-gerber` を追加、`optimizeDeps.include` に載せる | ✅ |
| 1 | `svgSanitize.ts` に `xmlns:xlink` を宣言する (主因) | ✅ |
| 2 | `gerber/gerberStack.ts` — 除外判定・Excellon 判定・単位・合成変換・並び (純ロジック) | ✅ |
| 3 | `gerber/pcbColors.ts` — JLCPCB のレジスト 7 色 / 表面処理 2 種 / 種別色 | ✅ |
| 4 | `GerberViewer.tsx` を書き直す — 2 モード・表裏・色・レイヤー一覧・パン/ズーム | ✅ |
| 5 | `viewers.css` に `.pcb-board` の 7 本を足す | ✅ |
| 6 | i18n (ja / en) | ✅ |
| 7 | バックエンド `scan_zip_for_gerber` の拡張子表と除外 | ✅ |
| 8 | テスト — `gerberStack` の単体、`viewerColors` の許可リスト更新 | ✅ |
| 9 | 検証 — lint / tsc / vitest / headless Chrome で実描画 | ✅ |

## 段ごとの中身

### 段 1 — サニタイザ

`sanitizeSvgMarkup` が断片を包み直す `<svg>` に `xmlns:xlink` を足すだけ。
呼び出しは GerberViewer 1 か所なので影響範囲は閉じている。
**なぜ必要かをコメントに残す**。消すと銅箔が全部消えるのに、消えたことが画面に出ない。

### 段 2 — `gerber/gerberStack.ts`

DOM に触らない純ロジックだけを置く (vitest は node 環境のため)。

- `isIgnoredEntry(path)` … `__MACOSX/`、`._` 始まり、`.DS_Store`、末尾 `/`
- `looksLikeExcellon(text)` … `M48` ヘッダ、`T\d+`、`%` 単独行、`G90`。README.txt を弾く
- `unitScale(target, source)` … `in`/`mm` の 25.4
- `overlayTransform(converter, targetUnits, box)` … `translate(0, C - s*L) scale(s)`
  - `L = vb[3] + 2*vb[1]` はそのレイヤー自身の Y 反転定数 (native 単位)
  - `C = 2*box[1] + box[3]` は全体の Y 反転定数 (target 単位)
  - 導出: 内側の `g` が `y1 = L - y` を作るので、`scale(s)` 後に `C - s*L` だけずらすと `C - s*y` になる
- `OVERLAY_ORDER` … `soldermask, solderpaste, copper, drill, silkscreen, outline` (外形が一番上)。
  同じ種別なら裏面を先に
- `isRenderable(layer)` … `converter.units` が空でなく `converter.layer.length > 0`

### 段 3 — `gerber/pcbColors.ts`

JLCPCB のレジスト 7 色 (green / red / yellow / blue / white / black / purple) と
表面処理 2 種 (HASL 銀 / ENIG 金)。白・黄のときシルクは黒に落とす。
レイヤーモードの種別色 (銅は表赤/裏青、内層は紫、レジスト、シルク、ペースト、外形、ドリル) も同居させる。

**色リテラルはここに集める**。`viewerColors.test.ts` の許可リストは
`GerberViewer.tsx` → `gerber/pcbColors.ts` に**付け替える** (残ると stale で落ちる)。

### 段 4 — `GerberViewer.tsx`

- `richMetadata.gerber_files` を `isIgnoredEntry` で削り、**並列に** fetch
- `.txt` は取得後に `looksLikeExcellon` で判定、外れたら捨てる
- `pcbStackup(layers, { id: 'pcbv' })` を 1 回
- 基板モード: 選んだ面の `svg` からルート `<svg>` を外し、サニタイズして注入。
  外側の `<svg>` に `stackup.top.viewBox` と実寸 `width`/`height` と `preserveAspectRatio` を付ける (研究 5)
- レイヤーモード: `stackup.layers` を `isRenderable` で削り、`OVERLAY_ORDER` で並べ、
  `gerberToSvg.render(converter, { id })` → ルートを外す → サニタイズ → `overlayTransform` の `<g>` で包む
- パン/ズーム: 外側 `<svg>` の viewBox を state で持ち、ホイールで拡大・ドラッグで移動・ダブルクリックで戻す。
  `.vw-stage--grab` は既存
- 描けたレイヤーが 0 なら今のエラー面

### 段 7 — バックエンド

`scan_zip_for_gerber`:

- 内層 `g1`〜`g16`、ペースト `gtp`/`gbp`、外形別名 `gko`、Eagle `cmp`/`sol`/`stc`/`plc`/`stp`/`crc`、
  `ger`、`pho`、`gpt`/`gpb`、`gd1`、`nc`、`tap`、`exc` を足す
- `__MACOSX/` と `._` 始まりと `.DS_Store` を弾く (弾かないと `copper top` として拾われる)
- `has_gbr` の条件は今のまま (`.txt`/`.pcbdoc` 以外が 1 つ以上) — ドリルだけの zip を
  ガーバー扱いにするのは許容。フロント側が「描けるレイヤーが無い」を出す

## 検証

再現用の合成基板を作るところから (実ファイルが手元に無い)。2 層 40 x 25 mm、
`%FSLAX46Y46*%` / `%MOMM*%`、パッド 16・トレース 3 本・裏面ベタ・両面シルク・ペースト・外形、
**ドリルだけインチ**、それに README.txt。

1. `lxc exec rag-system-dev -- bash -lc 'cd /opt/rag-system/apps/frontend-web && pnpm test'`
2. ホストで `node_modules/.bin/tsc -p tsconfig.app.json --noEmit` と eslint
3. headless Chrome に本物のコンポーネント (バンドル) を読ませて描画を見る。
   見るのは (a) パッドとドリルが出ること、(b) インチのドリルが 25.4 倍で正しく重なること、
   (c) レジスト 7 色が切り替わること、(d) 裏面が左右反転すること
4. バックエンドは合成基板を zip にして `scan_zip_for_gerber` の単体テスト

## やらないこと

- `.pcbdoc` (Altium バイナリ) の中身は読まない。今も読んでいない
- 内層の色分けは「内層」1 色。層番号までは見ない
- ~~JLCPCB の「マルチカラーシルク」(フルカラー印刷サービス) は**ガーバーに情報が無い**ので対象外~~
  → **2026-09-21 訂正**: 情報は入っている (`.FCTS` / `.FCBS` / `.FCBO`)。ただし JLCPCB の鍵で
  暗号化されているので絵柄は出せない。`docs/AI/plan/done/gerber-colorful-silkscreen-2026-09-21.md`。
  この段で言う色はレジスト色と表面処理
