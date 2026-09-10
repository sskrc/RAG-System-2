# KiCad ビューアの不具合 (2026-09-10)

実ファイル (KiCad 公式 demos の `pic_programmer` / `video`、file format 8.0 / 9.0 / 10.0)
をヘッドレス描画ハーネスに通して確認した不具合と、その対応状況。

手書き fixture (`ic/__tests__/fixtures/`) は KiCad 6/7 相当の書き方だったため、
8.0 以降でのフォーマット変更を一切踏んでいなかった。

| # | 症状 | 影響範囲 | 状態 |
|---|------|----------|------|
| 1 | フットプリントの **リファレンス記号 (R1/C1…) と値がシルクに一切出ない** | KiCad 8.0 以降で保存した全ボード | ✅ |
| 2 | `${REFERENCE}` などの **テキスト変数が未展開のまま**そのまま描画される | 同上 (F.Fab の既定テキスト) | ✅ |
| 3 | **B.Cu が内層より上に描かれる** / 内層の色がずれる | KiCad 9.0 以降の多層ボード | ✅ |
| 4 | **ネット一覧が空・ネット強調が効かない** | KiCad 10.0 (file format 20260206~) | ✅ |

## 原因

1. KiCad 8.0 でフットプリントのテキストが `(fp_text reference "R1" …)` から
   `(property "Reference" "R1" (at …) (layer …) (effects …))` に変わった。
   `kicadPcb.ts` の `parseFP` はこの `property` を「KiCad 9 field: not drawn」として
   明示的に読み飛ばしていた。
2. `${REFERENCE}` / `${VALUE}` / `${TITLE}` などの KiCad テキスト変数は
   ファイルには未展開で保存され、表示時に解決する仕様。解決処理が無かった。
3. KiCad 9.0 でレイヤ番号が振り直された (B.Cu が 31 → 2、内層が 4, 6, 8 …)。
   `cuIndex()` が `(layers …)` の生の番号を旧採番として解釈するため、
   描画順と内層パレットの添字が狂う。
4. KiCad 10.0 でネット番号が廃止され、`(net 12 "GND")` → `(net "GND")` の
   名前直書きになり、ボード先頭のネット表も無くなった。`parseInt("GND")` が
   NaN になり `PcbDoc.nets` が空のままだった。

## 修正 (2026-09-10)

- `kicadSexpr.ts`: `expandVars()` を追加 (`${…}` の解決、未知の名前はそのまま残す)。
- `kicadPcb.ts`
  - `parseFP` が位置付きの `property` を `shape()` に流すようになった (`(at)` を
    持たないものはメタデータなので従来どおり描かない。`(hide yes)` も従来どおり)。
  - `varOf()` でボード側 (`TITLE` / `REVISION` / `ISSUE_DATE` / `COMPANY` /
    `PAPER` / `FILENAME` / `PROJECTNAME` / `LAYER` / `COMMENT1..9`) と
    フットプリント側 (`REFERENCE` / `VALUE` / `FOOTPRINT_NAME` /
    `FOOTPRINT_LIBRARY`) を解決。
  - `cuIndex()` は名前を優先し、id は file format version で正規化する。
  - `netRef()` が数値コードと名前直書きの両方を受け、名前は合成コードに
    インターンする。ネット表が無いファイルでもパッドの記述から表が埋まる。
- `kicadSch.ts`: 自由テキストとシンボルフィールドでも同じ変数展開を行う。
- テスト: `fixtures/kicad9.kicad_pcb` / `kicad10.kicad_pcb` / `kicad9.kicad_mod` を追加し
  `kicad.test.ts` を 42 → 57 件に (修正前は新規分の 10 件が落ちる)。

## 残っている既知のギャップ

- **ユーザー定義のテキスト変数**は `.kicad_pro` 側にあるため、ボードや回路図を
  単体で開いたときは展開できず `${MY_VAR}` のまま出る (KiCad 自身も
  プロジェクト無しでは同じ表示)。`parseProject()` は `textVars` を既に読めるので、
  兄弟ファイルの `.kicad_pro` を読みに行けば解決できる。
- **階層シートのインスタンス別リファレンス** (`(instances …)`) は未対応。
  同じ `.kicad_sch` を 2 箇所から参照している場合、両方に同じ記号が出る。
- KiCad 10 の `.kicad_pcb` はまだ開発版フォーマット (20260206) で確認したもの。
