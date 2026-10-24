# docs/AI

AI エージェントとの作業記録。運用規約はリポジトリ直下の [CLAUDE.md](../../CLAUDE.md) にある。

| フォルダ | 中身 |
| --- | --- |
| [research/open/](research/open/) | 調査結果。まだ直していない |
| [research/done/](research/done/) | 調査結果。出た修正が全部入った (または、その話を行わないと決めた) |
| [plan/open/](plan/open/) | 修正方針。着手前または途中 |
| [plan/done/](plan/done/) | 修正方針。進捗表が全部 ✅ (または、行わないと決めた) |
| [prs/](prs/) | 修正内容。実装後に書く。移動しない |

一部だけ済んだ plan と research は、済んだ部分を元の名前のまま `done/` に置き、残りを `<元の slug>-remaining-YYYY-MM-DD.md` として `open/` に置く。
コードのコメントが元の名前で指しているのは実装済みの設計なので、名前は done の側に残す。
2026-09-28 に初めてこの形で分け ([open-plans-split-2026-09-28.md](prs/open-plans-split-2026-09-28.md))、2026-09-29 に CLAUDE.md の規約にした。

## いま置いてあるもの

`done/` と `prs/` は数が多いので、ここには一覧を置かない。ファイル名の日付で並ぶ。

### research/open

| 文書 | 内容 |
| --- | --- |
| [architecture-review-remaining-2026-10-19.md](research/open/architecture-review-remaining-2026-10-19.md) | 設計の監査 (AR-1〜119) の方針が全段済んだ後に残った 17 項目。済んだ部分は [元の文書](research/done/architecture-review-2026-10-10.md) |
| [security-leftovers-remaining-2026-10-19.md](research/open/security-leftovers-remaining-2026-10-19.md) | セキュリティの精査で見送ったもの・見ていない範囲・直した後に残った別の問題 (旧 remaining.md の 38〜47。済んだ 40 と 44 の一部は [元の文書](research/done/security-leftovers-2026-10-13.md)) |
| [pid-namespace-sigterm-2026-10-19.md](research/open/pid-namespace-sigterm-2026-10-19.md) | インデックスワーカーと whisper のユニットが SIGTERM で止まらず、90 秒後に SIGKILL になる (PID 名前空間の init) |
| [device-verification-pending-2026-10-13.md](research/open/device-verification-pending-2026-10-13.md) | 修正は入っているが、実機で見ていないもの |
| [frontend-large-files-2026-10-18.md](research/open/frontend-large-files-2026-10-18.md) | 大きいフロントのファイル 7 つの、状態の持ち主の問題 (分割のあとの段 F1 の調査。方針はまだ無い) |
| [sqlite-writer-hold-leftovers-remaining-2026-10-13.md](research/open/sqlite-writer-hold-leftovers-remaining-2026-10-13.md) | 共有 writer を長く握る書き込みの残り: ディスクの待ち (顔のクラスタの照合は外へ出した。旧 4。VFS の回帰確認の手順は [元の文書](research/done/sqlite-writer-hold-leftovers-2026-10-13.md)) |
| [chat-thinking-control-2026-10-16.md](research/open/chat-thinking-control-2026-10-16.md) | AI チャットで思考 (Thinking) を切り替えるための現状 |
| [chat-features-current-state-2026-10-22.md](research/open/chat-features-current-state-2026-10-22.md) | AI チャットの機能追加 (思考の切り替えと新機能) の前に確かめた各項目の現状 |
| [ai-media-services-and-settings-2026-10-23.md](research/open/ai-media-services-and-settings-2026-10-23.md) | 重い AI サービス (Kokoro TTS・UVR の分離・画像/音楽生成) の置き場所と順番待ち、AI の設定画面、ベンチマークの対象、.ani、音声のプロジェクトの形式の現状 |
| [voice-input-whisper-group-2026-10-24.md](research/open/voice-input-whisper-group-2026-10-24.md) | 音声入力 1 回の時間と、チャットの LLM の載せ直し (段 G0)。リアルタイム (G3) を決める材料 |
| [dubbing-prototype-2026-10-24.md](research/open/dubbing-prototype-2026-10-24.md) | 吹き替えの試作の、CPU での測定 (段 I3)。I4 の実装の前提 |
| [security-review-chat-features-remaining-2026-10-24.md](research/open/security-review-chat-features-remaining-2026-10-24.md) | 機能追加の見直しで、直さずに残した 3 件 (字幕の翻訳の送り先・生成の PNG のデコード・公開の URL への内部トークン)。判断は plan の「未確定」 |
| [embeddinggemma2-vs-bge-m3-2026-10-08.md](research/open/embeddinggemma2-vs-bge-m3-2026-10-08.md) | 埋め込みモデルを bge-m3 から EmbeddingGemma 2 に替えられるか |

### plan/open

| 文書 | 内容 |
| --- | --- |
| [chat-features-2026-10-22.md](plan/open/chat-features-2026-10-22.md) | AI チャットと AI サービスの機能追加の方針 (思考・会話の軽量化・書きかけのカード・サムネイル・カスタム指示・ツール検索・行ごとの同時数・シミュレーション・`http_request`・声とカメラ・読み上げ・字幕の翻訳・分離・画像/音楽生成・設定画面・ベンチマーク・ストーリーボード・変換の詳細・`.ani`)。残り: T5・I4 (吹き替え)・G3 と、実機の確認。ユーザーの判断待ちは末尾の「未確定」 |

## remaining.md の廃止 (2026-10-13)

`research/open/remaining.md` は、番号つきの常設の残課題表だった。未解決の項目は 4・8・28・10・33・38〜47 の 13 件だけで、残りの本文は、解決済みの番号をコードのコメント (約 160 箇所) から指し続けるための置き場になっていた。
そこで、未解決の項目と、決着済みの判断を、種類ごとに上の調査文書へ移して廃止した。本文は書き換えずに移している。

- 決着済みのもの: [frontend-design-decisions-2026-10-13.md](research/done/frontend-design-decisions-2026-10-13.md) (行わないと決めた判断と、退行を止める検査の一覧)、[settled-limits-and-non-issues-2026-10-13.md](research/done/settled-limits-and-non-issues-2026-10-13.md) (仕様として確定した制限と、問題ではないと判断したもの。旧 W-1・W-24 の測定を含む)。
- コードのコメントからは、解決済みの番号への参照を外した (文は残してある)。未解決・決着済みの項目を指していたものは、上のファイル名に直した。
- 過去の文書 (`plan/done/`・`prs/`・`research/done/`) に残る「remaining.md 12」「W-21」などの番号は、廃止前の表の番号である。当時の本文は git の履歴にある: `git log --diff-filter=D --format=%h -- docs/AI/research/open/remaining.md` で削除のコミットを探し、`git show <そのコミット>^:docs/AI/research/open/remaining.md` で読む。
