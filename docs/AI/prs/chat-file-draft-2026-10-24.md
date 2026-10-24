# ファイルを書いている途中の表示 (段 B1・B2)

方針は [chat-features-2026-10-22.md](../plan/open/chat-features-2026-10-22.md) の B。

## B1: バックエンド

- `core/src/tool_draft.rs` を足した (`is_drafted`・`DraftScan`・`DraftThrottle`・`ToolDraft`)。
  - 下書きを出すツールの表は `is_drafted` の 1 つ (`write_file`・`edit_file_replace`・`edit_file_lines`)。Anthropic の `eager_input_streaming` を付けるかも同じ表で決める。
  - `DraftScan` は途中の JSON を読む小さな状態機械で、引数の文字列の中の改行と全体の長さを数え、`target`・`path`・`file` の値 (入れ子の中のものは除く) が閉じたらファイル名として取る。エスケープと、断片の切れ目をまたぐ文字に対応する。本文は持たない。
  - `DraftThrottle` は、新しい呼び出し・ファイル名が分かったとき・行数が変わったときだけ通し、1 つの呼び出しにつき 1 秒に 4 回までにする。
- OpenAI 互換 (`PartialToolCall`) と Anthropic (`PartialToolUse` の `input_json_delta`) の蓄積器が、断片ごとに `StreamEvent::ToolDraft` を返す。Ollama は引数を断片で流さないので出ない (カードは `tool_start` から)。
- Anthropic のツールの定義 (`convert_tools`) に、下書きを出すツールだけ `eager_input_streaming: true` を付けた。最後に解析できない引数は、今までどおり `ToolError`。
- `ReplySink::tool_draft` (既定は何もしない) を足し、`llm.rs` の 2 つの読み取りが呼ぶ。チャットの `StepEvents` が、間引いて新しいイベント `tool_draft` (`{index, tool, lines, bytes, target?, step?}`) として流す。既存の `tool_progress` (`{call_id, message}`) とは名前を分けた。

試験: `tool_draft.rs` の 6 本 (改行・エスケープと断片・入れ子と別の値・ファイル名の確定・対象のツール・間引き)、2 つの蓄積器 (OpenAI 互換と Anthropic の入力の断片から `ToolDraft` が出る・読むだけのツールには出ない・`eager_input_streaming`)、`provider.rs` (別のイベント名・本文を含まない・間引かれる)。clippy `--workspace --all-targets -D warnings` が通った。

`cargo test --workspace --lib` は 1452 件が通り、3 件が落ちる。2 件は環境の理由 (`child::a_child_cannot_read_the_workers_environment`・`pdftotext_and_soffice…`)。もう 1 件 `api::error::tests::api_errors_are_app_errors` は `src/api/subtitle_translate.rs:121` が `AppError` でなく `INTERNAL_SERVER_ERROR` を直接返しているため (字幕の翻訳の担当の変更で、この段とは無関係)。
