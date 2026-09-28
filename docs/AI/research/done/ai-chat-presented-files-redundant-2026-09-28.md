# AI チャットの提示ファイルが冗長で一覧しにくい (2026-09-28)

依頼: 提示ファイルのカードに「同じような内容が書かれているなど冗長かつ一覧性が低い」(スクリーンショット:
`/gallery-selected-…/` の画像 3 枚。3 枚とも同じ説明文 2 文が付き、1 枚が 1 行を占めている)。

調査だけ。方針は [plan/done/ai-chat-presented-files-layout-2026-09-28.md](../../plan/done/ai-chat-presented-files-layout-2026-09-28.md)、
修正は [prs/ai-chat-presented-files-layout-2026-09-28.md](../../prs/ai-chat-presented-files-layout-2026-09-28.md) に入った。
以下は修正前のコードの記述。

## 同じ説明文が全カードに付く

- `present_files` の引数は `path` / `paths` / `target` / `targets` と、`note` (別名 `description`) が 1 つ
  (`ai_chat/schema.rs`)。スキーマに `note` の説明は無い。
- `ai_chat/tools.rs` の `present_files` 分岐は、`note` を 240 字に切り、**解決できた path ごとに同じ `note`** を
  `build_presented_file` (`fs_helpers.rs`) に渡す。1 回の呼び出しで 3 枚出せば、3 枚とも同じ `note` を持つ。
- モデルに返すツール結果 (`content`) には `note:` が 1 回だけ載る。重複するのは画面側のデータだけ。
- `ctx.presented_files` は呼び出しをまたいで `merge_unique_items` で後ろに足され、そのまま保存される
  (`persistence.rs` は続きのターンで配列を連結する)。保存済みのメッセージも、全要素に同じ `note` が入っている。
  1 回の呼び出しで出したファイルは配列の中で連続している。
- `note` はモデルがファイルの組全体について書いた一言なので、回答本文と内容が重なりやすい。

## カードの形

`AIChat.tsx` `renderPresentedFiles`:

- 1 枚のカードに縦 3 行: ファイル名 (太字)、`path` (フルパス、折り返し)、`note` (折り返し)。
- `path` はファイル名で終わるので、1 行目と 2 行目の末尾が同じ。同じフォルダのファイルを並べると、2 行目の
  フォルダ部分も全カードで同じになる。
- サムネイルは 44px 四方。画像・動画でも、見分けるための情報のほとんどが文字になっている。
- カードは `flex: 1 1 300px; min-width: 220px` の折り返し。チャット欄の幅では 1 行に 1 枚しか入らず、
  3 枚で縦に 3 段になる。
- 見出しは「提示されたファイル」だけで、件数は出ない。
- 右上のボタンはエクスプローラーで開く (`openPresentedFileInExplorer`)、カード本体はプレビュー
  (`openPresentedFilePreview`、同じメッセージのカードを左右で送れる)。

## 他の出どころ

- 提示ファイルを作るのは `present_files` だけ (`build_presented_file` の呼び出しは他にテストのみ)。
  フロントでは yt-dlp のダウンロード結果 (`presentedFilesFromUploaded`) もカードになるが、`note` は無い。
