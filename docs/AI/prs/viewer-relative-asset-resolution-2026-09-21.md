# 外部参照を「基準ファイル + 相対パス」1 本で解決する (2026-09-21)

調査: [research/done/viewer-external-asset-api-2026-09-21.md](../research/done/viewer-external-asset-api-2026-09-21.md)
方針: [plan/done/viewer-relative-asset-resolution-2026-09-21.md](../plan/done/viewer-relative-asset-resolution-2026-09-21.md)

モデル・文書の中に書かれた外部参照 (テクスチャ / `.mtl` / `.bin` / `.sym` / markdown の画像 /
HTML の CSS) の解決を、**ディレクトリ一覧 API + 名前表**から
**「基準ファイルの uuid + そこからの相対パス」1 リクエスト**に置き換えた。

## バックエンド

- **新設** `GET /api/fs/files/:uuid/relative?path=tex/body.png`
  ([files.rs](../../../apps/backend-rs/src/api/files.rs))。基準ファイルのディレクトリから段歩きし、
  段ごとに `check_visible`、最後は既存の `get_file_content_impl` に委譲 (ETag / Range /
  Content-Type をそのまま継承)。`files/:uuid/:filename` (ファイル名ヒント) と静的セグメントで共存する。
- **`..` は許す。** OBJ/MTL と PMX が実際に `..\tex\body.png` と書く。代わりに
  段数上限 32 / 絶対パス拒否 / ファイルの下への潜り込み拒否を入れ、封じ込めは段ごとの
  `check_visible` で担保する。段数は歩く前に数える (「参照が壊れている」がツリーの形に依存しないように)。
- **共有の `content`**: `uuid` と `path` が排他だったのをやめ、両方あるときは
  「uuid を封じ込め確認 → その親から `path` を歩く」に
  ([shares.rs](../../../apps/backend-rs/src/api/shares.rs))。ビューアは共有ルートからのパスを
  知らないので、基準がモデル自身でないと届かない。
  - 封じ込めは `ensure_under_share_root` に切り出し、uuid 経路と相対経路の両方で使う
    (アルバム共有の合成ディレクトリも従来どおり一覧照合で通す)。
  - **単体ファイル共有は相対解決を拒否** (400)。「この 1 ファイルだけ」の意思表示なので、
    親から解決すると隣が漏れる。
- テスト: `api::files` 3 本 + `api::shares` 4 本。API テストの `ApiState` 生成は
  `api/test_support.rs` に共有化した。`cargo test --lib` 425 passed。

## フロント

- `Viewers/Common/siblings.ts`: `createAssetResolver` / `normalizeAssetReference` /
  `referenceDirectoryBase` / `ASSET_REFERENCE_BASE`。参照の正規化 (バックスラッシュ・クエリ・
  フラグメント・`%xx`・`.`/`..`・先頭 `/`) は**ここ 1 か所だけ**。basename 総当たり
  (`referenceCandidates`) は撤去 — `tex/body.png` と `spa/body.png` を混同させていた。
- **sentinel resourcePath**: ローダに `rag-asset:/` を資源パスとして渡し、`LoadingManager`
  の `setURLModifier` で剥がす。入れ子の資産 (`mats/model.mtl`) にはそのフォルダを付けた
  `rag-asset:/mats/` を渡すので、中の `../textures/body.png` が正しく
  `textures/body.png` に畳まれる。
- `ThreeDPreview`: `gltf` / `dae` / `obj` (+`MTLLoader`) / `fbx` / `3ds` / `vrm` を
  manager 経由に。**分離 `gltf` は `.bin` もテクスチャも 404 で開けなかった**。
  `mtllib` はパスのまま扱い、複数指定は順に試す。
- `MMDPreview`: 再帰一覧 (深さ 3 打ち切り) と親 ino の引き直しを削除。
- `X3dPreview` / `XschemPreview` / `PlaylistPreview` も解決器に。Playlist は basename 一致を
  やめ、「再生不可」は `audio` の error で印を付ける。`EcadPreview` はパターン探索
  (`<project>-cache.lib`) なので一覧のままだが `normalizeChildrenListing` 経由にした
  (`kind === 'File'` 決め打ちで共有リンクでは全滅していた)。
- 使われなくなった `parentIno` / `shareParentUuid` prop を Registry / Sidebar から撤去。

## HTML / Markdown のプレート

- **Markdown** は基準が無く、`![](images/a.png)` がエクスプローラのルートに対して解決されて
  壊れていた。`GrowiMarkdownPreview` に任意 prop `resolveAssetUrl` を足し、react-markdown の
  `urlTransform` に噛ませる (`defaultUrlTransform` は残す = `javascript:` 等の落としは維持)。
  **`href` は書き換えない** — 相対リンクは別文書への遷移で、生バイトに向けるとダウンロードになる。
  ノートブックの markdown セルも同じなので `IpynbPreview` にも渡した。
- **HTML** は `srcDoc` + `sandbox`(`allow-same-origin` 無し) の opaque origin で、相対 URL の
  基準も Cookie も無い。`allow-same-origin` は足さず、X3D と同じ「親で取って `data:` で埋め込む」
  方式にした (`Viewers/Common/inlineHtmlAssets.ts`)。`img`/`source`/`script`/`link`/`video`/
  `audio`/`object` と `<style>`・`style=""` の `url()` を書き換え、**取得した CSS の中の `url()`
  も 1 段追う** (その CSS のフォルダからの相対として解決)。上限 20MB / 200 件、同じ URL は 1 回。
- 書き換えは `DOMParser` ではなく**文字列**で行う。再直列化は doctype や実体参照など頼まれて
  いないものまで変えるし、DOM 無しの vitest 環境でテストできる。16 本のテストを追加。

## 追記: FBX はフォルダを自分で持っているが、three が捨てる (同日)

実物の FBX (`miku_isyou_unity.fbx`) で `relative?path=miku unity hair.png` が 404 になった。
テクスチャは `texture/miku unity hair.png` にあり、**FBX 自身は
`RelativeFilename: texture\miku unity hair.png` を持っている**のに、three の
`FBXLoader.parseImages` が `images[id].split('\\').pop()` で **basename に削っている**
(他人の機械の絶対パスが役に立たないため)。つまり参照の解決ではなくローダの情報落ちだった。

- `Specialized/fbxTextureRefs.ts`: FBX のバイト列から `RelativeFilename` を読み出し、
  **basename → 記録されたパス**の表を作る。バイナリ (`NameLen` + トークン + `S` + u32 + 値) と
  ASCII (`RelativeFilename: "..."`) の両方。**同じ basename を 2 つのフォルダが主張したら
  その項目を捨てる** (この配布物は `texture/` と `UV/` に同名 png があり、推測すると UV 図を
  貼ってしまう)。
- `createAssetResolver` に `remapReference` を足し、**フォルダを持たない参照だけ**表で差し替える。
- `ThreeDPreview` の fbx 経路は `loader.load(url)` をやめ、自分で `apiFetch` → `arrayBuffer` →
  表を作って `loader.parse(buffer, ...)`。**ダウンロード回数は変わらない** (ローダが取っていたのを
  こちらが取るだけ)。
- 実機: `texture/miku unity hair.png` と `texture/miku_body_unity.png` が 200 になり、
  77,973 頂点のモデルがテクスチャ付きで描画された。テスト 10 本。
- **既知の穴**: `.3ds` は 8.3 の名前しか持たず、フォルダを記録する場所が形式に無い。
  サブフォルダに置かれた `.3ds` のテクスチャは出ない (推測しないという判断)。

## 実機確認 (無認証 dev + CDP, 2026-09-21)

`/mnt/rag/asset-resolve-test/` に fixture を置いて確認した (確認後に削除、共有も削除済み)。

```
model.obj      -> mats/model.mtl -> ../textures/body.png
scene.gltf     -> scene.bin, textures/body.png
doc.md         -> images/a.png  (+ [link](other.md) は書き換えない)
page.html      -> css/site.css -> url(bg.png), images/a.png, style="url(css/bg.png)"
```

- `files/:uuid/relative` の直叩き: 深い相対 / `./..` 混じり = 200、無い名前 = 404、
  ファイルの下 = 400、絶対パス = 400、`path` 無し = 400。`files/:uuid` と
  `files/:uuid/:filename` は従来どおり 200。
- 共有リンク: サブフォルダのテクスチャ = 200 (**従来は原理的に出なかった**)、
  `..` でのルート外 = 404、絶対パス = 400、uuid 単体 / ルートからの `path` / ディレクトリ一覧は不変。
  単体ファイル共有 + 相対 = 400。
- ブラウザ (headless Chrome, swiftshader): 認証・共有の両方で 4 本とも
  `relative?path=` が全部 200、`/api/fs/files/<相対パス>` 形の 404 は 0 件。
  OBJ はテクスチャの赤 (160,0,10) が実描画に出た。HTML は CSS の背景とインライン
  `style` の背景が出た。
- **未確認**: `3ds` と `pmx` (実ファイルが無い)。経路は同じ。

### 手順のメモ

- dev のバックエンドは `/var/lib/rag-system/dev/backend-target/release/fs` を実行しているので、
  API を足したら `CARGO_TARGET_DIR=/var/lib/rag-system/dev/backend-target cargo build --release --bins`
  → `systemctl restart rag-backend`。**忘れると新ルートが `files/:uuid/:filename` に食われ、
  「200 が返るのに中身がモデル自身」という紛らわしい結果になる。**
- フロントは Caddy (`:28080`) が vite dev server (`:5173`) に投げているので、編集は即反映。
  ビューアは `/explorer?file=<uuid>&preview=1` で直接開ける。プレビューは既定で「編集」タブなので、
  markdown / HTML は「プレート」をクリックしてから見る。共有リンクは `/share/<token>` →
  「ファイル」タブ → 行を**実マウスのダブルクリック** (`Input.dispatchMouseEvent`、
  合成 click では開かない)。
- テスト用の PNG は**壊れていないものを使う**。truncate された 1x1 PNG は CSS 背景では色が出るのに
  WebGL テクスチャでは黒くなり、原因を誤解させた (`createImageBitmap` が
  `InvalidStateError` を返すかで切り分けられる)。
