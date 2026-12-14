# チャットの曲の道具を AI-Router v0.14.0 に合わせる (2026-12-14)

利用者の指示 (12-14): 「RAG-System の AIChat のツールもそれらには対応したかたちにして dev コンテナを新しくして」。
「それら」は sskrc/ai-router#27 で AI-Router の側に入れたもの (AI-Router の `music-gen-yue2-recommendations-2026-12-14.md` (調査・方針)・`music-gen-quality-2026-12-14.md`・`release-v0-14-0-2026-12-14.md`)。

## 事実 (AI-Router の調査から)

- AI-Router v0.14.0 で、曲・カバーの `params.quality` (`draft`・`standard`・`high`) が増えた。エンジンが `GET /api/ai/music` の `qualities` で言った段だけを受け、`/v1/engines` の `capabilities.qualities` に出る。言わない段は `400 quality_not_supported`。
- YuE2-V100 は、参照音声付きで `plan` を省いたときの既定を `full` から `melody` にした。チャットの `transcribe_music` は `plan` を省いて頼んでいたので、そのままでは採譜の楽譜からコード記号が消える。
- 楽譜は ABC だけ (MIDI・JSON は渡せない)。チャットの道具は ABC しか扱わないので、変えるところは無い。

## 方針

- `quality` は、エンジンが言った段だけを `enum` にして出す。言わないエンジン (今の YuE2-V100・YuE2-Turbo) の道具には出さない (出せば必ず断られる)。必須にはしない。
  - `generate_music` (`music-gen`)・`generate_music_ace_step` (`ace-step`): その種類のエンジンの段。
  - `cover_music`: カバーが行く先 (YuE2-Turbo の行があればそれ、無ければ `music-gen`) のエンジンの段。
  - `generate_music_turbo`・`transcribe_music`: 出さない (Turbo は段を持たない。採譜は拡散を回さない)。
  - 言っていない段を渡されたら、AI-Router に頼む前にモデルへ直させる (`duration` と同じ)。
- `transcribe_music` は、`plan` を省いたら、エンジンが `full` を受けるとき `full` を送る (前と同じ「旋律とコード記号」)。説明にも「省くと full」と書く。

## 進捗

| # | 内容 | 状態 |
| --- | --- | --- |
| C1 | AI-Router v0.14.0 を取り込む (manifest・`package.json`・`pnpm-lock.yaml`・`Cargo.lock`・CLAUDE.md・`api.generated.ts`) | ✅ |
| C2 | `quality` を曲・カバーの道具に (`music_qualities`・`quality_property`・`check_quality`・`cover_engine`) | ✅ |
| C3 | `transcribe_music` の既定の `plan` を `full` に | ✅ |
| C4 | 試験 (`a_song_tool_offers_the_qualities_its_engine_says`・採譜の既定) と `cargo test --workspace` | ✅ |
| C5 | commit・push、dev (`rag-system-dev`) を新しくする | ✅ |
