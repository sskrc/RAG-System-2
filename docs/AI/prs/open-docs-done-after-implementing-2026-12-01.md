# 実装が入った plan と research を done に移す・以後は実装と同じコミットで移す (2026-12-01)

利用者の指示 (12-01): dds・jxr の件は解決したので done に。`chat-view-file-as-image`・`schedule-edit-model-phone`・
`schedule-unattended-access` も実装した。ほかにも実装されたものは done に。今後、実装した research と plan は done に移すよう
規約に書く。

## 移したもの

| 文書 | 移した先 | 残りの扱い |
| --- | --- | --- |
| `browser-unreadable-images-hdr-2026-12-01.md` (research・plan) | done | H6 (変換と高解像度化の画面での確認) は、利用者が「解決した」と言ったので閉じた |
| `chat-view-file-as-image-2026-12-01.md` (research・plan) | done | DICOM の枚・dev で通す確認・会話のファイルのアーカイブを `chat-view-file-as-image-remaining-2026-12-01.md` (plan/open) に分けた |
| `schedule-edit-model-phone-2026-11-29.md` (plan) | done | iPhone の時刻欄の確認を user-actions の U18 へ |
| `schedule-unattended-access-2026-11-28.md` (plan) | done | 実際の予定を流す確認を U19 へ |
| `chat-input-suggestion-2026-11-28.md` (plan) | done | ログインした dev の画面での確認を U20 へ |
| `chat-large-tool-files-2026-11-25.md` (research・plan) | done | 256 MiB を超える動画の確認を U21 へ |
| `chat-http-image-context-separation-2026-11-30.md` (research・plan) | done | D4 (トークン数の比べ) は dev の DB で測って埋めた。道具を呼ばない「こんにちは」の 1 ターンで、前 10,079 → 後 3,117。ただし前後で行が違う (トークナイザーが違う) ので目安 |

## 残したもの (open のまま)

| 文書 | 理由 |
| --- | --- |
| `browser-unreadable-images-remaining-2026-12-01.md` (research) | 高品質 PNG だけが作れない写真の並べ直し。直していない。直し方 (A・B・行わない) は利用者が決める |
| `chat-reply-cut-at-output-limit-2026-11-25.md` (research) | ハーネスはまだ `finish_reason` を見ていない。直し方は決めていない |
| `chat-thinking-loop-2026-11-30.md` (research)・`chat-thinking-loop-remaining-2026-11-30.md` (plan) | AI-Router の行の `presence_penalty`・考えの上限が未。dev で回る問いが見つかっていない |
| `chat-tool-output-to-folder-2026-11-25.md` (plan) | 案のまま。利用者の判断待ち |
| `demo-parallel-build-oom-2026-11-30.md` (research) | 直していない。直し方は決めていない |
| `lxd-cdi-gpu-start-fails-2026-11-28.md` (research)・`lxd-cdi-gpu-fix-2026-11-30.md` (plan) | LXD を戻す段 (root) が利用者の手。GPU は付け直していない |
| `browser-server-chromium-remaining-2026-11-29.md` (plan) | 残りは全部、実機・2 人目の利用者・arm64・利用者の判断 |
| `user-actions-2026-11-24.md` (plan) | 利用者の操作の集め場所 |

## 規約

`CLAUDE.md` の「どのフォルダに書くか」と「移動のタイミング」に書いた:

- 実装したら、実装と同じコミットで plan と research を `done/` に移す。
- 残りが利用者の操作だけなら、その行を `user-actions-2026-11-24.md` に新しい番号で写して移す (写した行に ✅ は付けない)。
- コードや Claude がする検証が残るなら `-remaining` に分ける。
- 利用者が「解決した」と言ったものは、その言葉と日付を書いて閉じる。

`docs/AI/README.md` の「いま置いてあるもの」も合わせて直した。
