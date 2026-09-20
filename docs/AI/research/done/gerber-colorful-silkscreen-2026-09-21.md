# JLCPCB マルチカラーシルク (FCTS / FCBS) の中身と、ビュワーが落ちる理由 (2026-09-21)

調査だけ。直し方は `docs/AI/plan/done/gerber-colorful-silkscreen-2026-09-21.md`、
入った修正は `docs/AI/prs/gerber-colorful-silkscreen-2026-09-21.md`。

前提: `docs/AI/research/done/gerber-viewer-2026-09-20.md` で
「マルチカラーシルクはガーバーに情報が無いので対象外」と書いたが、**これは誤りだった**。
情報は入っている (ただし暗号化されている)。ここで訂正する。

実物は dev の `Gerber_UNO-TH_Rev3e_2026-09-19.zip` と `Gerber_PCB1_2026-09-19.zip`
(どちらも EasyEDA Pro v3.2.149 出力)。

## 1. どのファイルが増えるか

EasyEDA Pro でカラーシルクを使うと、通常のガーバーに加えて 4 つ出る。

| ファイル | 中身 | 形式 |
| --- | --- | --- |
| `Fabrication_ColorfulTopSilkscreen.FCTS` | 表のカラー絵柄 | **暗号化** |
| `Fabrication_ColorfulBottomSilkscreen.FCBS` | 裏のカラー絵柄 | **暗号化** |
| `Fabrication_ColorfulBoardOutlineLayer.FCBO` | カラー用の外形 | **暗号化** |
| `Fabrication_ColorfulBoardOutlineMark.FCBM` | 位置合わせマーク | **ふつうの RS-274X** |

`FCBM` だけ平文。先頭は `G04 Layer: Fabrication_ColorfulBoardOutlineMark*`。

あわせて EasyEDA Pro は `.GDL` (図面)、`.GDD` (ドリル図)、`.GCL` (カスタム層) も出す。
これらも**平文の RS-274X**。`FlyingProbeTesting.json` は基板データではない。

## 2. FCTS / FCBS / FCBO は復号できない

実測: エントロピー **7.9997 bits/byte** (256 値すべて出現)、既知の圧縮マジックなし、
繰り返し鍵 XOR の周期性なし (最良の一致指数 0.00393 ≒ 一様乱数の 0.0039)。
zlib / raw deflate / gzip / bz2 / lzma をオフセット 0〜64 で試して全滅。

公開されている解析 (https://gist.github.com/ArcaneNibble/9c4693be4a51c113bc6fefbf55d256ba)
によると構造は:

```
[0:256]    RSA-2048 (OAEP / SHA-256) で包んだ AES-128 鍵
[256:512]  同じく包んだ GCM nonce
[512:-16]  AES-128-GCM の暗号文 (復号すると XML)
[-16:]     GCM 認証タグ
```

実ファイルの寸法と整合する (FCTS 627,389 バイト → 本体 626,861、FCBO 2,280 → 1,752)。
**秘密鍵は JLCPCB しか持っていない**ので、こちら側で絵柄を出す方法は無い。

JLCPCB のヘルプ記事自体には拡張子も形式も書かれていない (「Gerber zip に含まれる」とだけ)。

## 3. 今のビュワーはこの zip で壊れる

`whats-that-gerber` は**名前だけ**で種別を決めるので、暗号化ファイルを次のように誤判定する:

```
drill    all   Fabrication_ColorfulTopSilkscreen.FCTS
drill    all   Fabrication_ColorfulBottomSilkscreen.FCBS
outline  all   Fabrication_ColorfulBoardOutlineLayer.FCBO
```

- `drill` は基板に**穴として打ち抜かれる**
- `outline` は基板を**クリップする** (`useOutline`)

つまり通れば描画が壊れうる。実際にはその前に落ちる。実ファイルで `pcbStackup()` に
全部渡すと:

```
Error: cannot parse coordinate with format undefined
    at gerber-parser/lib/parse-coord.js:25
    at Parser._transform (gerber-parser/lib/parser.js:76)
```

これは **stream の中からの throw** で、`pcbStackup()` が返した promise は
**reject されない**。ブラウザでは unhandled error になり、`await` が永久に返らない
→ **ローディングのまま固まる**。

`.FCTS/.FCBS/.FCBO` を除くと同じ基板が **17 レイヤー / 187 ms** で通る。

## 4. ついでに分かったこと

- **`Gerber_BottomSilkscreenLayer.GBO` は中身が空** (992 バイト、`units: ''`、形状 0)。
  前回入れた `isRenderable` が正しく落としている。
- **`Gerber_PCB1` の基板は原点から遠い** (viewBox が `71521 -44674 38060 86554`、
  つまり x=71.5mm から)。前回「原点を含まない基板では空レイヤーが外接矩形を壊す」と
  書いた条件そのもので、実基板で起きうることが確認できた。
- **`Gerber_DrillDrawingLayer.GDD` は基板の外まで描く** (253.44 x 58.84 mm に対し基板は 68.58 mm)。
  穴の凡例表が横に置かれるため。`GDL` / `GCL` も注記で、基板そのものではない。
- `GDL` / `GDD` / `GCL` は `whats-that-gerber` が型を返せない (`null`) ので、
  レイヤー一覧では全部「その他」になる。
- 外形候補が 2 つある (`GKO` と `FCBM`) が、`sort-layers` は `GKO` を選ぶ。
- 2 枚とも上下に**捨て板 (パネルのレール)** が付いており、外形の寸法
  (UNO-TH で 68.6 x 68.5 mm) はそれを含んだ正しい値。基板本体だけの寸法ではない。
