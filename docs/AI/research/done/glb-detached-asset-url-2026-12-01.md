# .glb がエラーになり閲覧できない (2026-12-01)

利用者の報告 (12-01): glb ファイルがエラーとなり閲覧できない。直し方は同じ名前の plan、変えたことは prs。

## 調べたこと

- dev の .glb は 4 つ (`generated-1.glb`・`generated-1_1.glb` はチャットの 3D 生成の出力、`AK-47.glb`・`p230.glb`)。
  どれも拡張を使わない素直な glTF 2.0 (trimesh が書いたもの)。ファイルは壊れていない。
- 実物の Chromium と dev の画面 (`view_page` の試験の仕組み) で開いた:
  - エクスプローラのファイルとして (共有の道で) 開くと、4 つとも 3D ビューアが描く。
  - **会話のファイルとして (`DetachedFile`、bytes の URL だけ) 開くと、4 つとも `Failed to load: Invalid typed array length: 4`**。
    コンソールは `GLTFLoader.parse` の `new Uint8Array(data, 0, 4)` で落ちている。渡されたデータが 4 バイト未満 (空)。

## 原因

- 3D ビューア (`ThreeDPreview`) は three.js の `LoadingManager.setURLModifier` で、モデルの中の相対参照 (テクスチャ・`.bin`) を
  フォルダのファイルの URL に直す (`createAssetResolver`、`siblings.ts`)。この書き換えは**モデル自身の URL にもかかる**。
- `createAssetResolver` は、エクスプローラのファイルの道 (`/api/fs/files/…`・`/api/v1/public/shares/…`、`isResolvedAssetUrl`)
  だけをそのまま通す。会話のファイルの URL (`/api/fs/ai/chat/sessions/<sid>/attachments/<id>`、共有では
  `/api/v1/public/shares/<token>/chat/attachments/<id>`、`view_file` のページでは `https://rag-file-view.invalid/file-view/bytes`)
  はその形でないので、相対参照と読まれて `detached:<id>` のフォルダの参照の URL に書き換わるか、`https:` として `data:,` に
  塞がれる。どちらでもモデルの bytes は届かず、空のデータが GLTFLoader に渡る。
- 同じ部品を、MMD (`.pmx` の読み込みも `setURLModifier` を通る)・X3D・KiCad などの ECAD・xschem・プレイリスト・ノートブック・
  テキストの Markdown の画像が使う。会話のファイルでは、中の相対参照も、無いフォルダ (`detached:<id>`) に向けた URL になっていた。
- 会話のファイルの 3D をビューアで開く道は、11-24 (`chat-attachment-viewer-2026-11-24.md`) からある。この形では初めから開けていなかった。
