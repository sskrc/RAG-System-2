# 設計の監査の「使われないもの」を消した (段 U、2026-10-16〜17)

方針: [architecture-review-2026-10-16.md](../plan/open/architecture-review-2026-10-16.md) の段 U。
調査: [architecture-review-2026-10-10.md](../research/open/architecture-review-2026-10-10.md)。直した項目は調査の本文から消すか、残りだけに書き換えた (AR-41・AR-114・AR-117・AR-118 は消え、AR-116・AR-119 は残りだけ)。

構造の作り直し (段 F 以降) の前に、呼び手の無いルート・関数・欄・設定を消した。消すと、読む量と、作り直しで合わせる相手が減る。

## 変えたこと

| 段 | AR | コミット | 何を消したか |
| --- | --- | --- | --- |
| U1 | 114 | 6ae9bdbb | 呼び手の無いルート (内部 17・公開 14、403 だけの書き込み 11 本を含む) とハンドラ |
| U2 | 117 | 0406a7c0 | 呼び手の無い pub (約 40)、読まれない欄、クライアントが送ってもサーバーが読まない欄。テストからだけ呼ばれる本番の pub は `#[cfg(test)]` |
| U3 | 117 | 8bb6f14c | `MetadataStore` の何もしない `save_metadata` (VFS の 9 か所の呼び出しごと)・呼ばれない 3 メソッドと可視性の作り直しの鎖・`VirtualFS.metadata_path`・`Storage::path`・`Inode.flags` |
| U4 | 117 | f643242b | チャットの `top_k`・`query_profile`・`tool_plan`、ai-worker の `/api/ai/device-status` |
| U5 | 117 | f1519927 | `photo_assets.photo_index_task_id`・`has_faces`・`photo_face_corrections` (と note・uid の引数)。`PhotoAssetUpsert` は保存する欄だけ (試験は `TestPhoto`) |
| U6 | 117 | a6ef07d9 | `MediaGate` トレイト (関数 1 つに)。mknod のデバイス (EPERM)・`Inode.rdev`・`FileKind` のデバイス |
| U7 | 119 | 249e7246 | 残骸 (コメントアウト・消えた設定の DELETE・局所の allow 22 個・読まない欄・古い説明)。`scripts/dead-pub-scan.sh` |
| U8 | 116 | 438cee95 | フロントの使われないファイル (デバッグ用の台本・UfData・辞書の写し 24 個・空の stub・TGALoader の写し) と export |
| U9 | 118 | 671e922a | セットアップの使われない設定・関数 (約 190 行)・ファイル。`git-update.sh` はパスを必須に |
| U10 | 41 | 9cc923c9 | 誰も読まない設定 4 つと、移行のためだけの旧 LLM の設定 7 つ (移行の処理ごと)。設定の表の検査の (b) を厳しくし、(b2) を足した |

## 判断したこと

- **使われない pub の見つけ方**: lib クレートで全部が `pub mod` なので、rustc は pub を死んでいると言わない。写しのクレートで pub を pub(crate) にし、`main.rs` と `src/bin/*` を lib の公開のモジュールとして足して build すると、`main` から届かない項目を dead_code が挙げる。手順は `scripts/dead-pub-scan.sh` にした (CI では回していない)。
- **テストからだけ呼ばれるもの**: 読み戻しや下ごしらえの関数 (`Database::open_temp`・`get_similarity_group` など) は `#[cfg(test)]`。消した機能 (クラスタの統合・分割、メディアの検索など) だけを確かめていた試験は消し、残る機能の試験からは消した機能の段だけを外した。
- **旧 LLM の設定**: エンドポイントの表に model が 1 つも無いときに行を合成する移行のためだけに読んでいた。移行の処理は持たない方針なので、処理ごと消した。表が空のときの既定は、Ollama の行が `gemma4:e4b` をチャット既定と RAG index に使う行になる (移行が作っていたのと同じ形)。`AI_OCR_DEVICE` はワーカーの設定 (worker-config) が読んでいるので残した。最初の検査の案はこれも「使われない」と誤って挙げた。
- **フロントのファイルの中でしか使われない export (約 300)** は残した。害が小さく、調査の AR-116 に残りとして書いた。

## 段の途中で起きたこと

- **追跡されていないファイルを消した**: `apps/frontend-web/src/test/UtaformatixProcessorTest.ts` は `.gitignore` の `test/` に当たる手元のファイルで、git から戻せなかった。読んだ内容から書き戻した (1 行、失敗の文言だけは周りの形から推した)。同じ確かめは vitest の試験にした。

## dev で確かめたこと

段 U のバックエンドを dev に入れて確かめた。

- 起動し、ルートの一覧・写真の要約・類似の一覧が答える。
- 画像のサムネイルが作られる (変換器が動く)。dev には変換器の利用者 `rag-convert` が無く、変換器が全部止まっていた (段 Z のときに古いバイナリから入れ替えて表に出た)。セットアップの `ensure_converter_user` と同じ手順で作った。
- mknod の FIFO は FUSE で作れる。デバイスを断る分は、dev のコンテナではカーネルが先に断る (tmpfs でも EPERM) ので、dev では区別できない。
- TGA のプレビューは three の TGALoader で解ける (段 U8)。
- 段 Z の記録 ([architecture-review-real-harm-2026-10-16.md](architecture-review-real-harm-2026-10-16.md)) にある DB と Caddy の手当ては、今回も要らなかった (入れたまま)。
