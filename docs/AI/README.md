# docs/AI

AI エージェントとの作業記録。運用規約はリポジトリ直下の [CLAUDE.md](../../CLAUDE.md) にある。

| フォルダ | 中身 |
| --- | --- |
| [research/open/](research/open/) | 調査結果。まだ直していない |
| [research/done/](research/done/) | 調査結果。出た修正が全部入った |
| [plan/open/](plan/open/) | 修正方針。着手前または途中 |
| [plan/done/](plan/done/) | 修正方針。進捗表が全部 ✅ |
| [prs/](prs/) | 修正内容。実装後に書く。移動しない |

## いま置いてあるもの

### research/open

| 文書 | 内容 |
| --- | --- |
| [remaining.md](research/open/remaining.md) | 常設の残課題表。個別監査と 2026-09-12 の全体監査の未解決分。項目番号はコード中の 100 箇所以上から参照されている |
| [agent-tooling-2026-09-17.md](research/open/agent-tooling-2026-09-17.md) | AI エージェント向け設定 (CLAUDE.md / skill / hook / MCP / 個人メモリ) の現状。手順と不変条件がリポジトリ外にある実測 |

### research/done

| 文書 | 内容 |
| --- | --- |
| [frontend-style-management-2026-09-17.md](research/done/frontend-style-management-2026-09-17.md) | フロントエンドのスタイル管理の監査。ずれ 7 件はすべて「検査が片方向」「検査の外側」の形だった。数字は**修正前**のまま残してある |
| [style-system-audit-2026-09-18.md](research/done/style-system-audit-2026-09-18.md) | スタイル実装・管理の効率の監査 (09-18) + 09-19 追補。インラインの 81% が静的 / 応答性が 3 機構で並立 / `!important` 53 は全部インラインに勝つため。数字は**修正前** |
| [mobile-density-2026-09-23.md](research/done/mobile-density-2026-09-23.md) | スマートフォン幅での一覧性の実測 (CDP、390×844 / 360×800 / 844×390)。中身が始まる y が縦持ちで画面の 16〜24%、**横持ちで 44〜51%**。数字は**修正前**。横持ちが最悪なのは、レイアウトが変わる条件が幅 2 本だけで高さを見ていなかったから |

### plan/open

| 文書 | 内容 |
| --- | --- |
| [agent-tooling-2026-09-17.md](plan/open/agent-tooling-2026-09-17.md) | 上の調査を受けた改善プラン 段 1〜6。入れないもの (MCP / カスタム subagent / 自動 commit hook) の理由も含む |

### plan/done

| 文書 | 内容 |
| --- | --- |
| [style-responsive-single-mechanism-2026-09-19.md](plan/done/style-responsive-single-mechanism-2026-09-19.md) | 段 1〜5 完了。画面幅への応答を class + `@media` 1 本に寄せた。「全面 CSS 化はしない」を幅で変わる宣言に限って外し、それ以外を採らない理由 (大きさではない) を残す |
| [mobile-density-2026-09-23.md](plan/done/mobile-density-2026-09-23.md) | 段 1〜6 完了。画面名タイトルを COMPACT で消し、横持ちのために**高さの条件 `SHORT: 480` を足した** —— 「レイアウトが変わる幅は 2 つだけ」を明示的に 1 本ゆるめた記録。採らなかった案 (ボトムタブバー・行高を詰める・ヘッダを隠す) の理由も残す |
| [frontend-design-system-2026-09-17.md](plan/done/frontend-design-system-2026-09-17.md) | 段 1〜10 完了。段 6 の半分 (色だけクラスに体を与える) を**実測して取り下げた**記録を含む |
| [frontend-style-plan-2026-09-15.md](plan/done/frontend-style-plan-2026-09-15.md) | フロントエンドのスタイル合理化 段 1〜9。実測値と**採らなかった案の理由**を残すための文書 |
| [media-job-queue-2026-09-16.md](plan/done/media-job-queue-2026-09-16.md) | 派生生成のアップロード限定化と ffmpeg の優先度キュー |
| [progress-2026-09-15.md](plan/done/progress-2026-09-15.md) | remaining.md から抜いた 7 項目の実装リスト |

### prs

| 文書 | 内容 |
| --- | --- |
| [style-responsive-single-mechanism-2026-09-19.md](prs/style-responsive-single-mechanism-2026-09-19.md) | 三項 200 → 0、`!important` 53 → 0、`useIsMobile` 12 → 8。コドモッド + 合成ページ + CDP スナップショットの 3 層検証と踏んだ罠 |
| [mobile-density-2026-09-23.md](prs/mobile-density-2026-09-23.md) | 中身が始まる y を 200→112 / 138→68px に。横持ちは 51%→29% / 44%→17%。チャットのヘッダの重なり 83px とタブの見切れ 209px を解消。`COMPACT_CHROME` と `useIsCompact`、`breakpoints.test.ts` に検査 4 本。`styleConventions` が実バグを 2 件捕まえた |
| [mobile-chrome-consistency-2026-09-23.md](prs/mobile-chrome-consistency-2026-09-23.md) | ドロワーボタンを 6 タブとも (12, 8) に。スクロールバーの占有 6px → 0 (`OverlayScrollbar`: 静止時は透明・スクロールで出る・つかめる)。`styleConventions` の「最後の規則で上書き」の穴も直した |
| [frontend-design-system-2026-09-17.md](prs/frontend-design-system-2026-09-17.md) | 段 1〜10 の実装。直したバグ 3 件・足した機械検査 6 本・語彙の変化・検証のやり方 |
| [no-auth-operator-is-admin-2026-09-17.md](prs/no-auth-operator-is-admin-2026-09-17.md) | 無認証モードの 1 ユーザーを運用者として扱う |
