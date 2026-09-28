# 立てたまま閉じていない plan の精査 (2026-09-28)

調査だけ。どれをやるか・どう直すかはここには書かない。

**ここから出た整理は、同じ日に済ませた** (記録は [open-plans-split-2026-09-28.md](../../prs/open-plans-split-2026-09-28.md))。
済んだ部分は元の名前のまま done へ移し、残りは `*-remaining-2026-09-28.md` として open に分けた。
「文書が今の事実と合っていない」に挙げた記述は直した。「どの文書にも無い不具合」の 4 件は、監査の PA-305〜PA-308 に移した。
以下は、照合した時点 (HEAD 5617875) の記録。

`plan/open/` の 8 本を、本文のチェック・進捗表・冒頭の状態書き・今のコード (HEAD 5617875) と突き合わせた。
dev (`rag-system-dev`) は読み取りだけ (設定ファイルの grep、`mode=ro` の SELECT、Qdrant の GET) で、書き込み・再起動・POST はしていない。
テスト (cargo / pytest / vitest) は走らせていない。

## 要約

| plan | 進捗表 | コードの実際 | 残っているもの |
| --- | --- | --- | --- |
| `project-audit-fixes-2026-09-26.md` | 段 0〜3 ✅、段 4 一部、段 5〜21 ⬜ | 表のとおり。未完了の行で、実は直っていたものは 0 件 | 274 件 (critical 1 / high 46 / medium 126 / low 101) |
| `image-search-unified-2026-09-20.md` | 段 0〜4・6 ✅、段 5 全廃、段 7 🔶 | 本体は入っている。計画と違う形で入った項目と、入っていない小項目がある | 段 7 (recall の計測・文書の更新) と、入っていない小項目 |
| `video-search-2026-09-20.md` | 段 1〜5 ✅、段 6 ⬜ | 本体は入っている。2-C・2-D は入っていないのに段 2 が ✅ | 段 6 (検証)、2-C・2-D |
| `ai-chat-multi-session-2026-09-23.md` | 段 1〜4 ✅、段 5 (任意) ⬜ | 表のとおり | 段 5 の 5 項目 |
| `index-group-aware-scheduling-2026-09-21.md` | 段 1〜9 ✅、段 10 ⬜ | 表のとおり | 段 10 (実機検証) |
| `yomitoku-ocr-speedup-2026-09-21.md` | 段 1 済み、段 2〜6 ☐ | 表のとおり | 段 2〜6 |
| `photo-auto-albums-2026-09-19.md` | 全段 ⬜ | 何も入っていない | 全部 (やるかどうかも未決) |
| `agent-tooling-2026-09-17.md` | 全段 ☐ | 何も入っていない | 全部 |

本当に手が付いていないのは下の 2 本 (自動アルバム・エージェント向け設定) だけ。
残りの 6 本は大半が入っていて、残っているのは検証・任意の後段・判断待ちのどれか。

## 文書が今の事実と合っていない

- **冒頭で「未着手」と書いている plan が 5 本**ある。実際に未着手なのは `photo-auto-albums` だけ。
  - `ai-chat-multi-session` は段 1〜4 が済んでいる。
  - `image-search-unified` と `video-search` は本体が入っている。
  - `project-audit-fixes` は段 0〜3 が済んでいる。冒頭の「対象は 303 件」も、今は 274 件。
- `image-search-unified` と `video-search` は、進捗表が ✅ なのに本文のチェックボックスが `[ ]` のまま
  (image 1-A〜4-D、video 1-A〜4-E)。逆に image の 6-B・6-C (似た写真・ラベルチップ) は、撤去したのに `[x]` のまま。
- 09-21 (0520e2b) に撤去した機能を、まだあるものとして書いている箇所がある。撤去した機能は「似た写真」・ラベル・
  `find_similar_photos`・`GET .../similar`・`photo_asset_labels`。
  - image: 事実表・2-C・2-D・2-G・3-C・4-A〜4-D・進捗表の段 4・「気を付けること」
  - video: 段 5 の「似た写真は動画にも効く。ラベルも動画に付く」
- image 段 7 と video 段 6 は「dev を作り直してから」と書いているが、dev は 09-21 に作り直してある (下の「検証を止めているもの」)。
- `ai-chat-multi-session` 段 4 の「既存の会話を開いたときに model_id 列へ切り替える UI はまだ無い」は事実ではない。
  bb91908 (09-23 14:47) で入っている (`AIChat.tsx:439`、`useChatSessions.ts:172-174`)。plan の最後の更新は、その 3 分前だった。
  段 1 の DDL には、実物にある `ai_chat_attachments.preview` 列が書かれていない。
- `index-group-aware-scheduling` が前提に挙げる調査 `second-caption-row-unused-2026-09-21.md` は、`research/done/` に移っている。
- `ai-chat-session-storage-2026-09-23.md` (research/open) は、plan の段 1〜4 で直した前の状態を今のこととして書いている
  (IndexedDB に 1 本、サーバーは何も持たない)。残作業だけに縮めていない。

## plan ごと

### 1. `project-audit-fixes-2026-09-26.md` (全体監査の修正)

段ごとの残り (plan の未チェックの行):

| 段 | 内容 | 残り | 内訳 |
| --- | --- | --- | --- |
| 4 | 信頼できない内容をアプリのオリジンで動かさない | 1 + 番号なし 2 | high 1 (PA-38)。ほかに PA-193 の残り (本文 API が .js を読める型で返す) と、任意の SPA の CSP |
| 5 | 共同編集・保存で文書を壊さない | 12 | critical 1 (PA-186) / high 4 / medium 6 / low 1 |
| 6 | ファイル操作の認可を 1 か所に | 9 | high 3 / medium 4 / low 2 |
| 7 | 写真の人物・グループの認可 | 11 | high 3 / medium 7 / low 1 |
| 8 | 上書きと削除でデータを失わない | 14 | high 5 / medium 7 / low 2 |
| 9 | ワーカーの失敗・SKIP を空の成功にしない | 22 | high 4 / medium 15 / low 3 |
| 10 | プロセスを止めない | 22 | high 6 / medium 10 / low 6 |
| 11 | 子プロセスと一時ファイル | 16 | medium 8 / low 8 |
| 12 | ストレージのバックエンド | 12 | high 2 / medium 8 / low 2 |
| 13 | 写真の検索と索引 | 16 | high 2 / medium 5 / low 9 |
| 14 | AI チャット | 14 | high 2 / medium 4 / low 8 |
| 15 | フロントの共通の約束 | 31 | high 4 / medium 7 / low 20 |
| 16 | 写真 UI | 11 | medium 4 / low 7 |
| 17 | ビューア | 49 | high 5 / medium 30 / low 14 |
| 18 | 構築スクリプトと公開面 | 19 | high 3 / medium 7 / low 9 |
| 19 | モバイルアプリ | 9 | high 2 / medium 4 / low 3 |
| 20 | 利用者向け文書 | 6 | low 6 |

調査の本文 (`project-audit-2026-09-25.md`) の件数 (critical 1 / high 46 / medium 126 / low 101) とも合っている。
plan で ✅ の項目は、どれも調査の本文から消してある。

**どう確かめたか**: 未完了の 274 件のうち、調査の本文が参照しているファイルが 09-26 の再検証 (81df8a5) より後に変わったものは 48 件あった。
この 48 件と PA-117 は、コードを読み直した。残りの 225 件は、参照しているファイルが 81df8a5 から変わっていないので、09-26 の判定がそのまま使える。

**結果**: 読み直した 49 件は、全部が今も主張どおり。
09-27〜28 の修正 (段 1〜3 のセキュリティ修正、AI チャットの write_file・create_directory・回答のストリーミング・提示ファイル) は同じファイルを触っているが、どの項目の箇所にも触れていない。
行番号だけはずれている (例: PA-194 の `runtime.rs:1264-1270` は今 `:1300-1306`)。

**plan の前提が今のコードとずれてきたところ**

- 段 1 の共通部品は plan では `guarded_inline_response(content_type, body)` だが、実装は `guard_user_content(builder, content_type)` / `guard_user_content_with` になった。
  段 2 の `check_visible_direct` / `can_manage` は作っていない (各行の結果欄にはそう書いてある)。
  調査の本文 72 行目は、`inline_content_guard_headers` を今もある関数のように書いている。
- 段 6 の `authorize_unlink` の入口の一覧に、AI チャットの移動 `execute_move_file` (`ai_chat/operations.rs:350`) が入っていない。
  - 見ているのは対象の `check_writable` (`:361`) と移動先の親だけで、移動元の親を見ていない。PA-42 と同じ形。
  - 81df8a5 の時点からある。監査の本文にも載っていない。
- 段 14 の PA-194: 69d89e2 から、ツールが有効でも各ステップの本文が draft_token として画面に流れるようになった。
  - 停止を押すと、画面にはそこまで流れた下書きが本文として残る (`AIChat.tsx:1497-1505`)。
  - サーバーの `final_reply` が決まるのは、ツール呼び出しの無いステップが終わったときだけ (`runtime.rs:279` 付近)。
  - そのため、plan どおりステップの途中で止める API を足すと、画面には途中の本文があるのに保存される行は空になる。停止した時点の下書きをどう扱うかが plan に書かれていない。
- 段 14 の「ターンコントローラ」: ターンごとの状態に `answerRef` (`StreamedAnswer`、`AIChat.tsx:1736`) が増えた。
  調査の PA-195 にある `fullContentRef` は、`answerRef` に名前が変わっている。
- 段 14 の「行の分け方を 1 関数に」: 列挙している 4 か所 (read_file / grep / edit_file_lines / text_diff) のほかに、
  `edit_match.rs:52` の `file_lines` (`\n` だけで切る) がある。PA-117 に関わる。
- 段 4 の PA-38 にある「srcDoc の先頭に CSP の meta を差す」と同じことをする部品が、PA-175 で `buildMailSrcDoc` (`utils/mailSrcDoc.ts`) としてできている。

**利用者の判断待ち** (plan の「決めること」のうち、まだ決まっていないもの):
PA-16 の env の重ね方、PA-34 の非 UTF-8、SPA の CSP、規模 L の 3 件 (PA-86・PA-194・PA-203) を別の plan に切り出すか。
PA-4 と PA-153・PA-193 は、推奨どおりに実施した。

### 2. `image-search-unified-2026-09-20.md` (画像検索の統合)

計画どおりに入ったもの: 1-A〜1-D・1-F・1-G、2-A、3-A・3-B・3-D・3-E、6-A・6-D・6-E・6-F。
撤去したもの: 段 5 の全部と、6-B・6-C (0520e2b)。

計画と違う形で入ったもの:

| 項目 | 計画 | 実装 |
| --- | --- | --- |
| 1-H | `test_photo_analyze_batch.py` に足す | 新しいファイル `tests/test_encode_text_api.py` (200 / 403 / 404 / 400 / チャンクは全部ある) |
| 2-B | 次元が違えば起動を止める | そのジョブをエラーにする (`photo_search_index_worker.rs:242-252`) |
| 2-C | FTS に `ino UNINDEXED` 列 | rowid = ino (`0001_init.sql:314`) |
| 2-D | 呼び出し元から直接ジョブを投げる | PhotoEvent の購読と `media_meta.rs:24-31`。owner / ACL の計算は RAG 側と共有せず、独自に書いた (`:330-346`) |
| 2-F | `PhotoIndexAiClient` に 10 s | `common/photo_embedding.rs` に 20 s |
| 2-G | `search_by_clip` と `search_by_point` | groups 版の `clip_candidates` になった。`search_by_point` は撤去 |
| 4-A | `list_assets_by_inos` を新設し、240 件を超えたら 600 件に広げる | `PhotoAssetQuery.inos` で渡し、候補の深さは 300 件で固定 (7594519)。0520e2b で足切りが加わった |

入っていないもの:

- 1-E: ai-worker が返す `dimension` / `text_encoder` を、backend で読む箇所が無い。
- 2-C: 起動時の FTS5 の `compile_options` 検査。`db.rs` のテスト (420-449) にも、新しい表があることの確認が無い。
- 2-D: ACL・所有者の変更を Qdrant の payload に書く処理 (`qdrant.rs:338` の `set_payload_by_filter` は、呼び出し元が 0 件)。監査の PA-65 と同じ。
- 2-E:
  - `/photos/summary` の `clip_pending`。
  - `tasks:clip` の起動条件は、動画だけ `similarity || semantic` になり、静止画は `similarity` のまま (下の「どの文書にも無い不具合」1)。
- 2-F: テキストのベクトルの LRU キャッシュ。
- 2-H: `PhotoVectorIndex` trait と、in-memory の実装。
- 3-C: Text ジョブを投げる場所のうち 2 つが無い。人物の命名・統合 (監査の PA-125 と同じ) と、逆ジオ解決 (下の 2)。EXIF の更新のときに投げるかは未確認。
- 3-F: テストの種のうち「渋谷区」と人物名「田中」。
- 4-D: CLIP とテキストを空にし、FTS だけで `has_more` を確かめる統合テスト。
- 段 7: recall@10 の計測、RRF の重みの調整、`docs/ai-features.md:106` と `docs/architecture.md:32` の更新、done への移動。
  09-21 に dev でやったのは、足切りの前後の件数を比べたことと、CDP での目視 (電車・夜景・ケーキ) だけ。

### 3. `video-search-2026-09-20.md` (動画のフレーム単位化)

計画どおりに入ったもの: 1-A・1-B・1-D・1-E、2-A、3-B・3-C、4-A・4-B・4-E。

計画と違う形で入ったもの:

| 項目 | 計画 | 実装 |
| --- | --- | --- |
| 1-C | フレームのベクトルは SQLite に持たない | `photo_asset_frames` として SQLite にも持つ (`0001_init.sql:293-298`) |
| 3-A | シーンの切れ目の閾値は例えば 0.9 | 0.75。長く続くシーンを優先して選ぶ (`video_frames.rs:94,113`) |
| 4-C | 静止画の OCR と動画の文字起こしを別々に読む | 1 本のクエリのまま、変数名を `read_text` に直しただけ (`search.rs:260-276`) |
| 4-D | 字幕を `media_metadata` に載せる | 文字起こしとして扱う (`common/subtitles.rs:90`) |
| 5 | Media Fragments の `#t=` でシークする | `currentTime` (seekRequest) でシークする (`VideoPlayer.tsx:735-769`) |

入っていないもの:

- 2-B の公開共有の分: 公開共有の検索の応答に、`match_frame_ms` と `search_meta` が無い。監査の PA-256 と同じ。
- 2-C: 文字起こしのチャンクから時刻を出す処理。plan には「段 4 でよい」とあるが、段 4 にこの項目は無い。
- 2-D: Qdrant 側で `media_type` を絞る条件 (`search_unified.rs:556-558` にあるのは ACL の条件だけ)。
- 段 6:
  - グループ検索の畳み込み (`query_point_groups`) の単体テスト。
  - dev での実測 (17 本の索引時間、日本語クエリ 10 本、時刻の妥当性)。

### 画像 段 7 と動画 段 6 の検証を止めているもの

dev で確かめたこと:

- `/etc/rag-system/ai-worker.env` (mtime 09-21 12:32) は、`PHOTO_IMAGE_EMBEDDING_MODEL='google/siglip2-base-patch16-256'`、
  `PHOTO_SEMANTIC_SEARCH_ENABLED='true'`。backend.env も SigLIP 2 と `photo_clip_v1` になっている。
- `metadata.db` は 09-21 09:38 に作られていて、`media_image_captions`・`photo_asset_frames`・`photo_search_fts`・`clip_published_model` 列がある。
  撤去した `photo_asset_labels` の表も残っている (作られたのが撤去の前なので)。
- `photo_assets` は 768 件で、`clip_published_model` が非 NULL のもの 763 件 (全部 SigLIP 2)、NULL のもの 5 件。NULL の理由は未確認。
- Qdrant の `photo_clip_v1` は 1,094 点・768 次元・green。
- backend のバイナリは 09-28 10:20 のビルドで動いている。

つまり、plan にある「dev を作り直さないと通らない (ai-worker.env が旧モデルに固定・表が無い)」は今は成り立たない。今も残っている障害は次のとおり。

- 画像:
  - recall@10 の正解セットが無い。段 0 は「人手の正解セットは作らず」と書いている。
  - 比較の相手に挙げた旧 `semantic-search` は、削除した。
  - CLIP 単独の結果を返す経路が API に無い。
  - RRF の重みは、コードに固定で書いてある (`search_unified.rs:356-372`)。
  - `clip_pending` が無い。
- 動画:
  - 日本語のクエリ 10 本と「全キーフレーム」で引いた答えは、調査の文書に 5 本分しか載っていない。
  - 計測のスクリプトが、リポジトリに無い (`scripts/`・`benchmarks/` に該当なし)。
- どちらも、検索の API は POST。共有の dev に流すと、書き込みでないとはいえ POST になる (今回は試していない)。

### 4. `ai-chat-multi-session-2026-09-23.md` 段 5 (任意)

| 項目 | 状態 | 今のコード |
| --- | --- | --- |
| タイトルの LLM 命名 | 入っていない | 先頭 40 字で決める命名だけ (`ai_chat/persistence.rs:83-95`、`:276-286`)。命名用の設定も無い |
| 会話をまたいだ全文検索 | 入っていない | ai_chat の 3 つの表に FTS は無い |
| 走っているターンへの再アタッチ | 入っていない | `GET /ai/chat/sessions/:id/stream` は無い。イベントのバッファも無く、送り先は mpsc(128) の 1 本だけ (`runtime.rs:1274-1288`) |
| 履歴をトークン予算で選ぶ | 入っていない | 今も `AI_CHAT_HISTORY_MESSAGES` (既定 8) 件を `LIMIT` で取るだけ (`ai_chat_store.rs:559-586`) |
| 承認待ちの operation を DB へ | 入っていない | プロセス内の `HashMap` のまま (`safety.rs:17-26`)。session_id を持たない |

ほかの計画と重なっているところ:

- 再アタッチは、監査の PA-194 (段 14) と同じ場所を触る。`active_turns` (`persistence.rs:29`) と、ストリームを spawn する箇所 (`runtime.rs:1281-1284`) の 2 つ。
- 承認待ちの DB 化は、PA-195 と同じ pending store を触る。ただし PA-195 の方針は、フロントだけで閉じている。

前提の食い違い:

- 固定費 5,951 トークンは 09-22 に測った値。その後、run_code (09-24)・メディア (09-25)・create_directory (09-27) のツールが増えた。今の値は測っていない。
- FTS の「写真検索と同じ形なので前例がある」とあるが、`photo_search_fts` は外部コンテンツ表ではない。CJK を 2 文字ずつに分けて入れた、ふつうの FTS5 の表。

### 5. `index-group-aware-scheduling-2026-09-21.md` 段 10

段 7〜9 は今のコードにある (`rag_index_worker/mod.rs:874-908`、`scheduler.rs:53,69-105,315-317`、`mod.rs:737-927`)。
ただし 2 パスで配る本体 (mod.rs) を直接確かめる単体テストは無い。テストがあるのは `scheduler.rs` の 6 本だけ。

dev のエンドポイント表 (`system_config.db` の `ai_endpoints`、backend.env の `AI_ENDPOINTS` は空):

| service | group | caption |
| --- | --- | --- |
| ollama (gemma4:e4b) | gpu1 | **true** |
| whisper / yomitoku / face / clip | gpu1 | — |
| ollama (gemma4:e4b) | P40 | false |
| openai (Bonsai2) | P40 | false |
| ollama (qwen3.8) | H100 | false |

キャプションの候補は `caption=true` の行だけ (`common/config.rs:323-324`)。今は gpu1 の 1 本しかない。
なので段 10 の条件「キャプションの行が 2 本とも届く」は、H100 が応答するかどうかより前に、今の設定では作れない。
group は今 3 つある (plan は gpu1 と H100 の 2 台として書いている)。prs に書いた H100 の宛先と、今の表の H100 の行の宛先も違う。

### 6. `yomitoku-ocr-speedup-2026-09-21.md` 段 2〜6

| 段 | 状態 | 今のコード |
| --- | --- | --- |
| 2 fp16 の autocast | 入っていない | `ocr_worker.py:330` は `self.analyzer(img_cv2)` をそのまま呼ぶ。ai-worker 全体で `autocast` は 0 件 |
| 3 検出器の計測 | 入っていない | 計測のコードも記録も無い |
| 4 `max_label_length` | 入っていない | ai-worker に 0 件 |
| 5 1 枚ごとの OCR の時間 | 入っていない | `OcrOutcome` (`rag_index_worker/ocr.rs:23-29`) に時間の欄が無く、OCR の経路は `log_index_event` を呼ばない。同じことをしている先例は、キャプション (`ollama.rs:465-502`) と whisper (`ingestion.rs:1156-1178`) の `duration_ms` |
| 6 Python 3.13 | 入っていない | dev の venv は Python 3.14.4 / yomitoku 0.4.1 / torch 2.14.0 |

段 2〜4 は「段 1 のあとで測り直してから決める」となっているが、測り直した記録はどこにも無い。
段 3 の材料になる、段 1 のあとの段ごとの時間は、調査 (`yomitoku-ocr-slow-2026-09-21.md` 131-143 行) にある。
`ocr_worker.py` の最後のコミットは、段 1 の 0f99c8d。

### 7. `photo-auto-albums-2026-09-19.md`

何も入っていない。

- `photo_albums` (`0001_init.sql:509-520`) にも `photo_geocode_cache` (`:501-507`) にも、plan が足すと書いた列は無い。
- worker・store・設定も無い (`auto_album` はリポジトリで 0 件)。

材料があるという骨格は今も合っている。

- Nominatim のキーの列挙は `api/photos/places.rs:450-453,494,497` にある。
- `PhotoEvent::AssetChanged` もある (`common/event.rs:78-86`)。

plan の文面と今のコードが食い違うところ:

- 段 2 の「`asset_index_visible_for_user` と同じ条件」: この関数 (`photo_store/settings.rs:123-130`) が見るのは、インデックス設定 (フォルダ・拡張子のルール) だけで、ACL は見ない。
  ACL まで含めた判定は `asset_visible_in_photo_index` (`api/photos/visibility.rs:29-35`)、SQL 版は `AssetVisibilityFilter` と `append_user_index_filter`。
- 段 2 の「`PhotoEvent::AssetChanged` (indexed)」: `indexed` という status も reason も無い。近いのは status `ready` と reason `index_result`。
- 段 2 の設定名 `photos.auto_albums.{…}`: settings_table は大文字の env 名 1 行ずつの形で、ドット区切りの名前は無い。
- 段 4 の `OLLAMA_CHAT_MODEL`: 旧設定の扱いになっている (`async-setup.sh:404`)。LLM は今、エンドポイント表の行で選ぶ。
- 段 1 の「旧キャッシュは `resolved_at` を見て再解決」: 今の backfill は未解決のもの (`cache_key IS NULL`) しか拾わない。`resolved_at` を読むコードも無い。
- 段 1 の時刻帯: ゾーンの無い EXIF の時刻は、壁時計の値をそのまま UTC とみなして保存している (`common/media_values.rs:4-44`)。
  そこへ Asia/Tokyo の換算を掛けると、時刻が 9 時間ずれる。`OffsetTimeOriginal` はどこでも読んでいない。
- 使う予定のもので、無いもの: geohash の実装 (crate も無い) と `chrono-tz`。

### 8. `agent-tooling-2026-09-17.md`

何も入っていない。

- `CLAUDE.md` (63 行) は docs/AI の節だけ。実行場所の表も、不変条件の表も無い。
- `.claude/` にあるのは `settings.local.json` (Bash の許可 3 件) と `worktrees/` だけ。`settings.json`・hook・skill は無い。
- `docs/problem/` の旧パスへの参照 5 か所は、そのまま残っている (`eslint.config.js` 3・`install_worker_requirements.py` 1・`ci.yml` 1)。
  CI にも、パス付きの参照を落とす検査は無い。
- 空の `.agents/`・`.codex/` は残っている。

plan を書いたときから動いた数字:

- `common/env.rs` 以外での `std::env::var` の直接使用: 56 → 62 か所 (`apps/` の .rs を grep)。
- 個人メモリの索引 `MEMORY.md`: 9,449 B → 14,729 B。

## どの文書にも無い不具合 (照合中に見つけた)

照合の途中で見つけた不具合のうち、PA-19・PA-65・PA-125・PA-256 は監査に既に載っていた。次の 4 件は、どの文書にも載っていない。
どれもコードを読んで確かめただけで、実機では再現していない。

1. **(PA-305) 類似検出を OFF・意味検索を ON にすると、静止画に埋め込みが作られない。しかも起動のたびに、全部の静止画が再索引に回る。**
   - 静止画の clip の子タスクは、`is_image && similarity_enabled` のときだけ作られる (`photo_index_worker.rs:1406`)。
     動画のほうは `similarity || semantic` になっている (`:1370-1371`)。
   - `embedding_is_stale` (`api/photos/assets.rs:569-581`) は、意味検索が ON でベクトルが無ければ true を返す。
     そのため `photo_asset_is_current` (`:550`) が偽になり、起動時の `run_photo_index_scan` (`:355`) が再索引に回す。
   - 再索引してもベクトルは作られないので、次に起動したときも同じことが起きる。
2. **(PA-306) 逆ジオ解決の結果が、写真の字句索引に入らない。**
   - `spawn_place_label_warmup` (`api/photos/places.rs:648-672`) は `upsert_geocode_metadata` を呼ぶだけで、Text ジョブも PhotoEvent も出さない。
   - FTS の材料になる `place_label`・`full_address` (`photo_store/search.rs:169-313`) は、ほかの理由で Text ジョブが走るまで古いままになる。
   - image の plan の 3-C は、ここを Text ジョブを投げる場所に挙げていた。
3. **(PA-307) AI チャットのファイル移動が、移動元の親の書き込み権を見ない** (`ai_chat/operations.rs:350-361`)。上の段 6 の節に書いたもの。
4. **(PA-308) チャットの `photo_search` のツール説明 (`ai_chat/schema.rs:279`) に、撤去したラベルの「ラベルで絞り込みます」が残っている。**
