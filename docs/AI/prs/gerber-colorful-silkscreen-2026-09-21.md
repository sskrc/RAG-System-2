# JLCPCB マルチカラーシルクの zip に対応する (2026-09-21)

事実: `docs/AI/research/done/gerber-colorful-silkscreen-2026-09-21.md`
方針: `docs/AI/plan/done/gerber-colorful-silkscreen-2026-09-21.md`
前提: `docs/AI/prs/gerber-viewer-2026-09-20.md`

## 前回の記述を訂正する

2026-09-20 の記録に「JLCPCB のマルチカラーシルクはガーバーに情報が無いので対象外」と書いたが、
**誤り**。EasyEDA Pro は `.FCTS` / `.FCBS` / `.FCBO` / `.FCBM` を出力していて、情報は入っている。
ただし前 3 つは JLCPCB の RSA 鍵で包んだ AES-128-GCM の暗号文なので、**復号はできない**
(結論は同じだが理由が違う)。

## 何が起きていたか

**マルチカラーシルクの zip を開くとビュワーが固まっていた。**

`whats-that-gerber` は名前だけで種別を決めるので、暗号化ファイルを `FCTS`/`FCBS` → `drill`、
`FCBO` → `outline` と誤判定する。ドリルは基板に穴として打ち抜かれ、外形は基板をクリップするので、
通れば描画そのものが壊れる。実際にはその前に `gerber-parser` が
`cannot parse coordinate with format undefined` を **stream の中から throw** する。
これは `pcbStackup()` の promise を reject しないため、`await` が永久に返らず
**ローディングのまま固まる**。

同時に、平文なのに拾えていなかったレイヤーがあった: `FCBM` (位置合わせマーク)、
`GDL` (図面)、`GDD` (ドリル図)、`GCL` (カスタム層)。

## 直したもの

### 暗号化レイヤーを二段で止める

`gerber/gerberStack.ts`:

- `isEncryptedColorLayer` … `fcts`/`fcbs`/`fcbo` を拡張子で分類。**`fcbm` は入れない**
  (名前は似ているが平文の RS-274X で普通に描ける)
- `colorSilkscreenRole` … 表 / 裏 / 外形のどれかを返す (一覧のラベル用)
- `looksLikeGerberText` … 二段目。取得したテキストがパーサの食える ASCII か見る。
  `response.text()` は UTF-8 復号なのでバイナリは U+FFFD の塊になる。
  **カラーレイヤー以外の未知のバイナリも**これで止まる

`GerberViewer.tsx` にパース全体のタイムアウト 30 秒。stream からの throw が promise を
reject しない以上、最後の砦は時計しかない (実基板は 187 ms)。

### 出せない理由を画面で言う

暗号化レイヤーは**取得もしない** (UNO-TH では 2.8 MB 中 2.6 MB)。そのうえで両モードの
パネルに錠前つきの行 (カラーシルク 表 / 裏 / カラー外形) と理由文を出す。
絵柄しか入っていない zip には専用の文言を出す。

### 注記レイヤー

`GDL`/`GDD`/`GCL` は `whats-that-gerber` が型を返さないので 4 行とも「その他」になっていた。
拡張子から `document` / `drilldrawing` / `custom` と名前を付け、**既定で非表示**にした。
`GDD` は穴の凡例を基板の外 (253 mm に対し基板 68.6 mm) に描くので、既定で出すと描画不良に見える。

### バックエンド

`GERBER_EXTS` に `gdl`/`gdd`/`gcl`/`fcbm`/`fcts`/`fcbs`/`fcbo` を追加。
暗号化 3 本は `AMBIGUOUS_EXTS` にも入れた (絵柄しか無い zip は「基板」ではない)。
実基板の `gerber_files` は **10 → 21 件**になった。

## 検証

dev の実基板 2 枚 (どちらも EasyEDA Pro v3.2.149 のカラーシルク出力) を新バックエンドで
再アップロードし、headless Chrome + CDP で実画面を操作。

| | Gerber_UNO-TH_Rev3e | Gerber_PCB1 |
| --- | --- | --- |
| 修正前 | **固まる** (promise が返らない) | 同左 |
| 修正後 | 3.0 秒で描画 (ページロード込み) | 3.0 秒 |
| 取得 | 18 / 21 件・799 KB (2.8 MB 中) | 16 / 19 件・477 KB |
| 暗号化 3 本 | **取得なし** | **取得なし** |
| 描画 | `use` 541 / `path` 301 | `use` 975 |
| 寸法 | 68.6 x 86.5 mm (捨て板込み) | 38.1 x 86.6 mm |

- 錠前行 3 つと理由文が両モードに出ることを確認
- 注記 4 行が `図面` / `ドリル図` / `カスタム層` x2 と表示され、既定でオフ。
  基板外の凡例が消えた
- `Gerber_PCB1` は **viewBox が `71521 -44674 38060 86554`**、つまり原点から 71.5 mm 離れた
  座標系。前回「原点を含まない基板では空レイヤーが外接矩形を壊す」と書いた条件そのもので、
  `isRenderable` が効いていることを実基板で確認できた
- `Gerber_BottomSilkscreenLayer.GBO` は中身が空 → `1 件を除外` と表示

`pnpm vitest run` 518 passed / `cargo test --lib` (metadata_extractor 8 件) / `tsc` クリーン /
`eslint src` 0 エラー。

## 残っていること

- **絵柄そのものは出せない**。JLCPCB の秘密鍵が要る。鍵の入手・回避は追わない
- 復号後は XML らしい (上記 gist) が、スキーマは未公開
- 外形が 2 本 (`GKO` と `FCBM`) 一覧に並ぶ。`sort-layers` は `GKO` を選ぶので描画は正しいが、
  一覧の見た目は重複している
- Eagle の `.drd` 誤判定 (前回からの持ち越し) は未確認のまま
