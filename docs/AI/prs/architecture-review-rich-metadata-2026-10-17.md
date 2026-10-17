# rich metadata はパイプラインだけが作り、GET は読むだけにした。フロントの取得・解釈・型を 1 つにした (段 H12、2026-10-17)

方針: [architecture-review-2026-10-16.md](../plan/open/architecture-review-2026-10-16.md) の段 H12 (AR-32)。前の段: `architecture-review-language-2026-10-17.md`。

rich metadata (exiftool・ffprobe の生の出力、ZIP の中身の一覧) を作るきっかけが 4 種類あった。アップロードの経路は保存の前に同期で抽出し、上書きの経路は古い値を消すだけ、AI の取り込みは何もしなかった。GET `/metadata/rich` は、保存値が無いか Gerber の情報が欠けていれば抽出して DB に書いた。写真と動画では GET の中で `ensure_media_metadata` を呼んだ。ワーカーも 2 つ (メタデータのワーカーと、サムネイルのワーカーの ZIP) が抽出した。値がいつ新しくなるかは、書き込んだ経路で決まっていた。

フロントは、サイドバーのフックが取得して FileExplorer が prop で配り、オーバーレイは prop が無いときだけ自分で取得した。タグの取り出しと、フレームレート・ビットレートの整形は、サイドバーと情報シートが別々に書いていて、キーの一覧もずれていた (情報シートは LensID、サイドバーは Lens)。同じペイロードの型が 4 つあった。

## 変えたこと

### バックエンド

- 表 `inode_rich_metadata` に `source_version` を足した。行は「どの版のバイトから抽出したか」を持つ。`RichMetadataRow::describes(inode)` は、その版が今の `content_version` と同じときだけ真になる。書き換えで行を消す必要は無くなった。
- 抽出するのはメタデータのワーカー (`media_metadata_event_worker`) だけにした。
  - 写真・動画・音声は今までどおり `ensure_media_metadata` (表 `media_metadata`)。それ以外で抽出に意味がある形式 (ZIP など、`extraction_does_work`) は `describe_file` が今の版を抽出して保存する。
  - 起動時の追いつきは、写真・動画以外の古い行も拾う。追いつきは起動時に一度頼む。
- 書き込みの経路から抽出を外した: `import_file`・`import_temp_file`・`commit_create`・`replace_contents` の `rich_metadata` の引数と、同期の抽出 (`*_metered`・`*_holding`) を消した。サムネイルのワーカーの ZIP の抽出も消した。
- コピーは、元の行が元のバイトを表しているときだけ、行をコピー先の版で写す (同じバイトなので抽出し直さない)。
- GET `/metadata/rich` は読むだけになった。`{state: "ready", metadata}`・`{state: "none"}`・`{state: "pending"}` を返す。
  - 写真・動画・音声は表 `media_metadata` の行が新しければ `raw_metadata`、無いか古ければ `pending`。
  - それ以外は、抽出に意味が無い形式なら `none`、行が今の版を表していれば `ready` か `none`、そうでなければ `pending`。
  - 空の印、OCR の除去、取り込み時の値との合成、文字起こしと OCR のペイロードからの rich の代用は消した。
- 利用者の経路 `/api/fs/files/:uuid/metadata/media` を消した (読む人がいなかった)。ワーカーの経路はインデックスのワーカーが使うので残した。

### フロント

- `FileExplorer/richMetadata.ts` を新しく置いた。
  - 型: `RichMetadata`・`RichStream`・`RichMetadataAnswer` (ペイロードの型はこれ 1 つ)。
  - 取得: `useRichMetadata(fileUuid, {filename, shareToken, enabled})`。`pending` の間は 3 秒ごとに 20 回まで聞き直す。`hasRichMetadata(filename)` の形式だけを聞く。
  - 解釈: `describeRichMetadata(meta)`。ffprobe のフォーマットのタグ・最上位 (exiftool)・ストリームのタグを、キーの大小を無視して 1 つの表 (`KEYS`) から引く。カメラ・レンズ・露出・絞り・焦点距離・GPS・住所・ビットレート・サンプルレート・フレームレートの整形もここだけ。ストリームの無い側には、コンテナのビットレートを付けない。
- サイドバーのフック (`useSidebarFileDetails`) とオーバーレイは、どちらも `useRichMetadata` を呼ぶ。オーバーレイへの prop の受け渡しは消した。オーバーレイは自分が出しているファイルを聞く (サイドバーの選択とずれることがある)。
- サイドバー (`FileDetailsSidebar`)・情報シート (`MediaInfoSheet`)・変換のモーダルは `describeRichMetadata` の結果を表示するだけにした。プレビューの型 (`PreviewRich*`) は `RichMetadata` にまとめた。
- オーバーレイの中の 2 回の `findViewer` は同じ入力を見ていたので、1 回にした。
- アーカイブの一覧は、前の段までにオーバーレイの `archive/contents` 1 つになっていた (バックエンドの別名も 1 つ)。

### 番人の試験

- `only_the_pipeline_extracts` (common/metadata_extractor.rs): 抽出の関数を呼べるのは `services/media_metadata.rs` と `workers/media_metadata_event_worker.rs` だけ。
- `a_zip_is_described_once_for_each_version_of_its_bytes` (ワーカー): ZIP は版ごとに 1 回だけ抽出し、書き換えると次の版を抽出する。
- `rich_metadata_tests` (api/media_meta.rs): GET の `ready`・`none`・`pending` の分かれ方。
- フロント: `richMetadata.test.ts` (ffprobe と exiftool の読み方、空・0・n/a を出さないこと、ストリームの無い側にビットレートを付けないこと)。

## 確かめたこと

- 全体の試験 (Rust 1521 件、フロント 1824 件)・clippy・tsc・eslint が通った。
- dev に入れて確かめた。表の形が変わったので、dev の DB の表 `inode_rich_metadata` を作り直した (元は `metadata.db.bak-h12-2026-10-17`)。
  - 起動時の追いつきで 28 行が抽出された。
  - GET は、音声と写真で `ready`、抽出に意味の無い形式で `none`。行を消したファイルは `pending` で答え、4 回目の問い合わせで `ready` になった。
  - サイドバーの表示: MP3 はコーデック・サンプルレート・音声のビットレートが出て、動画のビットレートは出ない。JPEG はカメラ・露出・絞り・焦点距離が整形されて出る。
  - 段 H11 で実画面を見ていなかった索引の詳細も見た。ユニットの種類 (画像キャプション・画像 OCR・メタデータ) と役割が、翻訳のカタログの名前で出る。
- 残りの `ensure_media_metadata` の呼び出しは、どれもパイプラインの段 (写真のワーカー、インデックスのワーカーの経路、写真の索引の走査) で、利用者の読み取りからは呼ばれない。
