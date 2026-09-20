# 動画を「うまいこと」処理する — 方針 (2026-09-20)

調査: 当システムの実測は [research/open/video-search-2026-09-20.md](../../research/open/video-search-2026-09-20.md)、
他所の実装と文献は [research/open/video-search-prior-art-2026-09-20.md](../../research/open/video-search-prior-art-2026-09-20.md)。
**未着手。方針の提案段階。** 旧システムからの移行は扱わない (稼働系は dev のみで作り直す、2026-09-20 のユーザー指示)。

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

- [ ] **1-A 抽出**: `photo_index_worker` の `prepare_clip_inputs` の動画分岐を、
      `ffmpeg -skip_frame nokey -i <f> -fps_mode vfr -vf scale=256:-2 -q:v 4` に替える。
      **`scale` を入れる** — 今は原寸 PNG を送っており、4K 動画なら 4K が 48 MiB のバッチ枠を食う。
      **枚数は cosine の重複除去で減らす** (直前に残したフレームとの cosine が 0.9 を超えたら捨てる)。
      文献の実測で索引が半分になり R@10 はむしろ上がる (55.1 → 56.2、prior-art §2.5)。
      それでも多い場合の保険として `PHOTO_VIDEO_MAX_INDEX_FRAMES` (既定 240) を置き、超過分は等間隔で間引く。
      公式の書き方は `-fps_mode passthrough` (重複フレーム抑止)。
      media_jobs の許可を取る (今は取っていない。RAG 側の双子は取る)。
- [ ] **1-B 運搬**: `PhotoIndexResult` に `frame_embeddings: Vec<(i64 frame_ms, Vec<f32>)>` を足す。
      既存の `image_embedding` は**動画では先頭キーフレーム**にする (類似重複判定と pHash の相手が要るため)。
      ai-worker 側は既存の複数画像バッチをそのまま使う (`PHOTO_ANALYZE_BATCH_SIZE = 12` 枚 / 48 MiB)。
- [ ] **1-C 保存**: フレームのベクトルは SQLite に持たない (1 本 240 × 768 × 4 = 737 KB になる)。
      `photo_search_index_worker` が受け取って Qdrant にだけ書き、`photo_assets.clip_published_model` で公開済みを記録する。
      → `index-result` から worker へ渡す経路が要る。`PhotoIndexApplySummary` に載せるか、
      worker 側で再抽出するかは実装時に決める (**再抽出は GPU をもう一度使うので載せる方が良い**)。
- [ ] **1-D 点の形**: id は `uuid5("photo-clip:{file_uuid}:{frame_ms}")`、payload に `ino / uuid / owner_uid /
      acl_principals / image_embedding_model / media_type / captured_at / frame_ms`。静止画は `frame_ms` を持たない。
      削除は今の `uuid` フィルタがそのまま効く (1 本のフレームが全部消える)。
- [ ] **1-E ゲート**: `photo_index_worker.rs:1131,1166` の `video_face_enabled` 依存を切り、
      動画の CLIP は `similarity_enabled || semantic_search_enabled` だけで決める。顔検出とは無関係。

## 段 2. 検索をグループ化する

- [ ] **2-A** `clip_candidates` (`api/photos/search_unified.rs:431`) を `points/query` から
      `points/query/groups` (`group_by = "ino"`, `group_size = 1`) に替える。返り値に `frame_ms` を持ち上げる。
      静止画も同じ経路でよい (1 資産 1 点なのでグループ化は無害)。
      これは事実上「フレーム最大」のスコアになる。文献でも max 系は平均より +0.8〜1.7 R@1 で、
      softmax 重み付き平均 (CLIP-Hitchhiker) がさらに +1〜3 だが、グループ検索で無料で手に入るのは max なので
      まず max で出す。重み付けは必要なら後段で候補を取り直して計算する。
- [ ] **2-B** `SearchPage` の資産に `match_frame_ms: Option<i64>` を足し、API 応答に出す。
      字句・テキスト retriever が当てた場合は `None` のまま (時刻はベクトル経路からしか出ない)。
- [ ] **2-C** 文字起こしからの時刻も出す。`media_transcriptions.chunks[]` の `start` を、
      クエリと最も一致するチャンクから取る。これは字句/テキスト経路でも時刻が出せる唯一の材料。
      実装は後段でよい (段 4)。
- [ ] **2-D** `media_type` payload 索引を使って「画像だけ / 動画だけ」の絞り込みを通す (今は索引だけあって誰も使っていない)。

## 段 3. VLM キャプションを減らす

- [ ] **3-A** フレーム埋め込みから**代表シーンを選ぶ**。隣接フレームの cosine が閾値 (例 0.9) を下回った所を切れ目とし、
      各シーンの中央フレームだけをキャプションする。31 分の動画なら 32 回 → 数回。
      切れ目の計算は Rust 側の純関数 (テスト可能)。
- [ ] **3-B** `AI_INDEX_VIDEO_FRAME_INTERVAL_SECONDS` の無制限 (`video.rs:48-51`) に上限を入れる
      (`AI_INDEX_VIDEO_MAX_CAPTION_FRAMES`、既定 12)。長い動画のコストが尺に比例して伸び続けるのを止める。
- [ ] **3-C** キャプションの位置づけを変える。内容検索の主経路はフレームベクトルなので、
      キャプションは「説明を読む」「VLM しか拾えない文字を拾う」ためのものに降りる。
      `docs/ai-features.md` の記述も直す。

## 段 4. 字句索引と時刻の穴を塞ぐ

- [ ] **4-A** `search_text_for_asset` (`stores/photo_store/search.rs:269`) に `media_frame_captions` を足す。
      `units_json` から各 unit の `caption_text` を連結し、`SEARCH_TEXT_LIMIT` で切る。
- [ ] **4-B** `post_frame_captions` (`api/media_meta.rs:319`) で `Text` ジョブを投げる
      (`post_transcription` / `post_image_caption` と同じ 3 行)。今は投げていないので反映されない。
- [ ] **4-C** 文字起こしを読むクエリの変数名 `ocr` を直し、静止画の OCR と動画の文字起こしを
      別々に読むようにする (今は同じ表を無差別に読んで「たまたま」動いている)。
- [ ] **4-D** ffprobe の**字幕ストリーム**を拾う。既に字幕が入っている動画では、VLM も whisper も要らずに
      内容テキストが手に入る (`ffprobe -select_streams s -show_entries stream=index,codec_name:stream_tags=language,title`、
      `ffmpeg -map 0:s:0 -f webvtt`)。`media_metadata` に載せて字句索引とテキスト索引へ。
      OSS の写真管理 5 つはどれも字幕を読んでいない (prior-art §1) ので、ここは素直な取りこぼし。
- [ ] **4-E** **チャプター**も拾う (`ffprobe -show_chapters`)。人が付けた題と時間範囲がただで手に入る。
- [ ] **4-F** 重複ヒットに注意。文字起こしチャンクを重ねて作ると同じ 10 秒が上位を占める。
      `(file_uuid, 時間範囲の重なり)` で畳む (prior-art §5)。

## 段 5. UI

- [ ] 検索結果の動画に**当たった時刻**を出す (サムネの隅に `04:21`)。クリックでその位置から再生。
      プレビューは素のファイル URL + Range 対応済み (`serve_preview_file`) なので
      W3C Media Fragments の `#t=秒` がそのまま効く (MSE/HLS ではないので制約に当たらない)。
      プレイヤー側で `currentTime` を入れるのでも同じ。
- [ ] 「似た写真」は動画にも効く (フレーム点があるので)。ラベルも動画に付く。

## 段 6. 検証

- [ ] 合成データで単体 (シーン切り出し、グループ検索の畳み込み、frame_ms の伝播)。
- [ ] 作り直した dev で 17 本を再索引し、(a) 索引時間、(b) 日本語クエリ 10 本の上位 1 件が
      「全キーフレーム」の答えと一致するか、(c) 時刻が妥当か を確認する。
      比較対象の数字は調査文書にある (今の方式は 10 件中 5 件で違う動画を返す)。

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
| 1 | 動画ベクトルをフレーム単位に (抽出 / 運搬 / 保存 / 点の形 / ゲート) | ⬜ |
| 2 | 検索のグループ化と時刻の持ち上げ | ⬜ |
| 3 | VLM キャプションの削減 (代表シーン / 上限 / 位置づけ) | ⬜ |
| 4 | 字句索引と時刻の穴 (フレームキャプション / Text ジョブ / 字幕 / チャプター / 重複畳み) | ⬜ |
| 5 | UI (時刻表示とシーク) | ⬜ |
| 6 | 検証 | ⬜ |
