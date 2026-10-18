# 層の検査を置き、下の層 (common・stores・vfs) が上を参照しないようにした (段 H7a、2026-10-17)

方針: [architecture-review-2026-10-16.md](../plan/done/architecture-review-2026-10-16.md) の段 H7 (AR-5)。

API 層がサービス層を兼ねていて、下の層からも上の層が呼ばれていた (AR-5)。この段では、まず依存の向きを試験で見張れるようにし、下の層の逆向きを無くした。

## 変えたこと

- 層の検査: `lib.rs` の試験 `layering::a_layer_names_only_the_layers_below_it`。
  - 層は下から common・stores・storage・fsops・services・workers・ai_chat・vfs・api・bootstrap。本番のコード (試験の項目を除く) が自分より上の層を `crate::<層>` で名指すと落ちる。
  - まだ上を参照するファイルは `NOT_YET` に並ぶ (ai_chat の 11 ファイル、`api/mod.rs` の bootstrap、写真の派生物とサムネイルを api から借りるワーカー 4 つ)。並んだファイルが上を参照しなくなっても落ちるので、表は減るだけになる。段 H7b〜H7e と H8 で空にする。
  - CI は `cargo test --lib` を走らせるので、方針にあった `scripts/check-layering.sh` ではなく、ほかの番人と同じ試験にした (`common::source_scan` で試験の項目を除いて読む)。
- media_jobs の門 (ffmpeg と ImageMagick の順番待ち) を `workers::media_jobs` から `common::media_jobs` へ移した。依存は common だけで、common のプロセス起動 (converter・imagemagick・media_probe・subtitles・transcription) が借りる。
- タスクの型 (`TaskKind`・`Stage`・各種の payload・`Task`) を `workers` から `stores::task_kind` へ移した。キューのストアが行の型として持つ。
- データディレクトリの読み方を `common::data_dir` の 1 つにした (`configured()`・`root()`・`metadata_db_path()`・`system_config_db_path()`)。DB のパスは stores から移り、Drive の写し・ネイティブのログ・作業ディレクトリ・コンバータの隠す場所・チャットの編集のバックアップも、ここから読む。ネイティブのログは `RAG_DATA_DIR` が無いと `/var/lib/rag-system` を使っていたが、ほかと同じ利用者の状態ディレクトリになった。
- `rag_index_is_current` を `common::metadata` から `SystemStore` のメソッドへ。
- 写真の埋め込み: モデルの事実 (`model_id`・`MAX_EMBEDDING_DIM`) は `common::photo_embedding` に残し、clip ワーカーにテキストを埋め込んでもらう部分 (`clip_service_url`・`encode_texts`・`encode_query`・問い合わせのキャッシュ) を新しい `services::clip` へ。`ApiState` ではなく、設定のストアと HTTP クライアントを受ける。
- メディアのメタデータを読む部分 (`ensure_media_metadata`・EXIF と ffprobe の解釈・行をパスで名乗り直す) を `stores::media_metadata` から `services::media_metadata` へ。行が新しいかの判定 (`metadata_is_fresh`) は表の側に残した。
- WebDAV の dead property を xattr に置く規則 (`DavQName`・名前の作り方と読み方・設定してよい名前・`xattr_name_allowed`) を `api::webdav` から `common::dead_props` へ。WebDAV と FUSE の xattr が同じ表を読む。
- HTML のエスケープとパーセントエンコード (段 H3 の 1 つずつ) を `api::util` から `common::encoding` へ移し、パーセントのデコードも足した。番人の試験の場所も直した。
- クレート直下の `util.rs` を消した。FUSE の型とキャッシュの寿命は `vfs::kernel`、パスと uuid の照会は `TreeStore::full_path`・`TreeStore::uuid_in_use`、ログは `TreeStore::log_event` へ。「移行のための別名」だった `log_structured_error` は消した。
- `services/` を作った (この段では clip と media_metadata)。

## 確かめたこと

- 試験: 層の検査 (違反なし・`NOT_YET` に余りなし)、データディレクトリの既定 (作業ディレクトリに書かない)、AI のクライアントの番人 (写真の検索が clip に渡す AI のクライアントを登録)。全体の試験 (Rust 1516 件)・clippy・バイナリの check が通った。
- dev: バックエンドとインデックスワーカーが起動し、ワーカーは backend の門からスロットを借りると出した。写真の検索 (言葉あり) とフォルダの一覧が 200。起動時の警告は前からあるもの (コンバータの隠す場所・cgroup) だけだった。
