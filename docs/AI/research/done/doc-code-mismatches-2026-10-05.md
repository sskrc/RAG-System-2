# 文書・画面とコードの食い違い (2026-10-05)

> **2026-10-06 に 9 件とも直した。** 直し方は [doc-code-mismatches-2026-10-06.md](../../plan/done/doc-code-mismatches-2026-10-06.md)、変更の記録は [doc-code-mismatches-2026-10-06.md](../../prs/doc-code-mismatches-2026-10-06.md)。

文書と画面の文章を書き直したとき ([text-style-audit-2026-10-05.md](text-style-audit-2026-10-05.md)) に見つけた、文書か画面の記述とコードが合わない箇所のうち、どちらを直すべきか決められず残したもの。
書き直しの中で直したもの (文書の側が古かったもの) は [text-style-rewrite-2026-10-05.md](../../prs/text-style-rewrite-2026-10-05.md) にある。

## AI チャット (`docs/AI_Chat.md`)

1. 文書は「UUID・inode・`file_uuid`・`source_uuid`・`job_id` はモデルに渡すツール結果では非表示」と書く。実際には次のものがモデルに見える。
   - `search_rag` の `sources[].uuid`
   - `inspect_file` の本文 (`uuid`・`uid`・`gid`)
   - full モードで実行した `ffmpeg_convert` の `operation_result.jobs` (`job_id`・`source_uuid`)
2. フロントの `apps/frontend-web/src/components/AIChat/AIChat.tsx:890` は `raw_outputs.workflow_state.ffmpeg_jobs` を読むが、backend はこの値を入れていない。
3. `search_files` は `max_scan_dirs`・`exact_name` などの引数を受け付けるが、文書の引数表に無い。
4. `present_files` のスキーマの説明は「path か uuid」だが、解決するのは path だけ。
5. `photo_search` のスキーマの引数名は `dir_prefixes`。文書は `dir_prefix` と書く (この名前でも受け付ける)。

## 画面

6. `apps/frontend-web/src/components/Config/UnifiedConfigForm.tsx` の `t()` の既定文言 (英語) が古い。`aiEndpointsDescription` の既定文言は「Chat always uses the first ollama entry」のまま。翻訳キーがあるので画面には出ない。
7. `apps/frontend-web/src/pages/SharedView.tsx` のダウンロード欄は `if (info?.is_dir)` の中にあり、単体ファイル用の文言 (「ダウンロード後はそのまま開けます。」) の分岐は通らない。
8. `shared.footer.secure` (「暗号化済み・安全」) は `SharedView.tsx` で文言の表に入れているが、どこにも表示していない。表示するなら、平文 HTTP の構成 (dev) では事実と違う。
9. `settings.ai.indexingDeviceNote` を「指定したデバイスが使えないときは CPU で処理します」に書き直した。`ai_worker_common.py` の `resolve_yomitoku_device` が CUDA を使えないとき CPU を返すことは確かめたが、管理画面の `ai_index_device_policy` がこの関数まで届くかは追っていない。
