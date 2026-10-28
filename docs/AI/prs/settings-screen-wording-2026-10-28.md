# 設定の画面の文言を減らし、外部サービスを 1 枚ずつにした (2026-10-28)

方針: settings-screen-wording-2026-10-28.md (12 項目)

## 変えたこと

### AI バックエンド

- 「何に使うか」の前置きの段落を消した。用途の説明は、チャットの既定の 1 つだけを残した
  (画像のインデックスと字幕の翻訳の説明は消した)。
- 用途「画像の説明 (インデックス)」を「画像のインデックス」に改めた。
- 行の項目の説明のうち、URL (サービスごとの 4 つ)・表示名・コンテキスト長・Temperature の説明を消した。
  公開の URL に内部トークンを送る警告は残した (説明ではなく警告)。
- 「思考」を「Thinking」、「既定の深さ」を「Effort」、「利用者が選べる深さ」を「利用者が選べる Effort」、
  「同時に送る数」を「並列実行数」、「ベンチマークで測る」を「ベンチマーク」にした。
  選択肢と説明の中の「思考」「深さ」も同じ言葉にそろえた。チャットの入力欄 (chat.thinking) は変えていない。
- 読み上げのサービスの表示名を「読み上げ (Kokoro)」から「読み上げ」にした。サービスの id (`kokoro`) は
  エンジンの名前で、別のエンジンは別のサービスの行になるので変えていない。
- 読み上げの行のクレジットの段 (`SpeechCredits`) を消した。`GET /ai/speech/engine` は吹き替えと読み上げが
  声の一覧に使うので残した。段だけが使っていた `RowBlock` の `stack` の形も消した。

### メディアツール

- 設定 `audio_separation_enabled` (env `FS_AUDIO_SEPARATION_ENABLED`、既定 true) を足し、
  メディアツールに「音の分離 (UVR)」のスイッチを出した。
- 切ると、分離の行が答えていても、ファイルの画面の分離・チャットの `separate_audio`・吹き替え
  (伴奏を分離で作る) が出なくなる。判定は `user_jobs::separation_served` の 1 か所で、
  `separation_offered` (ジョブと capabilities) とチャットの `Switch::Separation` がそこを呼ぶ。
- チャットの `separate_audio` が切られたときの言葉を、管理者が無効にした場合も含む形にした。

### 外部サービス

- 「外部送信が発生する機能」のスイッチの一覧と、URL の入力の格子が別々の場所にあったのを、
  サービスごとに 1 枚 (名前とスイッチ・送るもの・URL の入力と説明) にまとめた。
  地図はタイルの URL と帰属表示の 2 つの入力を同じ 1 枚に持つ。.torrent は入力が無く、送信先を文で出す。
- URL の入力の名前を、カードの名前と重ならないもの (「埋め込みエディタの URL」など) に改めた。
- 送信先のホストと「既定」の表示は、URL がすぐ下にあるので消した。警告の帯は説明の文だけにした。
- 個別のスイッチがあるので、下の注記から「空欄にするとその 1 つだけを無効にできます」を外した。
- 使われなくなった全体のクラス `.config-services-grid` を index.css から消した。

### 画面の台本 (e2e)

- 設定の画面の `settingsReady` が、未保存の変更があるときだけ出る保存ボタン (38c7c945 から) を待っていて、
  どの設定の場面も撮れなくなっていた。フォームがあることを待つようにした。
  `settings-saved` と `settings-saved-mobile` は、変更をせずに保存ボタンを押す台本のままで、まだ落ちる。
- 模擬の設定に `audio_separation_enabled` を足し、読み上げのエンジンの模擬 (クレジットの段だけが読んでいた) を消した。

### チャットの入力欄 (同じ日の続き)

- 設定の画面に合わせ、チャットの「思考」を「Thinking」、「思考なし」を「Thinking なし」にした。
  入力欄の選択欄・送信中の表示・Thinking の段が同じ言葉 (`chat.thinking.label`) を使う。
- 選択欄の説明を「Effort を上げるほど…」に改めた。段階の名前 (低・中・高など) はそのまま。
- e2e の音声会話の台本が見る文字も「Thinking なし」にした。`vitest run src/components/AIChat` (187 件) が通った。

## 確かめたこと

- `RAG_WRITE_GENERATED=1 cargo test -p rag-core --lib -- the_frontend_types` で settings.generated.ts を作り直した。
- `cargo test --workspace --lib`: 1528 件通り、`heavy_read::a_slow_but_reading_client_is_not_cut` の 1 件が
  時間で落ちた。単独で流し直して通った。吹き替えの試験に、スイッチを切ると分離と吹き替えが消えることを足した。
- `cargo clippy --workspace --all-targets` の警告 2 件 (ani_cursor.rs・subtitle_translate.rs) は、触っていないファイルのもの。
- フロントの `tsc -p tsconfig.app.json --noEmit` と `eslint src/components/Config` (警告 4 件は前からの `any`) が通った。
  `vitest run` は 2104 件通り、1 件 (styleConventions の PersonDetailView.tsx、3c0b7aba で入ったもの) が落ちる。
  この変更では触っていない。
- e2e の `settings`・`settings-ai-backends`・`settings-ai-usage` を撮って、画面を見た。
