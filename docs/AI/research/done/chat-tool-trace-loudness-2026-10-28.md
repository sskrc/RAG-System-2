# チャットのツール呼び出しが本文より目立つ (2026-10-28)

ユーザーの指摘: 「AIChat のツール呼び出しの主張が強すぎる。本文より目立ってしまっている」。
`e2e/scenarios/chat.mjs` の `ch-trace`・`ch-ops`・`ch-media` を高さ 2,600 px で撮り、
`ToolTraceView.tsx` と `ToolTraceView.module.css`・`index.css` の `.chat-subagent*` を読んだ。
直し方は `chat-tool-trace-quiet-2026-10-28.md` (plan)、変えたことは `chat-tool-trace-quiet-2026-10-28.md` (prs)。

## 1 回の呼び出しが 2 枚のカードになる

サーバーは 1 回の呼び出しで `tool_start` と `tool_result` (か `tool_error`) の 2 つを流し、
どちらも `tool_trace` に積む (`agent_step.rs` の `run_call`)。画面はそれぞれをカードにする。

- `tool_start` は青の枠と塗り (`.toolCardStart`)、結果は緑 (`.toolCardResult`)、失敗は赤 (`.toolCardError`)
- 結果が来ても開始のカードは消えない。同じ名前と引数の行が、色を変えて 2 回並ぶ
- カードは幅いっぱい、`padding: 8px`、名前は太字で色付き

`ch-trace` では、本文 2 行の答えの上に 9 枚のカードが並ぶ。

## 名前が識別子のまま

開始の `label` はサーバーが `call.name` を入れる (`read_file`・`run_code`)。結果には `label` が無く、
画面は `trace.label || trace.tool` を出す。利用者向けの名前の表は無い。

## ツールの出力がそのまま本文の色で出る

結果の `summary` は、サーバーが `content` の先頭 900 字 (Web 検索は 700 字) から作る
(`runtime.rs` の `event_result_for_user`)。`read_file` なら読んだファイルの中身である。
画面はこれを `--text-primary` で、折りたたまずに出す (`.toolSummary`)。

ほかにも、閉じる手段の無い行が結果のカードに付く。

- `run_code` の標準出力 (`chat-code-output`)。ソースは「コードを見る」で開くが、出力は常に出る
- 変換・ダウンロード・高解像度化の「元ファイル」「変換先」「保存先」「job_id」「モデル」「倍率」「出力ファイル名」
- 「2 個のファイルを保存しました」
- ジョブを始めるツールの進み具合の棒。終わった呼び出しにも、緑の 100% の棒と「完了」が残る

## 中身を色の箱で包む

図・動画の場面・画像検索の結果・生成したファイル・確認待ちのカードは、結果のカードの中に描く。
画像の周りまで緑 (失敗なら赤) に塗られる。確認待ちのカードは黄色の枠なので、`ch-ops` では
緑の箱の中に黄色の箱が入る。実行済み・却下済みのカードも黄色のままである。

## 途中の返事と思考も箱

- 途中の返事 (`assistant_text`) は枠付きの箱 (`.assistantText`)。本文と同じ文字の大きさだが、枠の中にある
- 思考の行 (`ThinkingPanel` の `.cardInTrace`) は等幅の文字で、枠と塗りがある
- サブエージェント (`.chat-subagent`) は青・緑・赤の枠

## 長い手順はその分だけ縦に伸びる

折りたたむ単位が 1 回の呼び出しより大きいものは無い。読むだけの呼び出しを 10 回すると、
思考の行と合わせて 20 枚ほどの箱が答えの上に積まれる。

## 時間の書き方

時間は `duration_ms` をそのまま `15400 ms` と出す。サブエージェントの行も同じ。

## 状態の文言

確認待ちのカードの `operation_status` が `error` のとき、見出しは「実行確認が必要です」のまま
(`chat.operations` に失敗の文言が無い)。ボタンは出ないので、押せない確認待ちに見える。
