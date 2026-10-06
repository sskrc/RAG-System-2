# 画像検索の統合 — 実装記録 (2026-09-20)

調査: [research/done/image-search-architecture-2026-09-20.md](../research/done/image-search-architecture-2026-09-20.md)。
方針と進捗表: [plan/done/image-search-unified-2026-09-20.md](../plan/done/image-search-unified-2026-09-20.md)。

「画像を探すのが大変」の原因は、**全写真に作っている CLIP ベクトルが検索に一切使われておらず**
(読み手は類似重複の確認 1 か所だけ)、内容検索が英語 CLIP と日本語の弱い VLM キャプションに乗っていたこと、
そして**テキスト検索の入口が 2 つあって排他**だったことだった。テキスト→画像を主経路に据え、入口を 1 本にした。

## 何をしたか

| 段 | 内容 | commit |
| --- | --- | --- |
| 0 | モデル計測 (dev 実写真) → SigLIP 2 に決定 | fcae27e |
| 1 | ai-worker: AutoModel 化・`encode-text`・ゲート・常駐 | 31d8fce |
| 2 | backend 基盤: 設定・Qdrant 共有クライアント・DDL・索引 worker | 31d8fce |
| 3 | キャプションの RDB 化と再利用 | 39159cd |
| 4 | 融合検索 API・共有・似た写真・チャット 2 ツール | 39159cd |
| 5 | ゼロショットラベル | 31d8fce / 39159cd |
| 6 | UI: トグル撤去・似た写真・ラベルチップ・設定 | fcae27e (メッセージは段 0 のもの。下記) |
| — | ページングの決定性 | 7594519 |

段 6 のフロント 11 ファイルは、並行作業のコミットに巻き込まれて `fcae27e` (段 0 のメッセージ) に入っている。
push 済みなので履歴は書き換えない。差分としては `git diff 39159cd..fcae27e -- apps/frontend-web` がそのまま段 6。

## 段 0 — モデルは実データで決めた

人手の正解セットは作らず、**ラベル不要で答えが出る指標**に替えた。同じ画像に 42 語の語彙を
日英それぞれのプロンプトで当て、上位ラベルが一致するかを見る。英語専用モデルは日本語を雑音として扱うので一致しない。

| モデル | 次元 | top-1 一致 (日英) | top-3 重なり |
| --- | --- | --- | --- |
| `openai/clip-vit-base-patch32` (旧既定) | 512 | 0.26 | 0.38 |
| `google/siglip2-base-patch16-256` (新既定) | 768 | 0.58 | 0.56 |
| `line-corporation/clip-japanese-base` | — | 計測不能 | — |

実写真 80 枚 (dev, `photo_assets` からシード固定で抽出)。LY の日本語 CLIP は transformers 5.17 で動かない
(`trust_remote_code` の `CLYPModel` に `all_tied_weights_keys` が無く `AttributeError`)。

200 枚での実検索も目視した (日本語クエリ 8 本、上位 3 件):

| クエリ | SigLIP 2 | 旧 CLIP |
| --- | --- | --- |
| 海 | 3/3 | 1/3 |
| 花 | 3/3 | 1/3 |
| 食べ物 | 3/3 | 3/3 |
| 建物 | 3/3 | 3/3 |
| 人の顔 | 2/3 | 0/3 |
| 書類やレシート | 1/3 | 0/3 |

**しきい値は据え置きでよい**ことも実測した。pHash で近い実ペア 23 組の cosine:

| | 中央値 | 下位 10% | 最小 | 無関係ペアの最大 |
| --- | --- | --- | --- | --- |
| 旧 CLIP | 0.9789 | 0.9473 | 0.9346 | 0.5766 |
| SigLIP 2 | 0.9833 | **0.9651** | 0.9137 | 0.5444 |

`SIMILARITY_EMBEDDING_CONFIRM_THRESHOLD = 0.960` は SigLIP 2 の方がむしろ余裕がある。

**ラベルの温度も既定のまま**でよい。SigLIP は画像↔テキストの cosine が 0.05〜0.09 と CLIP より桁が小さいが、
`logit_scale = 100` の softmax 後は実写真 48 枚中 45 枚が確率 ≥0.15 のラベルを 1 件以上得て、平均 1.44 件/枚。

## 段 1 — ai-worker

- `CLIPModel` / `CLIPProcessor` 固定を `AutoModel` / `AutoProcessor` に。`trust_remote_code` は新設定で既定 false。
  transformers の import 失敗が API を落とさない縮退 (壊れた torchvision 対策) はそのまま。
- `POST /api/ai/photo/encode-text` を追加。`get_text_features` で同じ空間に置く。
  **SigLIP はテキスト側に `padding="max_length"` が要る**のでモデルで切り替える (忘れると精度が落ちる)。
  `_INFERENCE_LOCK` は取らない — 画像バッチ (最長 1200 s) の後ろに検索を並ばせないため。GPU の直列化は `face_runtime.lock` が既に行う。
- 埋め込みモデルのロード条件を「類似検出」から「類似検出 **または** 意味検索」に。意味検索が有効な間は idle アンロードの対象外。
- `/api/ai/status` に `dimension` と `text_encoder`。

## 段 2 — backend 基盤

- 設定 4 つを `settings_table` に追加し、`PHOTO_IMAGE_EMBEDDING_MODEL` を backend にも配る (`ca` → `cba`)。
- Qdrant の HTTP 操作を `common/qdrant.rs` に集約してコレクション名を引数化。写真は別コレクション `photo_clip_v1`
  (unit とは寿命・ACL 更新の単位・次元が違うため named vector にしない)。
- `photo_search_index_worker` を新設。画像ベクトルの公開・ラベル採点・字句索引の再構築・削除を 1 本のキューで扱う。
  投入は `PhotoEvent` 購読が主で、キャプション・OCR・地名のように写真イベントを出さない書き込みは書き込み側から直接入れる。
  取りこぼしは起動時の整合が拾う (これは移行ではなく、満杯のキューで落ちたジョブと消えたコレクションの回収)。
- DDL は `0001_init.sql` に直接追加した (稼働系は dev のみで作り直す方針)。

## 段 3 — キャプションを RDB に

`media_image_captions` を `media_frame_captions` と同じ形で追加 ((size, mtime) 指紋・204=再計算)。
再索引ではまず fresh を見てビジョンモデルを飛ばす。Qdrant の unit はどちらの経路でもバイト単位で同一。
**上書きで指紋が変わった行は `media_metadata_event_worker` が落とす** — 字句索引はこの表を指紋なしで読むので、
これが無いと上書きされた写真が古いキャプションで検索に出続ける。

## 段 4 — 入口を 1 本に

`POST /photos/search` が 3 つの retriever を並行で引き、**順位だけで融合する** (RRF, k=60)。
3 つのスコア (CLIP cosine / bge-m3 cosine / BM25) は比較できないため。そのあとフィルタバーを SQL で AND、
可視性を最後に Rust で判定 — ベクトルの payload はヒントで、権限の正は `check_visible` 側だから。

字句検索は **FTS5 unicode61 + 文字バイグラム事前分割**。`trigram` は 2 文字の日本語が 0 件になる
(2026-09-08 計測) ので使えず、分割を自前に持って索引側とクエリ側で同じ関数を使う。
`rag_search.rs` の `tokenize_query` を `common/text_tokens.rs` に出して共有した。

- retriever が落ちても残りで答え、`search_meta.degraded` で申告する。
- ページは全ページ同じ候補深さ 300 で切る。深さを変えると融合順の先頭に行が割り込み、2 ページ目が
  1 ページ目と整合しなくなる。
- 公開共有も同じ関数に通し、`has_more` / `next_offset` を返すようにした (共有だけ LIKE 検索しか無く AI 検索を隠していた)。
- チャットの `photo_search` を同じ関数に載せ替え、`labels` 引数と `find_similar_photos` を追加。
- 届かなくなった `/photos/semantic-search` と Rust 側フィルタ再実装 184 行を削除。

## 段 5 — ゼロショットラベル

固定語彙 42 語 (`common/photo_labels.rs`) を起動時に 1 回だけベクトル化し、索引時に cosine 上位 3・確率 ≥0.15 を保存。
ビジョンモデルは不要で、追加コストは行列積 1 回。プロンプト言語はモデルで選ぶ (英語専用モデルに日本語を渡さない)。
ラベル名は字句索引にも入れるので「レシート」と打っても当たる。

## 段 6 — UI

- 「AI検索」トグルを撤去し、検索タブは常に `POST {apiBase}/search` 1 本。ペイロードの組み立ては
  `buildPhotoSearchPayload` 1 か所に集約した (純関数、vitest 7 本)。
  **クエリがあるときは `sortPhotoAssets` を掛けない** — 融合順が成果物なので、撮影日時で並べ直すと台無しになる。
  SSE の `asset_changed` も、融合順のときは並べ直す `upsertPhotoAsset` ではなくその場置換にした。
- 「似た写真」は 2 か所から: 1 枚だけ選んだときの選択ツールバーと、プレビューのヘッダ。
  入ると検索欄を空にしてチップを出し、× かフィルタ操作かタブ移動で通常検索に戻る。共有では出さない。
- ラベルチップはフィルタバーの下 (`.photo-filter-grid` の列定義は触っていない)。件数 0 のラベルは出さず、
  取得に失敗したら行ごと消える。複数選択は OR (チップは「どれかに当たる」選び方なので)。
- `search_meta.degraded` に `clip` があれば「意味検索が一時的に使えません」を 1 行。
- 設定画面に `photo_semantic_search_enabled` のトグル。
- i18n はラベル 42 語を含め ja/en 両方に追加。旧 `photos.search.aiToggle` 等は削除。

## 検証

| 何を | どこで | 結果 |
| --- | --- | --- |
| Rust 単体 | ホスト | `cargo test --lib` 394 件通過 |
| ai-worker 単体 | dev の venv | `python -m unittest discover -s tests` 89 件通過 (skip 1) |
| フロント | dev コンテナ (ホストの node_modules は root 所有) | `pnpm lint` 0 エラー (既存の any 警告 255 件)、`pnpm test` 489 件通過、`tsc -b` クリーン |
| 設定レジストリ | ホスト | `check-settings-registry.sh` (a)(b)(c) すべて OK |
| `encode-text` | dev 実機 (`rag-clip` 再起動) | 512 次元・単位ベクトル・`text_encoder: true` |
| SigLIP 2 のロード | dev 実機 (worker のコードを直接呼ぶ) | CUDA fp16・768 次元・`padding=max_length` が選ばれる |
| Qdrant の要求の形 | dev の実サーバー (使い捨てコレクション) | 作成 + payload 索引 5 本、ACL の should 前置で他人の点が落ちる、`{"nearest": id}` は元の点を Qdrant 側が除外、uuid フィルタ削除、`config.params.vectors.size` の読み出し |

## まだ通っていないもの

**段 7 (作り直した dev での全件索引 → 検索) は未実施。** 今の dev では通らない:

1. 生成済みの `/etc/rag-system/ai-worker.env` が `PHOTO_IMAGE_EMBEDDING_MODEL` に旧既定を固定している。
2. `metadata.db` は `user_version` が最新なので、`0001_init.sql` に足した 3 表と 1 列が入っていない。

どちらも再セットアップで解決する。作り直したあとに残るのは、実クエリでの体感確認と RRF の重み調整
(現在は 3 つとも 1.0)、そして UI の CDP スナップショット (チップ・似た写真・縮退表示はまだブラウザで見ていない。
vitest は node 環境のみでコンポーネントを描画しない)。

**追記 (2026-09-28)**: dev は 2026-09-21 に作り直した。`ai-worker.env` は SigLIP 2 になり、`metadata.db` にも新しい表と列がある (dev を読んで確かめた)。
上の 1・2 はもう当たらない。チップと似た写真は 2026-09-21 に撤去した。
残りの検証と、実装から漏れた項目は [image-search-unified-remaining-2026-09-28.md](../plan/done/image-search-unified-remaining-2026-09-28.md) にある。
