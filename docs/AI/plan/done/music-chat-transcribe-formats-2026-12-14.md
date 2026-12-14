# チャットの採譜 `transcribe_music` で JSON・MIDI も受け取る (2026-12-14)

利用者の指示: 「MIDI と JSON の採譜も取り込んで」。AI-Router の側は v0.15.0 (向こうの `music-gen-transcribe-formats-2026-12-14.md`・`release-v0-15-0-2026-12-14.md`、sskrc/ai-router#27)。
調査は `chat-transcribe-music-lead-sheet-only-2026-12-14.md` (採譜が旋律 2 本とコード記号だけで、道具の説明がそれを言っていない)。

## 方針

- **AI-Router v0.15.0 を取り込む**: `assets-dist.py pin`、`package.json` の override と `apps/frontend-web/package.json`、`pnpm-lock.yaml`、`apps/backend-rs/Cargo.lock`、CLAUDE.md の版。`MusicCapabilities` に `score_formats` が増えるので、`api.generated.ts` を書き直し、生成の一覧に `ScoreFormat` を足す。
- **`transcribe_music` の `format`**: エンジンが `score_formats` で言った形と `abc` を `enum` にした任意の欄 (省くと `abc`、今までと同じ楽譜)。言わないエンジンには欄を出さない。言っていない形は AI-Router に頼む前にモデルへ直させる。`abc` 以外は `params.score_format` に入れる (`abc` は送らない。今までの道)。
- **説明に限界を書く**: 採譜できるのは歌と主な楽器の旋律 (2 声)・コード記号・調・構成・拍で、ベース・伴奏の和音・ドラムのパートは譜にならない。調査の「モデルがフル採譜と言った」を、説明で止める。結果の文は変えない (説明で足りる)。
- **出力を落とさない**: `OutputFilter::ScoreOnly` (`is_score_output`) が `.abc` だけを残していたのを、`score-{n}.json` (`application/json`)・`score-{n}.mid` (`audio/midi`) も楽譜として残す。`AudioOnly` からは外れる。
- **MIDI は音でない**: `kind_of` は `audio/*` を `Kind::Audio` にするので、MIDI が採譜・カバー・文字起こしの入力に選ばれてしまう。MIDI の型は `Kind::Document` にする。
- 試験用の偽の AI-Router (`services/user_jobs/fake_router.rs`) は、楽譜の形を見る試験が無いので変えない (チャットの道具は `job_filtered` の手前までを単体で試す)。

## 進捗

| # | 内容 | 状態 |
| --- | --- | --- |
| C1 | AI-Router v0.15.0 の取り込み (資産・lock・型の生成) | ✅ |
| C2 | `transcribe_music` の `format`・説明の限界 | ✅ |
| C3 | 出力の楽譜の見分け (`.json`・`.mid`)・MIDI の種類 | ✅ |
| C4 | 試験・`cargo test --workspace`・`cargo clippy` | ✅ |
| C5 | commit・push、dev (`rag-system-dev`) を新しくし、画面の `tsc`・dev の AI-Router が言う `score_formats` を見る | ✅ |
