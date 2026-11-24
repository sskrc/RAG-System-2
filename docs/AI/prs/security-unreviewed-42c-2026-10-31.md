# DXF・3MF の予算、3D ビューアの読む側、FIT の値 (42c)

方針: [security-leftovers-fixes-2026-10-30.md](../plan/done/security-leftovers-fixes-2026-10-30.md) の 42c。
調査: [security-leftovers-remaining-2026-10-31.md](../research/done/security-leftovers-remaining-2026-10-31.md) の 42。

## 1. DXF の展開の予算 (欠陥)

- `dxfWalk.ts` の予算は、ブロックを展開して描くエンティティを 1 個 1 と数えていた (上限 50 万)。
  ポリラインやスプラインの点は数えない。1 つの長いポリラインだけのブロックを多数の INSERT で並べると、描くたびに (パンとズームの 1 段ごとに) 線分が桁違いに増えた。
- 展開したエンティティの費用を、エンティティ 1 + 頂点の数 + 制御点の数にした (`entityCost`)。上限は 300 万 (`MAX_DXF_EXPANDED`)。普通の図面の読みは変わらない。
- 試験 (`dxfWalk.test.ts`): 1 万点のポリラインのブロックを 1,000 回挿すと打ち切られる (直す前は打ち切られない)。点が少ないブロックを 2 万回挿すのは打ち切られない。

## 2. 3MF の展開の予算 (欠陥)

- `threeMfAssembly.ts` の予算は、シーンの節 (グループとメッシュ、複製を含む) だけを数えていた (上限 5 万)。
  複製は形を共有するが、描くたびに三角形の数だけ描かれる。三角形の多い部品を数千回参照すると、節の数は少ないまま描く量が桁違いになった。
- 三角形の予算 (`MAX_3MF_TRIANGLES`、400 万、複製を含めて数える) を足した。
  部品を作る前に、その部品の三角形数 (`Mf3ObjectLike.triangles`、`ThreeDPreview` が `tris.length` を渡す) を引き、断られたメッシュは作らない。複製は、作った木の三角形数を引く。
- 試験 (`threeMfAssembly.test.ts`): 1 万三角形の部品を 2,000 回参照すると打ち切られる。5,000 万三角形の部品は `buildMesh` を呼ばずに断られる。直す前は、どちらも打ち切られない。
- 残したこと: zip の展開後の大きさと、1 つの `.model` の頂点・三角形の総数は、パーサの側で数えていない (`JSZip` と `DOMParser` が先に読む)。

## 3. 3D ビューアの「読む側」の捜索 (欠陥 1 件)

SE-46 は、書く側 (FBX と USD の読み込みが `__proto__` を書く) を塞いだ。読む側の捜索は、ファイルが選ぶ名前で、ふつうのオブジェクトから値を引く所を探した。

- 欠陥: 分子ビューア (`Specialized/molecule/`) の表 (`BOND_TYPES`・`VDW`・`CPK`・`ION_RESIDUES`・`CLASS_OF`・`V2000_CHARGE`) は `{...}` の連想表で、`constructor`・`toString` や `Object.prototype` に置かれた値にも答える。
  MOL2 の結合の種類 (ファイルの語を小文字にしたもの) は `BOND_TYPES[...] ?? 1` で引かれ、`constructor` と書かれた結合の次数が関数になった (`??` は、値が在れば置き換えない)。
  ほかの表は鍵が正規化されたものが多いが、同じ形で、ページの `Object.prototype` に何かが置かれたときに値を取り違える。
- 直し: `table()` (`molecule/elements.ts`) で、プロトタイプのない表にした。自分の項目にだけ答える。
- USDZ の `assets` (zip の項目の名前が鍵) も、composer に渡す前にプロトタイプのない表にした (`usdImport.ts`)。composer が画像を引く名前はファイルが決める。
- 試験 (`molecule/__tests__/lookupTables.test.ts`): `constructor` などの結合の種類が単結合になる、`Object.prototype` に置いた値を表が返さない、自分の項目は従来どおり引ける。`table` を素の連想表に戻すと 2 件が落ちる。
- 読んで欠陥なしとしたもの: `ThreeDPreview.tsx` の 3MF の読み込み (表は `Map`)、`voxParser.ts`・`X3dPreview`・`stepImport` (表の引きにファイルの語を使わない)、FBX の名前の事前検査 (`fbxReservedNames.ts`、SE-46)。three の各ローダーの内側は three の持ち物で、ここでは見ていない。

## 4. fit-file-parser が書いた値を読む所 (欠陥 1 件)

- パーサは worker の中で動き、ページへは構造化複製で数値と文字列だけが戻る (SE-45)。worker の中の読みは、同じファイルが書いた領域なので、新しい境界ではない。
- ページ側 (`GeoMapPreview.tsx` の `parseFitDocument`) は、`'sport' in firstSession` と点の分割代入で、自分の持ち物でない名前も、プロトタイプの連鎖から読んでいた。
  `fitShape.ts` の `fitShapeOf` に分け、自分の項目 (`Object.hasOwn`) だけを読む形にした。
- 試験 (`fitShape.test.ts`): 普通の答えの読み、`Object.prototype` に `lat`・`sport`・`recordCount`・`points` を置いても取らない。
- 残したこと: `sessions` はそのまま JSON にして「元のテキスト」に出す (ファイルの大きさに比例し、止める上限はない)。

## 確かめたこと

- `vitest run` の `Viewers` 全体 1,111 件 (2 件が負荷で落ち、単独では通った)、`dxfWalk`・`threeMfAssembly`・`molecule`・`fitShape` が通る。tsc 0 件。eslint は触った所で 0 エラー。
- 42b の `scratchExtensionGate.test.ts` の型の誤りも、ここで直した (試験の中だけ)。
