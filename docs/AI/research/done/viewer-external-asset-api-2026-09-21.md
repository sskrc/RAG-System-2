# 3D ビューアが外部テクスチャを取りに行く先が間違っている (2026-09-21)

`ThreeDPreview` / `MMDPreview` / `X3dPreview` が、モデルファイルの中に書かれた外部参照
(テクスチャ・`.mtl`・`.bin`・`.sym`) を解決するときに叩いている API の調査。**修正方針は
`plan/done/viewer-relative-asset-resolution-2026-09-21.md` に分けて書いた。**

## 結論

誤りは 2 層ある。

1. **ほとんどのローダに `LoadingManager` を渡していない。** three.js は相対参照を
   「モデルの URL の最後の `/` まで」に対して解決するので、参照先が
   `/api/fs/files/textures/body.png` になる。これは `files/:uuid/:filename`
   (uuid = `textures`) にマッチして 404 になる **存在しない API 呼び出し**で、
   共有リンクでは `/api/v1/public/shares/<token>/textures/body.png` になる。
2. **渡している 3 か所も、「パス解決」を「ディレクトリ一覧 API」で代用している。**
   `/api/fs/metadata/:ino/children` で親フォルダを列挙し、名前 → uuid の表を作って
   `setURLModifier` で差し替える。これは一覧 API の用途違いで、後述の 4 つの限界が全部ついてくる。

## 形式ごとの現状 (ThreeDPreview.tsx)

| 形式 | 行 | 外部参照の解決 | 結果 |
| --- | --- | --- | --- |
| `glb` | 442 | 無し | 自己完結なので実害なし |
| `gltf` (分離) | 442-446 | **無し** | `.bin` もテクスチャも `/api/fs/files/<相対パス>` を叩いて 404。**モデルが出ない** |
| `dae` | 447-463 | 一覧 API + `setURLModifier` | フォルダ直下のテクスチャのみ |
| `obj` | 464-517 | `mtllib` だけ一覧 API で解決 (489-500) | `.mtl` は当たるが、**`.mtl` の中の `map_Kd` は `MTLLoader` に manager が無く** (501) 404 |
| `fbx` | 518-522 | **無し** | 埋め込みテクスチャなら映る。外部参照は 404 |
| `3ds` | 567-571 | **無し** | `.3ds` は必ずテクスチャが外部なので 404 |
| `vrm` | 591-597 | **無し** | VRM は自己完結なので実害なし |
| `usdz` | 573-590 | **無し** | zip 内なので実害なし |
| `pmx` (MMDPreview) | 310-338 | 一覧 API を**再帰**で 3 階層 | 認証時は当たる。共有時は直下のみ |
| `x3d` (X3dPreview) | 37 | 一覧 API + data: URL 埋め込み | フォルダ直下のみ |

`stl` / `ply` / `pcd` / `xyz` / `vtk` / `3mf` は外部参照を持たないので対象外。

## 一覧 API が解決器として不適な理由

`buildChildrenUrl` ([fileUrls.ts:49](../../../../apps/frontend-web/src/components/FileExplorer/Viewers/Common/fileUrls.ts#L49)) は
認証時 `metadata/:ino/children`、共有時 `shares/:token/content?uuid=<dir>` を返す。

1. **共有リンクでは再帰できない。** 共有の一覧は `{name, is_dir, file_uuid}` で
   **inode id を返さない**。MMD の再帰はサブフォルダを `item.ino` で辿るので、
   共有では 1 階層目で止まる。`tex/` のテクスチャは出ない (remaining.md §35 の縮退動作)。

   > **訂正 (2026-09-21, dev で実測)**: remaining.md §35 の「ディレクトリに uuid も無いため
   > 再帰不可」は**不正確**。`file_uuid` は blob の id
   > ([metadata_store_sqlite.rs:245](../../../../apps/backend-rs/src/stores/metadata_store_sqlite.rs#L245)
   > の `i.blob_id`) だが、**ディレクトリにも付いている** (`mkdir` が `new_inode` に uuid を渡す。
   > dev で `metadata/uuid/<textures の uuid>` が 200 で Directory を返す)。共有の一覧もそれを
   > 返しているので、**uuid を辿る作りに直せば再帰はできた**。原理的な壁ではなくフロントの作りの
   > 問題で、直したとしてもフォルダごとに 1 リクエストと下の 3. の重さがそのまま掛かる。
2. **階層が深いと諦める。** MMD の再帰は `depth > 3` で打ち切り
   ([MMDPreview.tsx:108](../../../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/MMDPreview.tsx#L108))。
   PMX は `tex/`, `spa/`, `toon/` を掘るので 3 では足りないことがある。
3. **一覧 API が重い。** `get_children` は 1 ページ最大 10,000 件
   ([files.rs:1169](../../../../apps/backend-rs/src/api/files.rs#L1169)) を返し、**ページ内の
   サブディレクトリ全部に再帰サイズ計算を走らせる** ([files.rs:1198](../../../../apps/backend-rs/src/api/files.rs#L1198))。
   テクスチャ 1 枚の名前を uuid に直すために、フォルダ全体のメタデータと再帰サイズを取っている。
   しかもフロントは `offset` / `limit` を渡していないので、1 万件を超えるフォルダでは黙って取りこぼす。
4. **basename 総当たりで別物に当たる。** `referenceCandidates`
   ([siblings.ts:70](../../../../apps/frontend-web/src/components/FileExplorer/Viewers/Common/siblings.ts#L70))
   はフルパスとファイル名の両方を鍵にするので、`tex/body.png` と `spa/body.png` が同名なら
   先に索引された方が両方に使われる。**間違ったテクスチャが貼られても誰も気づかない。**

加えて、解決のために `parentIno` を全ビューアに prop で配線する必要があり、MMD は prop が無いとき
`metadata/uuid/:uuid` を引いて親を取り直している ([MMDPreview.tsx:139-150](../../../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/MMDPreview.tsx#L139))。

## 正しい形はすでに共有側にある

共有の content エンドポイントは **`?path=` で共有ルートからの相対パスを 1 リクエストで解決する**
([shares.rs:1083](../../../../apps/backend-rs/src/api/shares.rs#L1083))。段ごとに
`check_visible` を通し、`.` / `..` を弾き、ファイルの下には降りない。アルバム共有 (合成ディレクトリ)
も `share_lookup` 経由で同じ扱いになる。

ただし `share_scope::resolve_inode` ([shares.rs:1229](../../../../apps/backend-rs/src/api/shares.rs#L1229))
は **`uuid` と `path` が排他**で、`uuid` があれば `path` を見ない。ビューアは自分の共有ルートからの
パスを知らない (持っているのは `fileUuid` と `shareParentUuid` だけ) ので、この形のままでは使えない。

**認証側には相対パス解決 API が無い。** `/api/fs` 配下にあるのは ino/uuid 指定の
`metadata/:ino`, `metadata/uuid/:uuid`, `metadata/:ino/children`, `files/:uuid` だけで、
`files/:uuid/:filename` は Content-Disposition 用のファイル名ヒントであって解決ではない。

## 副次的に見つかったもの

- **`PlaylistPreview` (328)・`EcadPreview` (275)・`XschemPreview` (108) は共有リンクで何も解決できない。**
  一覧の行を `kind === 'File'` で判定しているが、共有の一覧は `is_dir` を返す。
  `normalizeChildrenListing` はまさにこの差を吸収するために作られたのに、この 3 つは通っていない。
- `ThreeDPreview` の obj 経路は一覧を 2 回引く (209 のリゾルバ用と 489 の `mtllib` 用)。
- X3D は sandbox iframe に data: URL で埋め込む方式なので、**解決が API 1 本になっても
  「取ってきて埋める」部分は残る** (取得先だけが変わる)。
