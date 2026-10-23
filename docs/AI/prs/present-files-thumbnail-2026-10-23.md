# `present_files` のカードが、後から作られたサムネイルを出す (2026-10-23、段 C1)

方針: [chat-features-2026-10-22.md](../plan/open/chat-features-2026-10-22.md) の C。
調査: [present-files-thumbnail-2026-10-23.md](../research/done/present-files-thumbnail-2026-10-23.md)。

## 何を変えたか

チャットが書いた直後のファイルは、サムネイルのワーカーより先にカードになり、404 を受けてアイコンのまま戻らなかった。
エクスプローラと同じ道 (ワーカーの `attributes_changed` → nonce → `<img>` が問い直す) に、チャットのカードも乗せた。
リクエストで派生物を作る形にはしていない。

| 変えたこと | 場所 |
| --- | --- |
| カードの項目に `ino` と `content_version` を足した | `backend-rs/src/ai_chat/fs_helpers.rs` `build_presented_file` |
| yt-dlp の保存の `uploaded` の項目を、同じ `build_presented_file` で作るようにした (同じ形の JSON を 2 か所で組んでいた) | `backend-rs/src/ai_chat/operations.rs` |
| `PresentedFileItem` に `ino`・`content_version`。`presentedFileToInode` が id と版を渡す。`presentedFilesFromUploaded` も読む | `AIChat/chatTypes.ts`・`chatMessages.ts` |
| 会話のカードの inode を見張り、`attributes_changed` で nonce を進めるフック。見張るカードがある間だけ fs のイベントを開く | `AIChat/usePresentedThumbnails.ts` (新規)、`AIChat.tsx` に 1 行 |
| 台本 `presented-thumbnail-arrives`、`openChat` が会話の行を押して開くように (05e41768 から全部の台本が落ちていた) | `e2e/checks/chat.mjs` |

見張らないカード: フォルダ・サーバーがサムネイルを作らない種類 (PDF・Office など)・inode を持たない古い行。

## 試験

- `cargo test -p fs --lib ai_chat`: 251 件が通った (足した `presented_file_names_the_inode_and_its_version` を含む)。
- vitest `usePresentedThumbnails.test.ts` (見張る inode の選び方・イベントの当たり・カードの id と版)・`chatMessages.test.ts`: 26 件が通った。
- tsc・eslint: 0 件。
- e2e `presented-thumbnail-arrives`: 直す前のビルドで落ち (アイコンのまま・購読 0 本)、直した後で通る。`open-in-explorer` も通る。

## 実機で確かめていないこと

- dev のチャットで画像を `write_file`/`run_code` で作らせ、`present_files` のカードに数秒後に出ること (共有の dev に書かないため)。
