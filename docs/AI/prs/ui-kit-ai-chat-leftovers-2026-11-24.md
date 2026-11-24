# 廃止した ui-kit・ai-chat の残りの整理 (Issue #1、2026-11-24)

Issue #1「廃止予定の ui-kit / ai-chat の残り（vendor・apps/ui-kit）と古い記述の整理」への対応。

## 変えたこと

- **古い記述**: Issue の 5 か所 (`deploy/content-security-policies.env`・`index.css` の 2 つ・`global.css`・
  `imagePolicy.test.tsx`・`check-code-doc-refs.py`) と、ほかに見つけた 2 か所 (`chatHost.ts` のシミュレーションの頁・
  `styles/chatTheme.css`) を、今の置き場 (`apps/frontend-web/src/chat/`) に直した。
- **ai-chat の文書を名指すコード**: Rust の 4 か所が ai-chat の `chat-protocol.md` (このリポジトリに無い) を指していたので、
  ワイヤの型そのもの (`ai_host_contract::turn_api`・`turns/wire.rs`) を指すようにした。`turn_api.rs` の説明にあった
  `ai-chat-client`・`apps/chat-types` も今の形 (エンジンと `ai_chat::chat_turn`、画面の `src/chat/types`) に直した。
- **`check-code-doc-refs.py` のもとからの 134 件**: 11-20 にチャットを戻したとき、コードと一緒に ai-chat と AI-Router の
  文書の名前が来ていた (23 種類)。コードが名指すので、元のリポジトリを廃止しても読めるよう `docs/AI/imported/<repo>/` に
  写した (先頭に出どころと版、相対リンクは外して行き先を文字に)。3 つのリポジトリはどれも非公開で、写しに鍵らしい文字列は
  無いことを確かめた。`chat-ui-theming.md` (11-20 に写さないと決めた) と AI-Router の `docs/ai-router.md` を指していた
  5 か所は、今の正 (`chatColors.ts` の一覧・その試験) と、AI-Router のリポジトリを指すように直した。
  `chatColors.ts` のコメントが指していた、もう無い試験 (`chatThemeContract.test.ts`) も今の 2 つの試験に直した。
- `docs/AI/README.md`: `imported/` の行を足し、「いま置いてあるもの」を 11-24 の片付けのあとの形にした。

## 残り (利用者の操作)

使われていないディレクトリ (git の管理外・どこからも参照されない) の削除は、自動モードの判定で止められたので
`user-actions-2026-11-24.md` の U14 に残した: `vendor/ui-kit`・`vendor/ai-chat-packages`・`vendor/ai-chat-crates`・
`vendor/ai-chat-crates.stale-root-2026-11-15`・`vendor/ai-router-crates.stale-root-2026-11-21` (Issue に無いが同じ種類の
退避の残り)・`apps/ui-kit`。dev はホストの作業ツリーを bind mount しているのでこの 1 か所で足り、demo には無かった。
誰にも配布していないので、`assets-dist.py` やセットアップに掃除の処理は足さない。

## 確かめたこと

- `scripts/check-code-doc-refs.py`: OK (前は 134 件)。`scripts/check-doc-links.py`: 823 ファイル・0 件。
- vitest: `src/chat`・`chatTheme.test.ts`・`src/__tests__/style`・`src/components/Markdown` の 1,069 件。
  `cargo check -p ai-harness -p ai-host-contract`。

## 削除 (同じ日の後)

利用者が `rm -rf` を流し、持ち主がホストの root とコンテナの画面の利用者 (`rag-frontend-dev`) のため消せなかった
`vendor/ai-chat-crates.stale-root-2026-11-15`・`vendor/ai-router-crates.stale-root-2026-11-21`・`apps/ui-kit` は、dev コンテナの root から
同じ作業ツリー (bind mount) に対して消した。`vendor/` に残るのは `ai-router-crates`・`ai-router-packages` (`ai-router-assets.manifest.json`) だけ。
Issue #1 を閉じた。
