# 掃除・確認・dev への反映の残り (2026-11-15)

> **2026-11-24 に done へ** (`open-docs-cleanup-2026-11-24.md`、利用者の指示「今の状態が正しい・必要なものだけ・利用者の操作が要るものだけ残す」): D1〜D3 は 11-24 に dev へ入れた HEAD に含まれる。D4 は 11-24 に依存を変えて `rag-frontend-dev` を再起動し、画面が配られることで確かめた。C2・C3 は今の形のまま。`vendor/ai-chat-packages` は ai-chat の廃止で不要、`docs/native-stack-distribution.md` は消えてリンク切れも無い。C1 の人の目の比べと `UI_KIT_ASSETS_TOKEN` は `user-actions-2026-11-24.md` の U7・U12 へ。


ui-kit の解体 (U4)・ai-chat と AI-Router の取り込み (v0.3.0 / v0.5.0)・死んだコードの削除のあとに、**このチャットで終わらなかったこと**。記録: [ui-kit-return-real-screen-2026-11-15.md](../../prs/ui-kit-return-real-screen-2026-11-15.md)・[ui-kit-return-u4e-2026-11-15.md](../../prs/ui-kit-return-u4e-2026-11-15.md)・[dead-code-after-ui-kit-2026-11-15.md](../../prs/dead-code-after-ui-kit-2026-11-15.md)・[index-waits-for-the-window-2026-11-15.md](../../prs/index-waits-for-the-window-2026-11-15.md)・[ai-chat-v0-3-0-adoption-2026-11-15.md](../../prs/ai-chat-v0-3-0-adoption-2026-11-15.md)・前回の dev への反映 [dev-redeploy-2026-11-15.md](../../prs/dev-redeploy-2026-11-15.md)。
✅ は、検証が通ってから付ける (先書き禁止)。番号の常設表は置かない。

## 画面の確認の残り

| 番号 | 内容 | 依存 | 状態 |
| --- | --- | --- | --- |
| C1 | **実画面で見られなかったもの**: `ConfirmDialog` の幅 (インラインの `width` をやめて `ConfirmDialog.module.css` の `.card` に移した見た目。400px のまま)・`ErrorBoundary` の表示 (`compact` の分岐を消したあとの見た目)・解体前との画素の比較 (チャットの面板は明・暗とも描けて `var()` が解けることまでは確かめた)。使い捨ての模擬の台本 `apps/frontend-web/e2e/u4-probe.mjs` で見る (`APP` に dev の URL を渡せる)。RAG-System 側の画像の拡大 (`MediaLightbox`・`ZoomableImage`) は呼び手が無いので部品ごと消した (確かめることは無い) | | |
| C2 | `GrowiMarkdownPreview` の `variant`: 本番の呼び手は全員 `"light"`。消すなら必須の型の変更 (呼び手と試験が `"dark"` も渡している) になる。消すか残すかを決める | | |
| C3 | `benchmarks/` のサンプルメディア (`Face.jpg`・`OCR.jpg`・`transcript.mp3`・`upscale.jpg`) が使われていない。AI のベンチマークは AI-Router とともに無くなった。README に「今は使っていない」と書いただけで消していない。消すか残すかを決める (`git ls-files` に出るものだけを消す。記憶 `shared-working-tree-no-stash`) | | |

## dev (`rag-system-dev`) への反映の残り

dev のバックエンドの release バイナリは、次の変更を**まだ載せていない**。手順は記憶 `dev-env-drift-on-deploy` と前回の [dev-redeploy-2026-11-15.md](../../prs/dev-redeploy-2026-11-15.md): HEAD を `git archive` し、`/var/lib/rag-system/dev/clean-src` に展開して `RAG_BUILD_COMMIT`・`RAG_BUILD_COMMITTED_AT`・`RAG_BUILD_DIRTY=0` を渡して利用者 `rag-dev-build` で `cargo build --release` する (他セッションの書きかけがあるときも HEAD から)。重いコマンドは `flock` + `systemd-run --user --scope -p MemoryMax=9G`。反映後は `GET /api/fs/system/version` の `commit` が HEAD で `dirty: false` であること。

| 番号 | 内容 | 依存 | 状態 |
| --- | --- | --- | --- |
| D1 | 窓 `204` を待つインデックス (`9737301a`)。埋め込みの窓が `204` のとき、ファイルを失敗にせず待ってキューへ返す。dev に載せ、アイドルのあとの最初の索引が失敗にならないこと (AI-Router の埋め込みを常駐から外した版で) を確かめる | | |
| D2 | ai-chat v0.3.0 の取り込み (`0bf3a992`)。dev の `rag-backend` が v0.3.0 の束で組まれた版であること・チャットの 1 往復 | | |
| D3 | 死んだコードの削除 ([dead-code-after-ui-kit-2026-11-15.md](../../prs/dead-code-after-ui-kit-2026-11-15.md))。バックエンドの分があれば載せる (画面の分はホストの作業ツリーの bind mount なので Vite がそのまま配る) | | |
| D4 | dev の `rag-frontend-dev.service` の起動前処理 (`ExecStartPre`) の直し: ロックの指紋が変わったら Vite の deps (`node_modules/.vite`) を消す。**実機の確認が済んでいない**。ロックを変えるコミットのあとに `rag-frontend-dev` を再起動し、古い deps で画面が壊れないことを見る | | |

## 本物の作業ツリー (利用者の作業)

- **`vendor/ai-chat-packages` が 0.2.0 までで、`package.json` が指す 0.3.0 が無い**。`scripts/assets-dist.py ensure` で取る。このチャットの外の、利用者の作業ツリーでの操作 (他セッションの変更があるので、勝手に流さない)。
- **`docs/native-stack-distribution.md` から `../native-stack.manifest.json` への壊れたリンク** (`scripts/check-doc-links.py` が 1 件落とす唯一のもの)。本物の作業ツリーでは、この文書の削除がステージされている (`git status` に `D  docs/native-stack-distribution.md`)。コミットされれば消える。

## 利用者にしかできないこと

- **GitHub の秘密 `UI_KIT_ASSETS_TOKEN` を、このリポジトリの Actions の設定から消す** (もう参照する step が無い。[ui-kit-return-u4e-2026-11-15.md](../../prs/ui-kit-return-u4e-2026-11-15.md))。
- 上の「本物の作業ツリー」の 2 件 (`ensure` と、ステージされた削除のコミット)。
- C1 の実画面の確認のうち、人の目で見るもの (解体前との見た目の比べ)。
