# プールを PoolSet・PoolArea・Benchmarks に分けた (段 S15、2026-10-17)

方針: [architecture-review-2026-10-16.md](../plan/done/architecture-review-2026-10-16.md) の段 S15 (AR-18)。

`Storage` は 1 つの構造体に、次のものを全部持っていた。

- blob の置き場所の決定と、ミラーの書きかけ (pending)
- プールの識別とオフライン (PA-98)
- 派生物のパス 8 種
- 容量
- ベンチマーク

派生物の名前と拡張子は、書く所・読む所・消す所に書き並べてあった。プレビューの拡張子の一覧は `storage` と `api/photos/preview.rs` の 2 か所にあった。ベンチマークは、プールの一覧そのものを並べ替えていた。

## 変えたこと

- `storage::pools::PoolSet`: 設定のプールの一覧 (変わらない)、各プールの識別、今オフラインのもの、読む順を持つ。ベンチマークは読む順を変えるだけで、一覧には触れない。
- `storage::area::PoolArea`: プールに置くものの種類 (Blob・Thumbnail・PhotoPreview・HeicHq・FaceCrops・ChatAttachments・ChatUploads) と、ファイルの uuid ごとの名前 (プレビューの拡張子の一覧 `PREVIEW_EXTENSIONS` もここ)。ファイルと一緒に消えるものは `PoolArea::OF_A_FILE` の 1 か所に並べた。`delete_physical_file` はこれを回し、サムネイルの印・プレビュー・HEIC の写し・顔の切り抜きを全部消す。
- `storage::benchmarks::Benchmarks`: プールごとの数値と、マウント (FUSE) の数値だけを持つ。
- `Storage` は、この 3 つと容量のキャッシュの上の窓口になった。派生物の場所は 1 つの関数 (`derivative_pools`) が決める。
- 呼び手の `derivative_dirs("ai-chat-uploads")` などの文字列は `area_dirs(PoolArea::…)` に、「全部のプールのパス」の関数 (`get_all_photo_preview_paths` など) は `paths_everywhere(area, uuid)` にした。掃除はオフラインのプールを回らない (そのディレクトリは、ディスクの無いマウントポイントである)。

## 段の途中で見つけて直したこと

- ホストのフォルダと Google Drive のファイルには、サムネイルが一度も作られなかった。サムネイルの置き場所が「blob のあるプール」だけで、blob を持たないファイルには置き場所が無かった (段 S13・S14 で戻したマウントのファイル)。今は、使える最初のプールに置く。
- 同じ理由で、写真のプレビューと HEIC の高品質変換は、プールの外の別のディレクトリ (`PHOTO_PREVIEW_CACHE_DIR`・`PHOTO_HEIC_HIGH_QUALITY_CACHE_DIR`) に置いていた。プールに置くようにし、この 2 つの設定と、そのディレクトリを確かめる仕組み (SC-21) を消した。派生物のファイルを link をたどらずに書き、自分のファイルとしてだけ出す仕組みは残っている。

## 確かめたこと

- 試験:
  - 読む順は変わり、プールの集合は変わらない
  - ベンチマークで測っていないプールは最後に残る
  - オフラインのプールには書かず、ディスクが戻ると使う
  - blob を持たないファイルの派生物は最初のプールに置く
  - ファイルを消すと全部の種類が消える
  全体の試験 1510 件、clippy、設定の表 (`check-settings-registry.sh`) と、生成し直した `docs/settings-reference.toml`。
- dev: ホストのフォルダに写真を足して一覧すると、サムネイルが `/srv/rag-data/files/thumbnails/` に、プレビューが `/srv/rag-data/files/photo-previews/` にでき、サムネイルの API が 200 で返した。直す前は、ホストのフォルダの写真のサムネイルは作られなかった。
