# デザインのスクリプトを既定で動かす・AI の絵も動かして撮る・エラーと一時のスクリプト (2026-12-09)

調査は同じ名前の research。利用者の指示 (12-09): 既定でスクリプトを動かす・AI の絵もスクリプトが動いた状態で撮る・
スクリプトのエラーと任意のスクリプトを一時的に動かす機能を作り、dev を更新する。

## 決めたこと

1. **`design-workspace-2026-11-23.md` の決め 4 (自動では動かさない) を、利用者の指示で替える。** 作品 (design_create・design_update・
   領域で残した版) は、開いたときから 2 重の枠 (`simulation-host.html` → `simulation-frame.html`) で動く。
   残る危うさ (RS-28: Chrome は WebRTC を CSP で止められず、モデルの HTML が利用者のブラウザから外へ出しうる) は、利用者が受け入れた。
   シミュレーション (`create_simulation`) は今のまま (初めはコードを見せて「動かす」)。
2. スクリプトの動く枠には `allow-same-origin` を付けない。コメント・直接の編集・つまみ・印刷・書き出しは、今の写し (スクリプトなし) に切り替えて行う。
3. 動く枠もデスクトップ・タブレット・スマホの幅 (`@page` の紙は紙の幅) で組み、欄に合わせて縮める。紙 (`data-design-page`) は机の上に並べる。
4. 枠が受ける文書の上限を、会話の画像を入れた大きさまで上げる (画像のある作品が白くなっていた)。
5. 枠が、ページのエラー (例外・拒まれた Promise・`console.error`) を親へ知らせる。デザイン領域はそれを出し、AI へ送れる。
6. AI の絵: ページのスクリプトを動かして描き、落ち着くのを待って撮る。止まったページ (無限ループ) は止めて、スクリプトなしの写しで撮り、そう言う。
   保存先の代わり (`simulation-frame.html` と同じ) を入れる。描く間のコンソールのエラーと警告を結果に付ける。
7. 新しい道具 `design_run_script`: 版 (`source_id`) を読み込み、スクリプトを 1 回動かし、その値・コンソール・その後の絵を返す。何も残さない
   (次の呼び出しは読み込み直し)。カードは出さない: ページは会話のものでないサーバーのページで、ログインは無く、要求はすべてサーバーが答えるか断る。
   WebRTC の TCP の TURN がプロキシを通りうるのは `design_create` の絵と同じで、利用者の画面で動くのとも同じ (決め 1)。
8. `Tab::preview` の互換モードを直す: doctype があれば方針の `<meta>` より先に置く (画面の `withLeadingMeta` と同じ)。

## 段

| # | 段 | 状態 |
| --- | --- | --- |
| S1 | `Tab::preview` の doctype を先に (互換モード)。試験 | ✅ 12-09。`under_policy`。試験 `the_policy_comes_after_the_doctype_so_the_page_is_not_in_quirks_mode`、実物で `CSS1Compat` |
| S2 | fs `design/view.rs`: スクリプトを動かして描く・落ち着き待ち・止まったら写し・保存先の代わり・コンソール。`run_script`。実物の Chromium の試験 | ✅ 12-09。実物の Chromium と dev の画面で `a_design_is_drawn_as_the_design_area_shows_it` (動いた姿・エラー・止まるページ・スクリプトの値と絵) |
| S3 | ハーネス: `DesignShots` にコンソール、`DesignViews::run`、道具 `design_run_script` (表・定義・dispatch・案内)、決まり (`MAKING`) の文 | ✅ 12-09。`a_script_is_run_once_in_a_design_and_nothing_is_kept`、ハーネス 302 件、fs 1698 件、clippy 0 |
| S4 | 画面: 枠のエラーの知らせと上限、`SandboxFrame` の知らせの受け口、デザイン領域の既定を「動く」に、幅と縮尺、エラーの帯と「AI に伝える」、種類、言葉。試験 | ✅ 12-09。tsc・eslint・vitest (変えた所と番人)。e2e `design-runs-as-it-opens` (S6 で dev の画面に対して通した) |
| S5 | 文書: `docs/AI_Chat.md`・`docs/chat-harness.md` | ✅ 12-09 |
| S6 | dev を更新し、journal と画面のファイルを確かめる | ✅ 12-09。`./async-setup.sh --dev rag-dev.toml` (6 分 34 秒、終了コード 0)。e2e の design 5 本を dev の画面で通した |

利用者の操作で残るもの (ログインした dev のチャットで、モデルに作品を作らせて動く姿・エラーの帯・design_run_script を目で見る) は、user-actions の U44 へ移した。
