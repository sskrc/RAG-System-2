# 画像検索の統合 — 残り (2026-09-28)

元の計画: [image-search-unified-2026-09-20.md](../done/image-search-unified-2026-09-20.md) (段 0〜4・6 は 2026-09-20〜21 に実施)。
ここには、実装から漏れた小さな項目と、段 7 の実機検証だけを移した。どれも 2026-09-28 にコードを読んで、入っていないことを確かめた。

## 監査で直すもの (ここでは直さない)

照合の途中で見つけた不具合は、監査の文書 ([project-audit-2026-09-25.md](../../research/open/project-audit-2026-09-25.md)) に載せた。
直すのは [project-audit-fixes-remaining-2026-09-28.md](project-audit-fixes-remaining-2026-09-28.md) の段 13・14。

| 監査 | 中身 | 元の計画の項目 |
| --- | --- | --- |
| PA-19 | チャットの `photo_search` で検索語が空だと、SQL の経路を通らず常に 0 件になる | 4-C |
| PA-65 | ACL・所有者の変更が Qdrant の可視性の payload に反映されない | 2-D |
| PA-125 | 人物の命名・統合が字句索引に反映されない | 3-C |
| PA-305 | 類似検出を OFF・意味検索を ON にすると、静止画にベクトルが作られず、起動のたびに全静止画が再索引に回る | 2-E |
| PA-306 | 逆ジオ解決の結果が字句索引に入らない | 3-C |
| PA-308 | ツール説明に、撤去したラベルが残っている | 4-C |
| PA-309 | 人物名を含むクエリに `face=<key>` を足して埋め込む | (調査の 4-5) |

## 段 7. 実機検証

元の計画は「dev を作り直してから」としていたが、dev は 2026-09-21 に作り直してある。2026-09-28 に dev を読んで確かめたこと:

- `/etc/rag-system/ai-worker.env` は `PHOTO_IMAGE_EMBEDDING_MODEL='google/siglip2-base-patch16-256'`、`PHOTO_SEMANTIC_SEARCH_ENABLED='true'`。
- `metadata.db` (09-21 09:38 作成) に `media_image_captions`・`photo_asset_frames`・`photo_search_fts`・`clip_published_model` 列がある。
- `photo_assets` は 768 件で、`clip_published_model` が非 NULL のものが 763 件 (全部 SigLIP 2)、NULL のものが 5 件。
- Qdrant の `photo_clip_v1` は 1,094 点・768 次元。

今も止まっているのは、dev ではなく次の 4 つ。

- recall@10 を測る正解セットが無い。元の計画の段 0 は「人手の正解セットは作らず」としていた。
- 比較の相手に挙げた旧 `semantic-search` は、削除した。
- CLIP 単独・テキスト単独の結果を返す経路が API に無い。RRF の重みは `search_unified.rs` に固定で書いてある。
- 検索の API は POST。共有の dev に流すと、書き込みでないとはいえ POST になる。

項目:

- [ ] `clip_published_model` が NULL の 5 件の内訳を確かめる (ベクトルが無いのか、未公開なのか)。SELECT 1 本で済む。
- [ ] recall を測るかを決める (要判断)。測るなら、正解付きのクエリ 20 本を人が決める。
- [ ] retriever ごとの結果を比べる方法を決める (要判断)。API にデバッグ用の retriever 指定を足すか、encode-text と Qdrant の groups 検索を直接叩くスクリプトを `scripts/` に置くか。
- [ ] RRF の重みを 1 回だけ調整して数字を確定する (コードの変更と再配備が要る)。
- [ ] CDP で目視: 2 文字の日本語 (「東京」)・人物名・ファイル名・機種名・3 ページ目のページング・縮退表示。共有の dev に検索を流す前に、利用者に確かめる。
- [ ] 結果を prs に残す。

## 実装から漏れた項目

| 元の項目 | 残り |
| --- | --- |
| 1-E | ai-worker が返す `dimension` / `text_encoder` を backend で読む (起動時のベンチで使う予定だった) |
| 2-C | 起動時に FTS5 の `compile_options` を検査し、無ければ起動を止める。`db.rs` のテストに、新しい表があることの確認を足す |
| 2-E | `/photos/summary` に `clip_pending` を出す。段 7 で「全件の索引が終わった」を見る材料にする予定だった。作らないなら、段 7 の 1 項目目の SELECT で代える |
| 2-F | テキストのベクトルの LRU キャッシュ (256 件)。ページングのたびに同じクエリを encode し直さないため |
| 2-H | Qdrant への upsert / query を trait (`PhotoVectorIndex`) にし、テストで in-memory の実装を使う |
| 3-C | EXIF (`upsert_media_metadata`) の更新のときに Text ジョブが入るかを確かめる。入っていなければ足す |
| 3-F | 字句検索のテストの種に「渋谷区」(3 文字の地名) と人物名を足す |
| 4-D | CLIP とテキストの retriever を空にし、FTS だけで 1 本通して `has_more` を確かめる統合テスト |

## 進捗

| 項目 | 状態 |
| --- | --- |
| 段 7 実機検証 | ⬜ (recall とその比べ方は要判断) |
| 1-E・2-C・2-E・2-F・2-H・3-C・3-F・4-D | ⬜ |
