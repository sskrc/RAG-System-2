# AI チャットの photo_search が返らない: 埋め込みサーバーの占有 (2026-09-24)

修正: [prs/photo-search-embedding-starvation-2026-09-24.md](../../prs/photo-search-embedding-starvation-2026-09-24.md)

## 症状

チャットで「船が写っている画像を探して」と頼むと `photo_search` の `tool_start` のまま
4 分以上止まる。アシスタント行は `status=streaming` のまま DB に残る。うまくいく回もある。
再起動前には次の 1 行が出ていた。

```
WARN fs::api::photos::search_unified: photo search retriever failed retriever="text"
  error=... failed to call llama-server embeddings endpoint: error sending request for url (http://127.0.0.1:6900/v1/embeddings)
```

## 切り分け (rag-system-dev)

- CLIP の `POST /api/ai/photo/encode-text` は即 200。止まっているのは text retriever
  (bge-m3 のクエリ埋め込み)。
- `curl http://127.0.0.1:6900/v1/embeddings -d '{"input":"船が写っている"}'` が 120 秒で 3 回連続タイムアウト。
  `/health` は `ok`。llama-server は `--parallel 1` で、ログには 1 件 0.15 秒の埋め込みタスクが
  番号 13000 台まで途切れず流れていた。
- `rag-index-worker` は `double_hana_minato_ne` と `double_hana_minato_ne_v2` の 2 件を
  `stage=embed` → 約 5 分後に `ERROR failed to call llama-server` → 再試行、と繰り返していた。
  1 回の EMBED は `units=9525; unit_types={"metadata":1,"text_chunk":9524}`。

## 原因

1. **拡張子なしの WebM がテキストとしてチャンク化された。** 2 件は 33 MB の通常ファイル
   (`file` で WebM、先頭 `1a45dfa3`)。チャットの `yt_dlp_download_search` で AI が
   `output_path: /double_hana_minato_ne_v2` (存在しないフォルダのつもり) を渡し、
   `resolve_ytdlp_destination` がそれをファイル名として解釈したうえで、ダウンロード 1 本のときは
   実ファイルの拡張子を捨ててその名前で保存していた。インデックス側は
   `is_text_extension(&ext) || ext.is_empty()` で拡張子なしを無条件にテキスト扱いしていた。
2. **1 ファイル分の全ユニットを 1 リクエストで埋め込んでいた。** 9,525 入力 × 約 0.15 秒 ≈ 24 分で、
   クライアントのタイムアウト (300 秒) を大きく超える。切断後も llama-server は捨てられた入力を
   処理し続け、そこへ再試行が同じ量を積むので、キューが空かなくなる。スロットが 1 つなので、
   後から来た検索クエリの埋め込み (photo_search の text retriever、search_rag) はこの後ろで待つ。
3. photo_search 自体は text retriever が失敗すれば残りの retriever で結果を返す作りだが、
   失敗するまで (HTTP タイムアウト 300 秒) 待つため、チャットからは止まって見えた。

## 対象外のまま

- チャットで yt-dlp が作った拡張子なしの 2 ファイル自体は、名前を変えずに残している
  (ユーザーデータのため)。今はパス名だけでインデックスされている。
