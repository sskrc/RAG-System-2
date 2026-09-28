# 立てたまま閉じていない plan を、済んだ部分と残りに分けた (2026-09-28)

調査: [open-plans-review-2026-09-28.md](../research/done/open-plans-review-2026-09-28.md) (plan/open の 8 本を今のコードと突き合わせた記録)。

利用者の指示で、次のようにした。

- 自動アルバムは行わないので done へ移す。AI エージェント向け設定も done へ移す。
- ほかの plan は、実装済みの部分を done へ移し、実装されていない部分だけを open に残す。
- 古くなった文書を今の事実に合わせて直す。

## 分け方

済んだ部分は**元の名前のまま** `done/` へ移し、残りは `<元の slug>-remaining-2026-09-28.md` として `open/` に新しく作った。
コードのコメント (`scheduler.rs`・`index.css`・`media.rs`・`netron-hardening.patch`・`ocr_worker.py` と、会話の保存まわりの 14 か所) が元の名前で指しているのは、どれも実装済みの設計のほうなので、名前は done の側に残した。
research も同じ形にした。済んだ部分の事実を残りに縮めると、コメントが指している理由が消えるため。

| 元の文書 | done に残したもの | open に移したもの |
| --- | --- | --- |
| plan `project-audit-fixes-2026-09-26.md` | 段 0〜3 と段 4 の 8 件、決めた 2 件 | [project-audit-fixes-remaining-2026-09-28.md](../plan/open/project-audit-fixes-remaining-2026-09-28.md): 段 4〜21 の 279 件、進め方・順番・決めること・検証 |
| plan `image-search-unified-2026-09-20.md` | 段 0〜4・6 (撤去した段 5・6-B・6-C は撤去と明記) | [image-search-unified-remaining-2026-09-28.md](../plan/open/image-search-unified-remaining-2026-09-28.md): 段 7 と漏れた 8 項目 |
| plan `video-search-2026-09-20.md` | 段 1〜5 | [video-search-remaining-2026-09-28.md](../plan/done/video-search-remaining-2026-09-28.md): 2-C・2-D・段 6 |
| plan `ai-chat-multi-session-2026-09-23.md` | 段 1〜4 | [ai-chat-multi-session-remaining-2026-09-28.md](../plan/open/ai-chat-multi-session-remaining-2026-09-28.md): 任意の段 5 |
| plan `index-group-aware-scheduling-2026-09-21.md` | 段 1〜9 | [index-group-aware-scheduling-remaining-2026-09-28.md](../plan/done/index-group-aware-scheduling-remaining-2026-09-28.md): 段 10 |
| plan `yomitoku-ocr-speedup-2026-09-21.md` | 段 1 と「採らない案」 | [yomitoku-ocr-speedup-remaining-2026-09-28.md](../plan/open/yomitoku-ocr-speedup-remaining-2026-09-28.md): 段 2〜6 |
| plan `photo-auto-albums-2026-09-19.md` | 全部 (行わない) | — |
| plan `agent-tooling-2026-09-17.md` | 全部 (行わない) | — |
| research `ai-chat-session-storage-2026-09-23.md` | 全部 (直す前の状態の記録) | [ai-chat-session-storage-remaining-2026-09-28.md](../research/open/ai-chat-session-storage-remaining-2026-09-28.md): 元の 4 と 7 |
| research `yomitoku-ocr-slow-2026-09-21.md` | 全部 | [yomitoku-ocr-slow-remaining-2026-09-28.md](../research/open/yomitoku-ocr-slow-remaining-2026-09-28.md): 検出器・AR デコード・版の上限 |
| research `image-search-architecture-2026-09-20.md` | 全部 (残りの 2 つは監査の PA-305・PA-309 へ) | — |
| research `video-search-2026-09-20.md`・`video-search-prior-art-2026-09-20.md` | 全部 (残りの 1 つは video の remaining の 2-D へ) | — |
| research `photo-auto-albums-2026-09-19.md`・`agent-tooling-2026-09-17.md` | 全部 (行わない) | — |
| research `open-plans-review-2026-09-28.md` | 全部 (この整理で済んだ) | — |

done に移した文書には、冒頭に「何を実施したか・何をどこへ移したか」を書いた。
画像検索と動画検索の plan は、実装済みの項目にチェックを入れ、計画と違う形で入ったところを「→ 実装:」で注記した。

## 監査に足したもの

照合で見つけた不具合を、監査の続きの番号で [project-audit-2026-09-25.md](../research/open/project-audit-2026-09-25.md) に足した。手でコードを読んで確かめたもので、別のエージェントの検証はしていない。

| ID | severity | 中身 | 直す段 |
| --- | --- | --- | --- |
| PA-305 | medium | 類似検出を OFF・意味検索を ON にすると、静止画にベクトルが作られず、起動のたびに全静止画が再索引に回る | 13 |
| PA-306 | low | 逆ジオ解決の結果が字句索引に入らない | 13 |
| PA-307 | medium | AI チャットのファイル移動が、移動元の親の書き込み権を見ない (PA-42 と同じ形) | 6 |
| PA-308 | low | `photo_search` のツール説明に、撤去したラベルが残っている | 14 |
| PA-309 | low | 人物名を含むクエリに `face=<key>` を足して埋め込む。以前は監査の「既知だったもの」に置いていた | 13 |

これで監査は 279 件 (critical 1 / high 46 / medium 128 / low 104)。

## 直した古い記述

- 冒頭で「未着手」と書いていた plan 5 本 (実際に未着手だったのは自動アルバムだけ)。
- 画像・動画検索の plan の、本文のチェックボックスと進捗表の食い違い。撤去した「似た写真」・ラベルを今もあるように書いていた箇所。
- 画像・動画の検証が「dev の作り直し待ち」としていた理由 (dev は 2026-09-21 に作り直してある)。実装記録 2 本には追記で書いた (prs は書き換えない)。
- チャットの plan の「開いた会話のモデルへ切り替える UI はまだ無い」(bb91908 で入った)。DDL に `preview` 列が無かったこと。
- 監査の文書の「まだ何も直していない」・件数の表の主なものに直した PA-153・PA-193 が残っていたこと・傾向の節の「フロントの 3 件は残っている」。
- 監査の修正計画の段 1・段 2 の共通部品の名前 (実装では `guard_user_content`。`check_visible_direct` と `can_manage` は作らなかった)。
- 段 4 の 8 件に実装記録が無かったので [project-audit-untrusted-content-2026-09-28.md](project-audit-untrusted-content-2026-09-28.md) を書いた。
- 利用者向け文書: `docs/ai-features.md` の統合写真検索 (3 つの retriever・足切り・融合を書いた)、`docs/architecture.md` の API とワーカーの表 (統合検索と `photo_search_index_worker` を足した)。
- `docs/AI/README.md` の「いま置いてあるもの」(09-23 から止まっていた)。open の一覧だけにした。
- 移した文書を指す相対リンクと、その表示の文字列。今回とは別に切れていたリンク (done へ移った文書を open のまま指していた 7 か所、`apps/` への階層違い 2 か所) も直した。
  直していないのは、削除したファイル (`chatHistoryPersistence.ts`) へのリンクと、本文の例示 (`images/a.png` など)。

## 確認

- 監査の本文の ID は 279 件で、修正計画の未チェックの行 (279 件) と一致する。直した 29 件は本文に残っていない。
- docs/ の中の相対リンクを全部たどり、切れているのは上の「直していない」ものだけになった。
- コードは変えていない。
