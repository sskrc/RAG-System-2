# 全体の精査: 不具合・効率・無駄 (2026-12-26)

状態: 修正済み (2026-12-26)。直した内容は [project-review-fixes](../../prs/project-review-fixes-2026-12-26.md)、残りは [project-review-remaining](../../plan/open/project-review-remaining-2026-12-26.md)。

1b673129 のソースを 10 の領域に分けて読んだ。事実だけを書き、直し方は書かない。セキュリティの指摘と、利用者の操作でサーバーを重くできる件は、直すまで利用者の手元に置く (公開の決まり)。

「測った」と書いたもの以外は、コードを読んだ結果。実機・実ブラウザでは確かめていない。試験とビルドは流していない。

## 不具合

- **インストーラの段の途中の失敗が「completed」になる。** `setup/lib/common.sh` の `run_timed_step` は段を `if "$@"` で呼ぶ。bash は `if` の条件の中で errexit を無視するので、段の結果は最後のコマンドで決まる。関数だけを取り出して動かし、途中の `false` の後も進んで rc=0 になった。
- **コンテナの起動の失敗が 0 で返る。** `setup/host/40-lxd.sh` は `if lxc start …; then … fi` の後で `$?` を読む。
- **索引の worker に動画の字幕が届かない。** `rag_index_worker/units.rs` の `stored_subtitles` は `/api/v1/worker/files/<uuid>/subtitles` を頼むが、経路は `/api/fs/…` にしかない。404 は「無い」として扱われ、記録も残らない。
- **ZIP のダウンロードに 4 GiB を超えるファイルがあると途中で切れる。** `services/zip.rs` の項目の設定に `large_file` が無い。
- **ZIP に読めなかったファイルが黙って抜ける。** 同じ関数が、記録を残さずに次へ進む。
- **人物の更新が途中で失敗すると、顔のクラスタの割り当てが消える。** `photo_store/people.rs` の `update_person` はトランザクションを使わず、先に消してから足す。`INSERT OR IGNORE` は外部キー違反を無視しない (メモリ DB で確かめた)。
- **最後の試行と重なった上書きが索引されない。** `task_queue_store.rs` の `fail` は `rerun` を見ない。
- **中断した取得の再開で新旧の中身が混ざりうる。** `api/serve.rs` は `If-Range` を見ない。
- **MCP のツールの一覧が 1 頁目だけ。** `mcp/connection.rs` は続きを頼まない。
- **PSD・XCF・ipynb・URL のプレビューで、前のファイルの中身が後から出うる。** 読み込みの effect に取り消しが無い。
- **モバイルの同期の記録を、複数の `SyncStore` が排他なしで書く。**
- **英語の複数形が出ない。** `_plural` の鍵 10 個は i18next 26 では使われない。
- **`git-update.sh` は、どのブランチでも main を push する。** 日本語名のファイルの扱いにも誤りがある。

## 効率

サーバーの側の遅い問い合わせなど、利用者の量で重くなる件は手元に置いた。

| 場所 | 起きること | 値 |
|---|---|---|
| `photo_index_worker.rs` `generate_face_thumbnails` | 顔の数だけ原本を読み直す | 未計測 |
| `chat/ui/markdown/ChatMarkdown.tsx` | 流れている回答を、更新のたびに全文から解析 | 測った: 5,000 字で 36 ms、1 万字で 69 ms |
| `RagSystemChat/useRagChatHost.ts` | ジョブの進捗のたびに会話の全行を描き直す | 計算 |
| モバイル `sync_store.dart` | 20 件ごとに記録を全部書き直す | 計算: 2 万枚で累計約 3 GB |
| `i18n.ts`・`PhotoLightbox.tsx`・`RagFilePreview.tsx` | 両方の言語の辞書と、全ビューアの判定を先に読む | 辞書 gzip 約 218 KB、判定 約 287 KB (上限の目安) |
| `api/serve.rs` | 配信を既定の小さい塊で読む | 未計測 |

## 無駄

- `core/src/music_score/` の `import/`・`rewrite.rs`・`compare.rs` は、試験のほかに呼び手が無い (3,916 行、試験込み)。
- `chat/contract/` に、廃止したチャットサーバーのトークンの取り決めが約 200 行残る。
- 試験だけが使う、または使われない pub が約 450 行 ([残り](../../plan/done/code-quality-review-remaining-2026-12-24.md) の Q7 と重なる)。
- 使われない依存: Web の `@cornerstonejs/codec-charls`・`codec-libjpeg-turbo-8bit`・`codec-openjph`、fs の `argon2`、core の試験用 `tower`。
- OIDC のクライアントの組み立てが `api/auth.rs` の 2 か所で同じ。
- 使われない翻訳の鍵が約 94 件。

## 読んでいない範囲

vendor と `public/` の外部資産の中身、各ビューアの解析器の本体、アーカイブの個別の復号器、楽譜の解析の本体、稼働中の環境。
