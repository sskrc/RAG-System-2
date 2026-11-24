# open の調査と方針の片付け (2026-11-24)

調べたこと: `open-docs-review-2026-11-24.md` (research)。

利用者の指示 (11-24): 「基本的に今の状態がただしい。モデルの束という概念はなくなった。また過去の決定と異なることが
書いてある場合はそれを無視、あなたが必要だと思ったものだけ実施し、すべて done にするところまですすめて、私の操作が
必要な部分のみ放置」。

## 進捗

| 段 | 中身 | 状態 |
| --- | --- | --- |
| 1 | `ai_chat_http_allow_hosts` に検査を付ける (`*.com`・`*`・1 ラベルの名を断る)。規則は rag-core の `allow_hosts` に移し、Harness はそれを再輸出 | ✅ |
| 2 | 設定の誤りの種類から、作られない 3 つ (`GroupOfItsOwn`・`IdTaken`・`NotAnLlmRow`、束とエンドポイント表の残り) と、もう無い種類の辞書の文 (`secret_in_url`・`not_a_chat_token`) を消す | ✅ |
| 3 | 顔のクロップとストーリーボードを、空き容量の下限 (`derivative_room`) に通す | ✅ |
| 4 | 依存の監査: `pnpm audit --prod` と `cargo audit` を 0 件にする (除外を足さない) | ✅ |
| 5 | clippy (`--workspace --all-targets -D warnings`) を 0 件にする (もとからの 16 件と、上げた依存の分) | ✅ |
| 6 | iframe の決まりの試験: チャットのブラウザの枠 (`BrowserPanel.tsx`) に、sandbox を付けない理由を書く | ✅ |
| 7 | `scripts/dead-pub-scan.sh` が組めるようにする (写しに `vendor/` を繋ぐ) | ✅ |
| 8 | 文書: リンク切れ 3 件・open の文書を全部 `done/` へ (行わないものは理由を書く)・利用者の操作が要るものだけを 1 つの文書に | ✅ 27 件を `done/` へ (各文書の先頭に理由)・利用者の操作は `user-actions-2026-11-24.md` (U1〜U13)・`open/` を指すリンク 157 本を直し、`check-doc-links.py` は 0 件 |
| 9 | dev に入れる (バックエンド・索引のワーカー・画面の依存) | ✅ `e5f537f6` を release で組み、`rag-backend`・`rag-index-worker`・`rag-frontend-dev` を再起動。3 つとも active・既存の DB を新しい SQLite で開いて誤りなし・画面は 200 |

## 決めたこと (行わないもの)

- **SE-33 の置き換え**: 束の概念が無くなったので、問いそのものが無い。今の形 (ターンが名指したモデルをカードの行とする) が正しい。
- **46b の残り (AI の出力の利用者ごとの総量)**: 普通のアップロードにも利用者ごとの総量は無く、全体を空き容量の下限で守る設計。今の形が正しい。
- **42 の残りのうち 3MF・FIT・three のローダーの中**: 影響はファイルを開いたタブだけ。
- **MCP の子の uid・ネットワークの分離 (RS-5)**: 管理者が置くサーバーで、PID と `/proc` は分けてある。運用者への注意は `docs/ai-router.md` にある。
- **AR-107 (使われない pub を 0 件にして CI の警告を失敗にする)**: 11-24 の数は 31 件で、試験だけが使うものと、作りかけの道具の口が混ざる。今の「警告として出す」形が正しい。段 7 でスキャンが動くようにした。
- **LC-3〜LC-8・C2・C3・D4・F12(b)・M4・M7・F2e-2・F9・7d・5b-5・画面の規約の番人・パッケージの exports・バイナリの「読んでから消す」**: 今の形が正しい、または別のリポジトリの仕事。
- **LC-2**: コードで確かめた。ターンが足した道具の結果 (`role: tool`) は `append_of` で `transcript_append` に入り
  (`chat/harness/src/turn_loop.rs`)、fs はそれを保存して次のターンの `messages` に渡す (`chat_turn_tests.rs` の
  `a_turn_is_asked_of_the_engine_and_what_it_hands_back_is_kept`)。

## 依存の上げ (段 4)

- 画面: ag-psd 30 → 31 (PSD の寸法でメモリーを使い尽くす 2 件)、DOMPurify 3.4.16 → 3.5.0 (monaco の中のものも)、
  KaTeX 0.16 → 0.19.1 (0.18 で内部のクラス名が `katex-` 付きに変わったので、rehype-katex と mermaid の中も
  `overrides` で同じ版に揃えた。版が分かれると 0.16 の HTML を 0.19 の CSS で描いて崩れる)、i18next 25 → 26、
  follow-redirects 1.16.3、ip-address 10.7.6。0.18.11 は「間違って壊れる変更を入れた」と取り下げられていたので使わない。
- Rust: rusqlite 0.31 → 0.43 (同梱の SQLite の CVE。利用者の DB は `immutable=1` で開くので当たらないが、上げられる)・
  zip 8 → 9 (展開・古い圧縮の展開器の 8 件。`file_names()`・`name()` が `Result` になった)・jsonwebtoken 10 → 12 と
  openidconnect 4.1 (p256 0.14 で crypto-bigint 0.7 へ。`from_secret` が `Result` になった)・cookie・rustls・
  rustls-webpki・webpki-roots・url・zstd ほかは版の範囲の中で。`cargo-audit` はホストに入れた。
