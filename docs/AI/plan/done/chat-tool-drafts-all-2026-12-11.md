# すべての道具の呼び出しを、書いている間から画面に出す (Issue #32、2026-12-11)

調査は research `chat-tool-drafts-all-2026-12-11.md`。

## 方針

- ハーネスが下書きする道具を、そのターンに出したすべての道具 (読み込んだものも、まだ 1 行で名前だけのものも) にする
  (`ToolSet::drafted`)。AI-Router (`llm-wire`) は変えない: 呼び手が挙げた道具を下書きする仕組みはそのまま使える。
- アプリが「本文を書く道具」と言う旗 `HostToolSpec::drafts` は、使い道が無くなるので消す (配布前・互換のコードは書かない)。
- 画面: 下書きの言葉を「呼び出しを書いています…」にする (ファイル名が分かれば前のとおり `{path} に書いています…`)。
  行数は 1 行以上のときだけ出す (短い引数の道具に「0 行」と出さない)。デザインの道具は HTML の行数が出る。
- 代償: Anthropic の形では、すべての道具に `eager_input_streaming` が付く (引数を書き終える前から流れる)。読み終えた
  呼び出しの扱いは前と同じ。

## 段

| # | 段 | 状態 |
| --- | --- | --- |
| 1 | `ToolSet::drafted` を足し、段の呼び出しで使う。`HostToolSet::drafted` と `HostToolSpec::drafts` を消す (契約・`fs_host.rs`・試験の模擬・生成した TS) | ✅ |
| 2 | 画面の言葉と、0 行を出さない | ✅ |
| 3 | 試験: `ai-harness` 306・`ai-host-contract` 24、`cargo check -p fs --tests`、`tsc`・`src/chat` の vitest 920・ESLint | ✅ |
| 4 | dev の実画面で、デザインを作らせて行数が増えるのを見る | user-actions の U50 へ移した |
