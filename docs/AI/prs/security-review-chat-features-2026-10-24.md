# 機能追加の新しい面のセキュリティの見直し (2026-10-24、段 Z)

方針: [chat-features-2026-10-22.md](../plan/done/chat-features-2026-10-22.md) の「全体で決めたこと」12 と段 Z。
書いた人とは別の目で、main に入っている新しい面を 1 回読んだ。攻撃の手順でなく、欠陥と根拠を書く。
対象外 (作成中): `http_request` (O1)、読み上げ・音源の分離のサービス (F・U)。

## 読んだもの

重い AI サービスの client (`ai_service_client/heavy.rs`)・利用者のジョブ (`user_jobs/remote_ai.rs`・`generation.rs`・`output_check.rs`)・`.ani` のパーサ 2 つ (`ani_cursor.rs`・`aniFormat.ts`)・変換の詳細モード (`ffmpeg_containers.rs`・`conversion_advanced.rs`)・音声入力 (`chat/transcribe`)・字幕の翻訳 API・利用者ごとの指示 (`ai_chat_preferences`)・`/api/fs/config/ai-backends`・ストーリーボードの派生物。

## 直したもの

| 欠陥 | 根拠 | 直し方 |
| --- | --- | --- |
| **エンジンが `running` のまま返し続けると、ジョブは終わらない。** GPU のグループの排他と、その利用者の同時 2 件の枠の 1 つを、エンジンが答える限り持ち続ける (`await_job` に時間の上限が無かった) | `heavy.rs` の `await_job` は `done`・`failed`・`cancelled` か、5 回続けて答えが取れないときだけ抜ける。別の機械のエンジンは、落ちる・固まるだけでなく、乗っ取られることもある | `JOB_MAX_WAIT` (3 時間) を超えたら、エンジンのジョブを消して失敗にする。引数にして試験は 2 秒で確かめる (`a_job_that_never_finishes_is_given_up_on`) |
| **生成の出力が、ディスクの空きの確認 (`admit_server_write`) が見積もった量より大きくなれる。** 画像は幅 × 高さ × 3 × 枚数、曲は 44.1 kHz の WAV 分の見積もりで、書ける上限は 1 枚 64 MiB・1 曲 512 MiB | `RemoteAiWork::expected_bytes`。取り込みの前に書かれる分は、ジョブの作業ディレクトリ (データのディスク) への書き込み | 見積もりを、出力ごとの上限の合計にした。上限は頼んだ内容から決める (`picture_bytes_limit`: 画像は 16 ビット 4 チャンネルの画素数 + 1 MiB、`music_bytes_limit`: 192 kHz・ステレオ・32 ビット × 秒 + 1 MiB。どちらも約束の上限を超えない)。エンジンが書ける量と、空きの確認が見る量が同じになる |
| **`.ani` の中の画像が、自分の幅と高さを 256 より大きく言うと、デコーダがそれだけ確保しようとする。** ICO の一覧の 1 バイトは 256 までだが、中の PNG の IHDR や BMP のヘッダは別に数を持つ。デコーダはそちらを信じる | `ani_cursor.rs`・`aniFormat.ts` は、デコードのあとで 256 を調べていた (`image` クレートの既定の制限は 512 MiB の確保) | `frame_as_ico` で、各画像のヘッダ (PNG の IHDR、ビットマップの幅と高さ (高さはマスクの分 2 倍)) を、デコーダに渡す前に読み、256 を超えるものを断る。両方のパーサ。試験を足し、見本のヘッダを本物にした |
| **音声入力の録音が、`/tmp` に誰でも読める権限で置かれる。** 利用者の声の生データが、マシンの他のアカウントに読める間がある | `voice.rs` は `tokio::fs::write` (umask 次第、通常 0644) | `create_new` + `0600` で書く。すでにあるファイルやリンクの上には書かない |
| **利用者の指示の囲みのタグを、1 回の置換で取り除いていた。** `</user_in</user_instructions>structions>` は、真ん中を取ると閉じタグに戻る | `prompt.rs` の `user_instructions_section`。この指示は利用者自身のものなので他人には及ばないが、「囲みの外に出られない」という約束が破れる | 何も残らなくなるまで繰り返す。試験を足した |
| **変換の詳細モードの「組み合わせの確認」が、メディアの順番待ちの外で ffmpeg を起こす。** 答えは組み合わせごとに覚えるが、ビットレートなどの数を変えれば毎回新しい組み合わせになり、要求の数だけ ffmpeg が同時に走る | `conversion_advanced.rs` の `ask_ffmpeg` は `command.run` | `run_media` (`ConvertMedia`) にして、他の変換と同じ順番待ちに入れる |
| **`.ani` のプレビューが、長さの無い応答を最後まで読む。** 長さの見出しが無い、または偽りの応答は、上限を超えても全部をメモリに読む | `AniPreview.tsx` は `arrayBuffer()` | 読みながら上限を数え、超えたら読みを止める (`readCapped`) |

## 確かめて、問題が無かったもの

- **リモートの応答の上限と形** (`heavy.rs`): JSON は 1 MiB、読み上げ・画像・曲・stem は種類ごとの上限で読み、`Content-Length`・ジョブの申告・実際の長さが合わなければ捨てる。出力は先頭のバイト列と `Content-Type` が合うものだけを書き、失敗したらファイルを消す。ジョブの id・出力の名前・進み具合・文は、約束の形に切る。リダイレクトはたどらない。
- **画像と音の検査** (`output_check.rs`): 画像は、デコーダに渡す前に寸法を読み、行の長辺を超えるものを断る。そのあとデコードできること。音は、ffprobe と ffmpeg が最後まで読めて、行の上限 + 2 秒以内で、絵が無いこと。ffmpeg は変換用のユーザーが、入力は fd で、デマルチプレクサの許可の一覧の内側で読む。
- **変換の詳細モードの引数の組み立て**: コンテナとエンコーダは、この ffmpeg が持つものの表を完全一致で引く (空白や大小文字を許さない)。数は範囲を調べ、`number()` が書く。自由なフィルタの文字列は無い。複数のファイルを書く muxer は表に無く、出力は開いた 1 つの fd だけ。
- **`chat/transcribe`**: 本体は 5 MiB + 64 KiB で切り、録音は 5 MiB まで読み、ffmpeg が 62 秒で切る。ブラウザの入れ物を読むのは ffmpeg だけ。利用者ごとに 1 件、グループの待ちは 20 秒。生データは保存せず、スコープの終わりで消える。
- **字幕の翻訳 API**: `FileAccess` で読む権限を確かめ、共有の訪問者は断り、利用者ごとに 1 件、1 回 100 cue まで。cue はサーバーが保存した文字起こしから読み、利用者の本文は信じない。写しの鍵は行・言語・原文の 16 バイトの hash で、他の利用者の本文は入らない (原文が同じ人にだけ、その訳が返る)。ただし下の判断 1。
- **利用者ごとの指示**: 行の読み書きは `AuthUid` の uid だけ。上限と、管理者の切り替えの確認がある。サブエージェントには渡さない。
- **`/api/fs/config/ai-backends`**: 管理者だけ (`require_admin`)。返すのは行の状態・割り当て・環境が固定している設定の名前で、鍵は返さない。
- **ストーリーボードの置き場**: 派生物の置き場 (`PoolArea::Storyboard`) に uuid の名前で置く。配信は `FileAccess` (所有者と共有の訪問者で同じ権限)、記録の内容の版が今と合わなければ配信しない。作るのは FsEvent のワーカーだけで、要求では作らない。ffmpeg の引数は定数と数だけ。

## 判断が要るもの

[security-review-chat-features-remaining-2026-10-24.md](../research/done/security-review-chat-features-remaining-2026-10-24.md) に書いた。

## 検証

- `cargo test --workspace --lib` の関係する分 (`ani_cursor`・`ai_service_client`・`remote_ai`・`generation`・`output_check`・`conversion_advanced`・`prompt`・`voice`・`user_jobs`) が通った。追加した試験: エンジンが終わらないジョブ、`.ani` の中の画像の大きさの偽り、入れ子のタグ。
- `cargo clippy --workspace --all-targets -- -D warnings` は警告 0 件。`tsc`・ESLint (新しい警告 0 件)・`Image` の vitest が通った。
