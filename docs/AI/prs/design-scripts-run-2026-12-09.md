# デザインは開いたときからスクリプトを動かす・AI の絵も動かして撮る・エラーと一時のスクリプト (2026-12-09)

方針は `design-scripts-run-2026-12-09.md` (plan)、調査は同じ名前の research。

利用者の指示 (12-09): 「AIChat のデザインツールでデフォルトでスクリプトを実行するように、AI がスクリーンキャプチャする場合もスクリプトが
動いている状態で撮るように、スクリプトのエラーや任意のスクリプトを一時的に実行する機能が無いなら実装して dev を更新して」。
調べると 3 つとも無かった (research の 1)。

## 決めを替えたこと

`design-workspace-2026-11-23.md` の決め 4 (モデルのスクリプトは自動では動かさない、理由は RS-28) を、利用者の指示で作品について替えた。
残る危うさ: Chrome は CSP の `webrtc 'block'` を持たないので、作品のスクリプトは利用者のブラウザから WebRTC で外へ出しうる。
作品の HTML は、会話が読んだ物を含みうる。シミュレーション (`create_simulation`) は今のまま (初めはコードを見せ、押すまで動かない)。

## 変えたこと

### 画面

- `DesignRun.tsx` (新規): 作品を 2 重の枠 (`SandboxFrame` → `simulation-host.html` → `simulation-frame.html`) で動かし、デスクトップ・
  タブレット・スマホの幅 (`@page` の紙・幅を書いた `data-design-page` の紙はその幅) で組んで欄に合わせて縮める。紙は、ページの後ろに
  置いた style で机の上に並べる (枠は別の origin なので、写しのように外から触れない)。
- `DesignWorkspace.tsx`: 見せ方の既定 (`home`) を、作品は「動く」、シミュレーションは「写し」にした。「見る」は既定へ戻る。
  「スクリプトを止める」で写しへ。コメント・直接の編集・つまみ・印刷は今までどおり写しに切り替えて行う。
  動いている間のエラーを件数で出し、「見る」で一覧、「AI に直してもらう」で版の id とエラーを 1 つのメッセージで送る (`scriptErrorMessage`)。
- `simulation-frame.html`: `document.open()` の後・ページを書く前に、例外・拒まれた Promise・`console.error` を `simulation:error` で
  親へ知らせる (50 件・1 件 1000 字まで)。`document.open()` は window の受け手も消すので、この順でないと届かない。
  受ける文書の上限を 200 KB から 32 MiB にした (会話の画像を `data:` で入れた作品が白くなっていた)。上限は `sandboxMessage.ts` の
  `SANDBOX_DOCUMENT_MAX_CHARS` と試験で結んだ。
- `SandboxFrame.tsx`・`sandboxMessage.ts`: `onPageError` と `pageErrorFrom` (この枠の window から、opaque な origin の、`simulation:error` だけ)。
- `simulationPages.ts`・`designVersions.ts`: ページの種類 (`kind`) をトレースの道具から読む。作品の種類は最初の版のもの
  (シミュレーションを領域で直して残した版は、シミュレーションのまま)。
- 道具の表 (`chatTools.generated.ts`・`capabilityGuide.ts`) と言葉 (チャットとアプリの ja・en) に `design_run_script`。

### サーバー (fs)

- `design/view.rs`: 画面の `/design-view` には写しと紙の幅だけを作らせ、作品そのものを `Tab::draw_running` で描く (通信は止めたまま、
  枠と同じ保存先の代わり `FIRST` を先に入れる)。0.7 秒待ち、描画のスレッドが 3 秒答えなければ (終わらないスクリプト)、
  `Runtime.terminateExecution` と `Emulation.setScriptExecutionDisabled` で止め、写しを描いて撮り、そう言う。描く間のコンソールの
  エラーと警告 (20 行・1 行 400 字まで) を結果に付ける。`run_in_design`: 同じように描き、スクリプトを 1 回動かし (10 秒)、
  値・ログを含むコンソール・その後の絵を返す。
- `services/browser/tab.rs`: `draw_running`・`answers_within`・`stop_scripts`・`allow_scripts`・`run_script` (`replMode`)。
  **`Tab::preview` の互換モードを直した**: 方針の `<meta>` を doctype の前に付けていたので、プレビューのページは互換モードで組まれていた
  (デザインの絵・PDF などの書き出し・`browser_preview_html`)。doctype があれば先に置く (`under_policy`、画面の `withLeadingMeta` と同じ)。
- `turns/engine.rs`: `UserDesigns::run`。
- 決まり (`design/mod.rs` の `MAKING`): デザイン領域はスクリプトを動かして見せる。ただし写しで行う操作があるので、見た目と中身は
  HTML と CSS に書き、スクリプトで後から作らない。結果の絵とエラーで確かめ、調べるには `design_run_script`。
  `browser_preview_html` の案内にも `design_run_script` を書いた。

### ハーネス

- `loop_context.rs`: `DesignShots` に `console` と `stopped`、`DesignRun`、`DesignViews::run` (既定は「ブラウザが無い」)。
- `design_view.rs`: 結果の言葉を「スクリプトを動かして撮った絵」にし、止めたこととコンソールを付ける。`run_design_script_impl`。
- `simulation.rs`: `design_run_script` の定義、版を読む部分を `read_page` に出した (`design_update` と共有)。
- `tool_spec.rs`・`schema.rs`・`dispatch.rs`: `Tool::RunDesignScript` (後から読む道具、カード無し)。

## カードを出さない理由

`design_run_script` も `design_create` の絵も、ページは会話のものでないサーバーのページ (`design-view`) で、利用者のログインは無く、
ページの要求はすべてサーバーが答えるか断り、ソケットは方針が止める。WebRTC は UDP を出さない (`disable_non_proxied_udp`) が、
TCP の TURN はブラウザの出口のプロキシ (公開の 80・443) を通りうる。これは作品が利用者のブラウザで動くときと同じ道で、
利用者が受け入れた (上)。

## 確かめたこと

- 実物の Chromium (ホストの chrome-headless-shell) と dev の画面で `a_design_is_drawn_as_the_design_area_shows_it`:
  紙 5 枚のうち 3 枚が、ページのスクリプトが青に塗った後の姿で撮れた (保存先の代わりも効いた)。`console.error` は
  `[error] boom CSS1Compat` (標準モード) として付き、`console.log` は付かない。高さ 3000 のページは 3 枚、A4 だけのページは紙の幅。
  `for (;;) {}` で止まるページは 40 秒以内に写しで撮れ、`stopped` が付き、次のページはまたスクリプトで描かれた。
  `design_run_script` の形: 値 (`await` の 5)・ログ・その後の絵 (緑)、`null.x` は TypeError、`for (;;) {}` は 10 秒で止まり、その後の絵も撮れた。
- `the_policy_comes_after_the_doctype_so_the_page_is_not_in_quirks_mode`。
- ハーネス: `a_script_is_run_once_in_a_design_and_nothing_is_kept` (値・コンソール・絵・何も置かれない・失敗の言葉)、既存の試験 (302 件)。
- 画面: tsc、eslint、vitest (Design・chat・simulationFrame ほか)。`designVersions` の種類、`sheetWidthOf`、枠の知らせの順。
- dev: `./async-setup.sh --dev rag-dev.toml` (13:40〜13:46、6 分 34 秒、終了コード 0)。`rag-backend`・`rag-index-worker`・`caddy` は active、
  新しいバイナリに `design_run_script`、配られる `simulation-frame.html` に `simulation:error`。journal に err は無い。
- e2e `checks/design.mjs` の 5 本を、API を模擬にして dev の画面 (Vite) に対して通した。新しい `design-runs-as-it-opens`: 作品は写しでなく
  動く枠で出て 1280 px で組まれ、ページの fetch の拒否が「拒まれた Promise」として 2 重の枠を通って帯に出て、「AI に直してもらう」で
  `chat:att-v2` とエラーが 1 つのメッセージで送られ、タブレットの幅に切り替わり、「スクリプトを止める」で写し (スクリプトは動かない) に、
  「見る」で動く枠に戻った。外への要求は 0。シミュレーションの 4 本 (写し・版・コメント・編集) は今までどおり通った。

## 残り

- ログインした dev のチャットで、モデルに作品を作らせて目で確かめる: `user-actions-2026-11-24.md` の U44 へ移した。
- vitest の全体で、この変更と関係の無いファイルの番人が落ちている (`FileExplorer.module.css`・`PhotoFilterBar.module.css`・
  `RemoveBackgroundAction.tsx` の CSS Modules の決まり)。前のコミットからのもので、ここでは直していない。
