# 外部参照は「基準ファイル + 相対パス」1 本で解決する (2026-09-21)

調査: [research/done/viewer-external-asset-api-2026-09-21.md](../../research/done/viewer-external-asset-api-2026-09-21.md)

## 方針

外部参照 (テクスチャ / `.mtl` / `.bin` / `.sym`) の解決を、**ディレクトリ一覧 API + 名前表**から
**「基準ファイルの uuid + そこからの相対パス」を 1 リクエストで引く API**に置き換える。
モデルの中に書かれている情報 (`tex/body.png`) をそのまま API に渡す形なので、
フロントに名前表も再帰も深さ上限も要らなくなる。

共有側には**この形がすでにある** (`?path=` の段歩き、段ごとの `check_visible`)。
足りないのは「認証側の同じ API」と「共有側で基準を共有ルートではなくモデル自身にできること」の 2 つだけ。

| 経路 | いま | 変更後 |
| --- | --- | --- |
| 認証 | `metadata/:ino/children` を列挙 → 名前表 → `files/:uuid` | `files/:uuid/relative?path=tex/body.png` (新設) |
| 共有 | `shares/:token/content?uuid=<dir>` を列挙 → 名前表 → `content?uuid=` | `content?uuid=<model>&path=tex/body.png` (排他を解除) |

得られるもの: 共有リンクでサブフォルダのテクスチャが初めて解決する / 深さ上限が消える /
同名テクスチャの誤爆が消える / 一覧 1 回 (= フォルダ全体のメタデータ + 再帰サイズ計算) が消える /
`parentIno` の prop 配線が要らなくなる。

## 安全性の規約

`..` は**許す**。PMX と OBJ/MTL は実際に `..\tex\body.png` と書くため、禁止すると解決できない。
そのうえで封じ込めを 2 つで担保する。

1. **段ごとに `check_visible`** — 既存の `resolve_shared_inode` と同じ。認証経路でも同じにするので、
   辿れるのは「その uid にもともと見えるもの」だけ。認可は手作業規約 (`security-audit-2026-09`) のまま。
2. **共有は最後に祖先チェーン確認** — `resolve_shared_inode_by_uuid` と同じ「親を辿ってルートに着くか」を、
   `..` で外に出ていないことの確認として結果に掛ける。
3. **共有ルートがファイル単体なら拒否**。単体共有は「この 1 ファイルだけ」の意思表示なので、
   親ディレクトリからの相対解決を許すと隣のファイルが漏れる。

## フロントの置き場所

- `Viewers/Common/fileUrls.ts` に `buildRelativeAssetUrl(baseFileUuid, relPath, shareToken)`、
  `ShareContext` の `useFileUrls()` に `relativeAssetUrl`。生 URL 禁止の規約
  (`viewer-share-url-conventions`) の枠内に収める。
- `Viewers/Common/siblings.ts` に `createAssetResolver({ baseUuid, shareToken })`。
  `data:` / `blob:` / `http(s):` / 既解決 URL の素通しは現行の guard をそのまま持つ。
  `\` → `/`、`#` と `?` 落とし、`%xx` デコード、`.` / `..` の字句正規化は**ここ 1 か所**だけで行う。
- **sentinel resourcePath 方式**: ローダには `setResourcePath('rag-asset:/')` を渡し、
  `LoadingManager.setURLModifier` で sentinel を剥がして残りを相対パスとして扱う。
  いまの「モデルの URL に連結された文字列から元の参照を復元する」剥がし処理 (MMDPreview 310-326) が消える。
- 一覧 API が本当に必要なのは **`EcadPreview` だけ** (`<project>-cache.lib` をパターンで探す)。
  そこは一覧を残し、`normalizeChildrenListing` に通して共有形にも対応させる。
  `PlaylistPreview` / `XschemPreview` は名前指定なので解決器に置き換える。

## 段

### 段 1 — バックエンド 2 本

- [x] `GET /api/v1/internal/files/:uuid/relative?path=...` 新設。基準 uuid の inode → 親から段歩き →
      段ごとに `check_visible` → `get_file_content_impl` に委譲 (ETag / Range / Content-Type をそのまま継承)
- [x] `share_scope::resolve_inode` の `uuid` / `path` 排他を解除し、両方あるときは
      「uuid を封じ込め確認 → その親から `path` を歩く」にする。ルートがファイル単体なら拒否
- [x] 歩いた結果への祖先チェーン確認を共有経路に追加 (`ensure_under_share_root` に切り出し)
- [x] テスト: 深い相対パス / `..` でルート外 → 404 / 単体ファイル共有 → 拒否 / 不可視ファイル → 404 /
      絶対パス → 400 / ファイルの下へ → 400 / 段数上限 → 400 (`api::files` 3 本 + `api::shares` 4 本、85 passed)

### 段 2 — フロントの解決器 1 本

- [x] `buildRelativeAssetUrl` と `useFileUrls().relativeAssetUrl`
- [x] `createAssetResolver` (正規化 + 素通し guard + sentinel 剥がし)。`siblings.test.ts` に
      正規化とバックスラッシュ・`..`・同名別フォルダのケースを足す
- [x] `referenceCandidates` の basename 総当たりを撤去 (誤爆の元)

### 段 3 — ローダ全部を manager 経由にする

- [x] `ThreeDPreview`: `gltf` (分離 `.bin` 込み) / `fbx` / `3ds` / `dae` / `vrm`、
      `obj` は `OBJLoader` と `MTLLoader` の両方に manager と sentinel を渡す
- [x] `MMDPreview`: 再帰一覧と `depth > 3` 打ち切り、親 ino の引き直しを削除
- [x] `X3dPreview`: 取得先を解決器に変更 (sandbox iframe への data: 埋め込みはそのまま)
- [x] `PlaylistPreview` / `XschemPreview` を解決器に、`EcadPreview` は一覧のまま
      `normalizeChildrenListing` 経由に

### 段 4 — 配線の撤去と実機検証

- [x] 使われなくなった `parentIno` prop を Registry まで遡って撤去 (Ecad は残る)
- [x] 無認証 dev + CDP で **分離 `gltf`** (`scene.bin` + `textures/body.png`) /
      **`obj` + `mats/model.mtl` + `../textures/body.png`** / **`md`** / **`html`** を、
      **認証と共有リンクの両方**で確認 (2026-09-21)。`relative?path=` は全部 200 で、
      `/api/fs/files/<相対パス>` 形の 404 は 0 件。OBJ はテクスチャの赤 (160,0,10) が
      実描画に出た。手順は prs/viewer-relative-asset-resolution-2026-09-21.md
- [x] 実物の `fbx` (`miku_isyou_unity.fbx`) で確認 → **three が FBX の `RelativeFilename` を
      basename に削っていた**ので、FBX のバイト列から読み直す `fbxTextureRefs.ts` を追加した
      (prs の「追記」)。テクスチャ付きで描画されるところまで確認
- [ ] `pmx` (`tex/` 深さ 4) は実ファイルが無く**未確認**。経路は他と同じ
      (`assetManager()` + sentinel resourcePath) なので、実物が入ったときに見る
- [ ] `.3ds` は形式自体がフォルダを持たない (8.3 名のみ) ため、サブフォルダのテクスチャは
      出ない。**推測して探しに行かない**という判断なので、直すなら別の方針が必要
- [x] `remaining.md` §35 の mmd 縮退動作の記述を落とした

### 段 5 — HTML / Markdown プレビューも同じ穴

同じ「相対参照を app のページ URL に対して解決してしまう」問題が、テキストエディタの
プレビュー面にもある。ただし解決の入口が 3D と違うので別段にする。

- **Markdown** ([TextEditor.tsx:666](../../../../apps/frontend-web/src/components/FileExplorer/Viewers/Code/TextEditor.tsx#L666))
  は `GrowiMarkdownPreview content={value}` を渡すだけで、基準が一切無い。
  `![](images/a.png)` は `<img src="images/a.png">` のまま出るので、**エクスプローラの
  ルート (`/explorer/...`) を基準に解決されて壊れる**。react-markdown は v10 なので
  `urlTransform` で 1 か所で差し替えられる。
- **HTML** ([TextEditor.tsx:629](../../../../apps/frontend-web/src/components/FileExplorer/Viewers/Code/TextEditor.tsx#L629))
  は `srcDoc` + `sandbox="allow-scripts allow-popups"` の**opaque origin** なので、
  そもそも相対 URL の基準が無く、Cookie も無いので API の絶対 URL に直しても 401 になる。
  `allow-same-origin` を足すのは sandbox の意図を壊すので採らない。
  **X3D と同じ「親で取ってきて data: で埋め込む」方式**にする (取得先が段 2 の解決器になる)。

- [x] `GrowiMarkdownPreview` に任意 prop `resolveAssetUrl` を足し、`urlTransform` に配線。
      渡さない呼び出し元 (AIChat / ipynb / pages) は現状のまま
- [x] `TextEditor` の markdown 面に `fileUuid` + `shareToken` から作った解決器を渡す
      (ノートブックの markdown セルも同じ穴だったので `IpynbPreview` にも渡した)
- [x] `Viewers/Common/inlineHtmlAssets.ts`: `img[src]` / `source[src,srcset]` /
      `link[rel=stylesheet]` / `script[src]` / `video,audio[src]` / インライン CSS と
      `<style>` の `url()` を解決器で引いて data: に埋め込む。取得した CSS の中の `url()` も
      1 段だけ解決する。**合計サイズと件数に上限** (X3D の 20MB を踏襲)
- [x] `TextEditor` の HTML 面を埋め込み済み srcDoc に差し替え (埋め込み中は元の srcDoc を表示)
- [x] `md` と `html` の両方を、認証・共有リンクの両方で実機確認 (2026-09-21)。
      markdown は画像が出てリンクはリンクのまま、HTML は `<link>` の CSS とその中の
      `url()`、インライン `style` の `url()` まで data: で入った

## 採らなかった案

| 案 | 却下理由 |
| --- | --- |
| 一覧を再帰 1 回にする (`children?recursive=3`) | 共有はディレクトリを指す手段が無いので共有リンクは直らない。木全部の転送と再帰サイズ計算も無駄 |
| 共有の一覧にディレクトリの疑似 uuid を持たせる | `file_uuid` = blob id の不変条件を壊す。ディレクトリに blob は無い |
| サーバでモデルを書き換えて参照を API URL にする | 形式ごとのパーサをサーバに持つことになる (フロント完結の方針に反する) |
| モデル + 依存を zip にまとめて返す | 依存の列挙にやはり形式ごとのパーサが必要。キャッシュも効かない |
