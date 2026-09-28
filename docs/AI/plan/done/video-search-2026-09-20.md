# 動画を「うまいこと」処理する — 方針 (2026-09-20)

調査: 当システムの実測は [video-search-2026-09-20.md](../../research/done/video-search-2026-09-20.md)、
他所の実装と文献は [video-search-prior-art-2026-09-20.md](../../research/done/video-search-prior-art-2026-09-20.md)。
旧システムからの移行は扱わない (稼働系は dev のみで作り直す、2026-09-20 のユーザー指示)。

**段 1〜5 は 2026-09-21 に実施した** (記録は [video-search-2026-09-21.md](../../prs/video-search-2026-09-21.md))。
2026-09-28 に今のコードと照合して、実装済みの項目にチェックを入れ、計画と違う形で入ったところを「→ 実装:」で注記した。
入っていない 2-C・2-D と、段 6 (検証) は [video-search-remaining-2026-09-28.md](../open/video-search-remaining-2026-09-28.md) に移した。

## 一言でいうと

**安い処理 (キーフレーム埋め込み) を主経路にして、高い処理 (VLM キャプション) を減らす。**
今はその逆になっている。31 分の動画で、キーフレーム 390 枚の抽出と埋め込みは合計 10 秒、
VLM キャプション 32 回は分単位。しかも検索に効いているのは前者ではなく後者という配置。

## 方針

1. **フレームごとに点を持つ。プーリングしない。** 平均は上位 1 件が「フレーム最大」と 8 件中 3 件しか一致しない。
   1 本 1 ベクトルの今の方式は、10 クエリ中 5 件で違う (より悪い) 動画を返している。
2. **フレームはキーフレームから取る。** `-skip_frame nokey` は一様サンプリングの 5 倍速く、枚数は 2 倍。
   シーン検出は dev の実ファイルで動かなかったので採らない。
3. **候補の占有と時刻表示は Qdrant の `points/query/groups` で同時に解く。**
   `group_by = ino, group_size = 1` が 1 資産 1 件に畳み、当たったフレームの `frame_ms` を返す。
   Qdrant の multivector (`max_sim`) は**どのフレームが当たったかを返さない**ので使わない
   (公式ドキュメントの明記事項。prior-art §3.4)。1 フレーム 1 点が時刻を出せる唯一の形。
4. **VLM キャプションは減らす。** 内容検索がフレームベクトルに乗れば、60 秒ごとの全編キャプションは要らない。
   フレーム埋め込みから代表シーンを選び、そこだけキャプションする。
5. **配線の穴を塞ぐ。** フレームキャプションを字句索引に入れ、動画ベクトルを顔検出のスイッチから外す。

---

## 段 1. 動画ベクトルをフレーム単位にする

- [x] **1-A 抽出**: `photo_index_worker` の `prepare_clip_inputs` の動画分岐を、
      `ffmpeg -skip_frame nokey -i <f> -fps_mode vfr -vf scale=256:-2 -q:v 4` に替える。
      **`scale` を入れる** — 今は原寸 PNG を送っており、4K 動画なら 4K が 48 MiB のバッチ枠を食う。
      **枚数の上限は置かない** (2026-09-21 ユーザー判断: 1 本に 1〜2 分の埋め込みを使ってよい)。
      キーフレームは全部埋め込み、**保存する点は cosine の重複除去で減らす**
      (直前に残したフレームとの cosine が 0.9 を超えたら捨てる)。
      文献の実測で索引が半分になり R@10 はむしろ上がる (55.1 → 56.2、prior-art §2.5)。
      公式の書き方は `-fps_mode passthrough` (重複フレーム抑止)。
      ただし**符号化由来の病的な密度だけは落とす**。実測で 4.9 分の 1 本に 8,810 枚
      (ほぼ全フレームが I フレーム) があった。0.5 秒以内に並ぶキーフレームは中身がほぼ同じで、
      どうせ重複除去で消える。`PHOTO_VIDEO_KEYFRAME_MAX_FPS` (既定 2.0、0 で無効) で
      「動画 1 秒あたり何枚まで」だけを制限する。**尺に対する上限ではない**ので、
      長い動画はその分だけ点を持つ。
      media_jobs の許可を取る (今は取っていない。RAG 側の双子は取る)。
- [x] **1-B 運搬**: `PhotoIndexResult` に `frame_embeddings: Vec<(i64 frame_ms, Vec<f32>)>` を足す。
      既存の `image_embedding` は**動画では先頭キーフレーム**にする (類似重複判定と pHash の相手が要るため)。
      ai-worker 側は既存の複数画像バッチをそのまま使う (`PHOTO_ANALYZE_BATCH_SIZE = 12` 枚 / 48 MiB)。
- [x] **1-C 保存** [→ 実装: フレームのベクトルは `photo_asset_frames` として SQLite にも持つ。コレクションを作り直しても、GPU を再実行せずに再公開できるため。]: フレームのベクトルは SQLite に持たない (1 本 240 × 768 × 4 = 737 KB になる)。
      `photo_search_index_worker` が受け取って Qdrant にだけ書き、`photo_assets.clip_published_model` で公開済みを記録する。
      → `index-result` から worker へ渡す経路が要る。`PhotoIndexApplySummary` に載せるか、
      worker 側で再抽出するかは実装時に決める (**再抽出は GPU をもう一度使うので載せる方が良い**)。
- [x] **1-D 点の形**: id は `uuid5("photo-clip:{file_uuid}:{frame_ms}")`、payload に `ino / uuid / owner_uid /
      acl_principals / image_embedding_model / media_type / captured_at / frame_ms`。静止画は `frame_ms` を持たない。
      削除は今の `uuid` フィルタがそのまま効く (1 本のフレームが全部消える)。
- [x] **1-E ゲート**: `photo_index_worker.rs:1131,1166` の `video_face_enabled` 依存を切り、
      動画の CLIP は `similarity_enabled || semantic_search_enabled` だけで決める。顔検出とは無関係。

## 段 2. 検索をグループ化する

- [x] **2-A** `clip_candidates` (`api/photos/search_unified.rs:431`) を `points/query` から
      `points/query/groups` (`group_by = "ino"`, `group_size = 1`) に替える。返り値に `frame_ms` を持ち上げる。
      静止画も同じ経路でよい (1 資産 1 点なのでグループ化は無害)。
      これは事実上「フレーム最大」のスコアになる。文献でも max 系は平均より +0.8〜1.7 R@1 で、
      softmax 重み付き平均 (CLIP-Hitchhiker) がさらに +1〜3 だが、グループ検索で無料で手に入るのは max なので
      まず max で出す。重み付けは必要なら後段で候補を取り直して計算する。
- [x] **2-B** [→ 実装: 所有者の検索だけ。公開共有の検索の応答には `match_frame_ms` も `search_meta` も無い (監査の PA-256)。] `SearchPage` の資産に `match_frame_ms: Option<i64>` を足し、API 応答に出す。
      字句・テキスト retriever が当てた場合は `None` のまま (時刻はベクトル経路からしか出ない)。
- **2-C** 文字起こしからの時刻 — 入っていない。[video-search-remaining-2026-09-28.md](../open/video-search-remaining-2026-09-28.md) に移した。
- **2-D** `media_type` での絞り込み — 入っていない。[video-search-remaining-2026-09-28.md](../open/video-search-remaining-2026-09-28.md) に移した。

## 段 3. VLM キャプションを減らす

- [x] **3-A** [→ 実装: 切れ目の閾値は 0.75。長く続くシーンを優先して選ぶ。] フレーム埋め込みから**代表シーンを選ぶ**。隣接フレームの cosine が閾値 (例 0.9) を下回った所を切れ目とし、
      各シーンの中央フレームだけをキャプションする。31 分の動画なら 32 回 → 数回。
      切れ目の計算は Rust 側の純関数 (テスト可能)。
- [x] **3-B** `AI_INDEX_VIDEO_FRAME_INTERVAL_SECONDS` の無制限 (`video.rs:48-51`) に上限を入れる
      (`AI_INDEX_VIDEO_MAX_CAPTION_FRAMES`、既定 12)。長い動画のコストが尺に比例して伸び続けるのを止める。
- [x] **3-C** キャプションの位置づけを変える。内容検索の主経路はフレームベクトルなので、
      キャプションは「説明を読む」「VLM しか拾えない文字を拾う」ためのものに降りる。
      `docs/ai-features.md` の記述も直す。

## 段 4. 字句索引と時刻の穴を塞ぐ

- [x] **4-A** `search_text_for_asset` (`stores/photo_store/search.rs:269`) に `media_frame_captions` を足す。
      `units_json` から各 unit の `caption_text` を連結し、`SEARCH_TEXT_LIMIT` で切る。
- [x] **4-B** `post_frame_captions` (`api/media_meta.rs:319`) で `Text` ジョブを投げる
      (`post_transcription` / `post_image_caption` と同じ 3 行)。今は投げていないので反映されない。
- [x] **4-C** [→ 実装: 別々には読まず、1 本のクエリのまま変数名を `read_text` に直した。] 文字起こしを読むクエリの変数名 `ocr` を直し、静止画の OCR と動画の文字起こしを
      別々に読むようにする (今は同じ表を無差別に読んで「たまたま」動いている)。
- [x] **4-D** [→ 実装: 字幕は `media_metadata` ではなく、文字起こしとして扱う (`common/subtitles.rs`)。] ffprobe の**字幕ストリーム**を拾う。既に字幕が入っている動画では、VLM も whisper も要らずに
      内容テキストが手に入る (`ffprobe -select_streams s -show_entries stream=index,codec_name:stream_tags=language,title`、
      `ffmpeg -map 0:s:0 -f webvtt`)。`media_metadata` に載せて字句索引とテキスト索引へ。
      OSS の写真管理 5 つはどれも字幕を読んでいない (prior-art §1) ので、ここは素直な取りこぼし。
- [x] **4-E** **チャプター**も拾う (`ffprobe -show_chapters`)。人が付けた題と時間範囲がただで手に入る。
- [x] **4-F** 重複ヒットは**対処不要と判断**した。融合は資産単位 (`ino`) で畳むので、同じ動画の
      複数チャンクが上位を占めることはそもそも起きない。時刻付きのスニペットを複数出す UI を作るなら再考する。

## 段 5. UI

- [x] 検索結果の動画に**当たった時刻**を出す (サムネの隅に `04:21`)。 [→ 実装: `#t=` ではなく `currentTime` (seekRequest) でシークする。`#t=` は URL を変えるので `<video src>` の要素が作り直されるため。]クリックでその位置から再生。
      プレビューは素のファイル URL + Range 対応済み (`serve_preview_file`) なので
      W3C Media Fragments の `#t=秒` がそのまま効く (MSE/HLS ではないので制約に当たらない)。
      プレイヤー側で `currentTime` を入れるのでも同じ。
- (撤去) 「似た写真」とラベルを動画にも効かせる — どちらも 2026-09-21 に機能ごと撤去した。

## 段 6. 検証

[video-search-remaining-2026-09-28.md](../open/video-search-remaining-2026-09-28.md) に移した。シーンの切り出しと `frame_ms` の伝播の単体テストは入っている。

## 入れないもの

| 案 | 理由 |
| --- | --- |
| 動画専用の埋め込みモデル (VideoCLIP 系) | フレームごとの SigLIP 2 で十分に動いており、RTX 2060 で 251 枚/秒。文献でも動画ネイティブの上乗せは zero-shot MSR-VTT R@1 で約 0.7 ポイント (PE-Core-G 51.2 対 InternVideo2-1B 51.9) しかなく、ライセンスと配布 (gated / 非商用 / JAX のみ) で半分が脱落する (prior-art §4) |
| Qdrant の multivector (`max_sim`) | スコアは返るが**どのサブベクトルが当たったかを返さない**。時刻が出せないので目的を満たさない |
| シーン単位で 1 ベクトル (immich-moments 方式) | 発想は近いが、シーン検出が当システムの実ファイルで動かない (調査 2-6)。シーンの切れ目は埋め込みの cosine から作る方が確実で安い |
| 平均プーリングで 1 本 1 ベクトル | 上位 1 件が「フレーム最大」と 8 件中 3 件しか一致しない。場面が変わる動画で平均はどの場面でもない |
| シーン検出 (`select='gt(scene,N)'`) でのフレーム抽出 | dev の実ファイルで 0 枚 (mjpeg が `Invalid argument`)。キーフレームは初回で通り 5 倍速い。シーン切りは埋め込みの cosine で後段から作る (段 3-A) |
| 全フレーム (`fps=1`) の埋め込み | 抽出が 5 倍遅く、キーフレームに対して得る情報が薄い。点数も跳ね上がる |
| 動画フレームの OCR | 画面の文字は VLM キャプションがある程度拾う。専用に足すなら字幕ストリーム (4-D) の方が安くて正確 |
| 静止画とは別のコレクション | 同じ空間の同じ次元。`media_type` payload で分けられる |

## 負荷 (実測、調査 §4 に詳細)

1 分の動画あたり **+0.40〜+1.0 秒** (ffmpeg +0.23 / GPU +0.17〜0.78)。
上限を置かない判断 (2026-09-21) なので、GPU 側は密度の高い符号化ほど伸びる。
それでも現行の総コストは 1 分あたり約 9.6 秒で、その 98% は VLM キャプションなので **全体では +4〜10%**。
AI ワーカーへ送るバイト数はむしろ減る (原寸 PNG 4 枚 4.7 MB → 256px JPEG 390 枚 3.1 MB)。
保存は重複除去後で 1 分あたり約 9 点、限界コスト約 1.5 KB/点 (1,000 時間で約 800 MB)。
段 3 でキャプションを減らせば総コストは今より下がる。

## 後で考えること (今回は変えない)

- **埋め込みモデルの見直し。** 文献の同条件 zero-shot (英語 MSR-VTT, 8 フレーム平均) では
  Meta の PE-Core B16 (0.09B, Apache-2.0) が 47.6 で、SigLIP 2 L/16 の 41.5 を上回る (prior-art §4.2)。
  ただし**これは英語の数字**で、当システムが SigLIP 2 を選んだ根拠は日本語クエリの実測
  (`image-search-unified-2026-09-20.md` 段 0)。PE-Core の日本語能力は未確認で、
  替えるなら写真も含めた全件再埋め込みになる。日本語で測ってからの判断。
- **ストーリーボード (スプライト + WebVTT)**。go-vod が 1 パスで作っている
  (`-skip_frame nokey` + `tile=10x10` + Media Fragments の `#xywh=`)。シーク時のプレビューに効くが検索とは別件。

## 進捗

| 段 | 内容 | 状態 |
| --- | --- | --- |
| 1 | 動画ベクトルをフレーム単位に (抽出 / 運搬 / 保存 / 点の形 / ゲート) | ✅ 93fda35 |
| 2 | 検索のグループ化と時刻の持ち上げ | ✅ 93fda35 (入っていない 2-C・2-D は remaining へ) |
| 3 | VLM キャプションの削減 (代表シーン / 上限 / 位置づけ) | ✅ 0f62223 |
| 4 | 字句索引と時刻の穴 (フレームキャプション / Text ジョブ / 字幕 / チャプター) | ✅ a07c5b9。重複畳みは融合が資産単位なので不要と判断 |
| 5 | UI (時刻表示とシーク) | ✅ lint 0 エラー / vitest 524 件 / tsc クリーン。ブラウザでの目視は remaining の段 6 |
| 6 | 検証 | → remaining の文書へ移した |
