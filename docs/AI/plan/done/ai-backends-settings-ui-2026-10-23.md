> **済み (2026-10-27)。** W2 は 2026-10-24 に実装済み ([ai-backends-settings-2026-10-24.md](../../prs/ai-backends-settings-2026-10-24.md))。「W2 に残すこと」は 2026-10-27 に確かめ、インライン style・文言キーは済み、行の開閉の保存は行わない ([settings-dirty-save-group-typing-2026-10-27.md](../../prs/settings-dirty-save-group-typing-2026-10-27.md))。e2e の台本は `scenarios/admin.mjs` に `settings-ai-backends*` がある。

# AI バックエンドの設定画面の案 (W0、2026-10-23)

[chat-features-2026-10-22.md](../done/chat-features-2026-10-22.md) の段 W0。W の方針 (2 つの問いに分ける・系統ごとの項目の表・自動の答え・行の状態・env の固定・グループの選択) に、T (思考)・L (同時に送る数)・X (ベンチマーク) の欄を足した画面を、動く部品の試作として作った。
決めてほしい点は最後の節にある。決まったら W2 で、この試作を本実装に直す。

今の画面は、AI のサービスの表が「RAG インデックス設定」の中にあり、1 行が 4 段に並ぶ。どの段が出るかはサービスで変わるが、理由は画面に無い。説明は表の下の 1 段落 (約 600 字) にまとまっている。
案は、表を独立した節「AI バックエンド」に出し、「どこで何が動いているか」と「何に使うか」の 2 つに分ける。各行は、閉じたままでも名前・場所・グループ・状態が読める見出しを持ち、開くと項目が問いごとのまとまりで並ぶ。

## 試作の場所

- ブランチ `worktree-agent-a12b117ff5a8c00e1` (main には入れていない)。
- 部品は `apps/frontend-web/src/components/Config/AiBackends/`。`UnifiedConfigForm.tsx` からは、表の 240 行を消し、差し込む 1 行 (`<AiBackendsSection … />`) だけを足した。
- スクリーンショット (前後・ライト/ダーク・デスクトップ/スマホ幅): `/tmp/claude-1000/-home-<利用者名>-Desktop-RAG-System-2/41c69d6d-2c7d-4b7c-9df1-074f51523552/scratchpad/w0-shots/` (git の外。セッションが終わると消える)。
  - `before.<theme>.<desktop|phone>.png`: 今の「RAG インデックス設定」の中の表。
  - `after-overview.*`: 案。全部の行を閉じた状態。
  - `after-llm-open.*`: LLM の 3 行 (Ollama・Anthropic・公開の OpenAI) を開いた状態。
  - `after-services-open.*`: 読み上げ (Kokoro) と画像生成の行を開いた状態。
  - `after-env-locked.*`: env が一覧を上書きしているときの帯。

## 決まったこと (2026-10-24、ユーザーの回答)

1. 行の見せ方は (a)。カードを既定で閉じ、見出しに状態を出す。
2. 置き場所は (a)。設定のページの中の独立した節「AI バックエンド」。
3. 用途の割り当ては (a)。設定 `ai_assignments` に行の id で持ち、行ごとの `caption`・`chat_default` は消す。
4. ベンチマークは、課金の有無によらず、**すべての行**に測るかの切り替えを出す (案の (a) を全行に広げた形)。既定の値は方針 X のとおり (公開の API と生成の系統は OFF)。公開の API の行で ON にしたときは課金の注意を出す。

W2 (本実装) は、W1 (バックエンドの API・項目の表・`ai_assignments`) の形に合わせて、この案の試作を直す。

## 画面の構成

```
AI バックエンド                                         (独立した節。RAG の節から出す)
  リード 1 文
  [env の固定の帯]  ← AI_ENDPOINTS が上書きしているときだけ。全部の入力が読み取りになる

  どこで何が動いているか
    グループの一覧: gpu1 (gemma4・Qwen3・Whisper・…) / gpu2 (…) / cloud (…) / remote1 (…)
      + 「同じグループの行は同時に動かない」の 1 文
    行のカード (既定で閉じる)
      見出し: アイコン・表示名・「サービス · ホスト · グループ」・状態のチップ (つながる/載っている/ベンチマーク)・開く・消す
      [サービスを変えたときの知らせ (グループを cloud に変えた・消した項目) と「元に戻す」]
      開くと:
        接続         サービス・グループ (選ぶ)・URL・API キー (鍵を取る系統だけ)・モデル・表示名
        モデルの振る舞い (LLM)  思考・思考の深さ・思考の送り方・画像入力・コンテキスト長・Temperature・同時に送る数・読み取りの確認
        上限 (重いサービス)    許すモデル (分離)・最大の画素数・1 回の最大枚数 (画像生成)・最大の長さ (音楽生成)・版とライセンス
        ベンチマーク        測るかの切り替え・今の状態・公開の API なら課金の注意
    [行を足す ▾]  (サービスを選ぶと、その系統の既定の URL とグループで行ができ、開いた状態で出る)

  何に使うか
    チャットの既定 / 画像の説明 (インデックス、複数可) / 字幕の翻訳 / 読み上げ / 音の分離 / 画像生成 / 音楽生成
      各用途: 名前・1 文の説明・使う行を選ぶ欄 (受け持てる行だけ。無ければ「〜の行を足すと選べます」)
```

- スマホ幅では、カードの中の項目が 1 列になり、見出しの状態のチップは名前の下に折り返す。用途の表は「名前と説明」の下に選ぶ欄が来る。
- 初回のセットアップ (`SetupWizard.tsx`) は `UnifiedConfigForm` を使うので、同じ節が出る。セットアップのサーバーは状態の API を持たないので、状態のチップは出さない (`mode === 'bootstrap'`)。
- 今の画面は、表を「RAG AI 処理」が OFF のとき無効にしていた。チャットはインデックスと関係なく行を使うので、案では無効にしない。

## 各欄の出どころ

| 欄 | 出どころ | 備考 |
| --- | --- | --- |
| サービスの一覧と、行に出す項目 | 系統の表 `AiServiceKind[]` (試作は `kinds.ts`、W1 で ts-rs の生成物) | 画面はサービスの名前を見て分けない。表の `fields` にある項目だけを出す |
| 鍵の欄 | 表の `takes_key` | `isHostedLlmService` は消す |
| グループの選択肢 | 今の行の `group` の集まり (+ 新しい名前) | 自由入力をやめた |
| 状態のチップ | `GET /api/fs/config/ai-backends` の `rows[].liveness`・`loaded`・`benchmark` | 巡回の写しとベンチマークの結果を読むだけ。要求の中でサービスに聞かない |
| 「自動 (今の答え: …)」 | 同じ応答の `rows[].auto` (`images`・`context_length`・`thinking`) | T2 の写し。答えが無ければ「まだ調べていません」 |
| 画像入力を手で決める欄 | `auto.images` に答えがあり、`reach` が `hosted_api` でないときは出さない | サーバーの答えが勝つ行で、効かない欄を出さないため |
| 課金の注意 | `rows[].reach === 'hosted_api'` | 判定はバックエンドの `RowReach` 1 か所 |
| ベンチマークの切り替えの既定 | `rows[].benchmark_default` | 公開の API と生成の系統は OFF (X) |
| env の固定の帯 | 応答の `source === 'env'` と `env_name` | 値ごとの出どころ (`src/main.rs:55-62`) から作る |
| 用途の割り当て | チャットの既定と画像の説明は今の行の `chat_default`・`caption` | ほかの用途は、試作では画面の中だけに持つ (保存しない)。W1 で設定 `ai_assignments` にする |

### 試作の API の形 (W1 で ts-rs の型にする)

行の項目 (エンドポイントの行 `AiEndpoint` に足すもの):

```ts
thinking?: 'auto' | 'toggle' | 'always' | 'none';   // T1。無い = auto
thinking_level?: 'low' | 'medium' | 'high';          // 無い = サーバーの既定
thinking_wire?: string;                              // 系統の表の thinking_wires のどれか
max_parallel?: number;                               // L1。無い = 1
benchmark?: boolean;                                 // X1。無い = 状態の benchmark_default
allowed_models?: string[];                           // U1 (separation)
max_pixels?: number; max_count?: number;             // N1 (image-gen)
max_duration?: number;                               // R1 (music-gen)
license?: string;                                    // N1・R1
id: string;                                          // 全部の行に持たせる (用途の割り当てと状態の突き合わせのため)
```

系統の表 (静的。セットアップの画面でも要るので、要求でなく生成物にする):

```ts
interface AiServiceKind {
  service: string;                      // ollama, openai, anthropic, whisper, yomitoku, face, clip, kokoro, separator, image-gen, music-gen
  family: 'llm' | 'whisper' | 'ai-worker' | 'tts' | 'separation' | 'image-gen' | 'music-gen';
  fields: RowField[];                   // 行に出す項目
  takes_key: boolean; can_pull: boolean; can_unload: boolean;
  thinking_wires: string[];             // openai: reasoning_effort, chat_template_kwargs / anthropic: disabled, between_tools
  purposes: Purpose[];                  // chat, caption, subtitle_translation, speech, separation, image_generation, music_generation
  group_hint: 'local' | 'cloud';        // 新しい行のグループと、サービスを変えたときの gpu1 → cloud
  url_example: string; model_example?: string;
}
```

行の状態 (`GET /api/fs/config/ai-backends`、管理者だけ):

```ts
interface AiBackendsStatus {
  source: 'settings' | 'env';
  env_name?: string;                    // 'AI_ENDPOINTS'
  rows: {
    id: string;
    reach: 'local' | 'other_node' | 'hosted_api';
    liveness: 'up' | 'down' | 'unknown';
    loaded: boolean | null;
    auto: { images: boolean | null; context_length: number | null; thinking: 'toggle' | 'always' | 'none' | null };
    benchmark_default: boolean;
    benchmark:
      | { state: 'measured'; value: number; unit: 'tokens_per_second' | 'realtime_factor' | 'seconds'; at: string }
      | { state: 'off' }
      | { state: 'unmeasurable'; reason: 'unreachable' | 'no_speed' }
      | { state: 'failed'; error: string }
      | { state: 'pending' };
  }[];
}
```

用途の割り当て (新しい設定 `ai_assignments`、行の `id` で指す):

```ts
{ chat: string; caption: string[]; subtitle_translation: string | null; speech: string | null;
  separation: string | null; image_generation: string | null; music_generation: string | null }
```

## 文言の案

項目ごとに 1 文の説明を付けた (今は表の下の 1 段落)。主なもの:

| 欄 | 説明 |
| --- | --- |
| グループ | 同じ機械の同じ GPU で動く行を、同じグループにします。 |
| グループの一覧 | 同じグループの行は同時に動きません。切り替えるときは、前のモデルを下ろしてから次を載せます。クラウドの API は、ローカルと別のグループ (cloud) にします。 |
| URL (OpenAI 互換) | SDK の base_url と同じく、/v1 まで含めます (llama-server・OpenAI・Gemini)。 |
| API キー | このサービスの鍵です。内部のトークンは、この行には送りません。 |
| 思考 | 自動 (今の答え: 切り替えられる) / 切り替えられる / 常に思考 / 対応しない。「常に思考」の説明は「このモデルは思考を切れません。切り替えは出さず、深さだけ送ります。」 |
| 思考の深さ | 思考の深さは管理者が決めます。利用者は ON/OFF だけを選べます。 |
| 画像入力 | 答えるサーバーでは「サーバーの答えを使います。手では変えられません。」と答えだけを出す |
| 同時に送る数 | 既定は 1。バックエンドが同時に受けられると分かったときだけ上げます。チャット・サブエージェント・翻訳が同じ数を分け合います。 |
| ベンチマーク (課金) | この行は公開の API です。測るたびに課金されます。 |
| env の固定 | この一覧は環境変数 AI_ENDPOINTS が上書きしています。ここで変えても効きません。変えるときは、セットアップの設定ファイルを直してください。 |
| サービスを変えたとき | グループを gpu1 から cloud に変えました (クラウドの API はローカルの GPU を使わないため)。このサービスに無い項目を消しました: temperature。 [元に戻す] |

今の文言の誤り (「API キー (openai 行のみ)」が anthropic にも出る・anthropic に触れない説明・入力欄の無い「アイドル猶予」) は、新しい節の文言では起きない。「アイドル猶予」の文は RAG インデックスの節の説明に残っているので、W2 で直す。

## 試作で確かめたこと

- `tsc`・ESLint・`endpointRows.test.ts` (サービスを変えたときの書き換えと知らせ・グループの集まり・用途に出せる行)・`BackendRowCard.test.tsx` (読み取りの確認はモデルの行だけ (SR-25、`UnifiedConfigForm.test.tsx` から移した)・鍵の欄・anthropic に温度が無い・答えのある画像入力・課金の注意・思考しない行に深さが無い)・theme の番人 (CSS Modules・インラインの style)・locales のキーの対応。
- vitest の `src/theme`・`src/locales`・`src/components/Config`・`src/lib/api` は 207 件中 205 件が通る。落ちる 2 件は API の契約のテスト (`config/ai-backends` のルートがバックエンドに無い。下の「W2 に残すこと」)。
- 前後の画面を、`/api/*` を全部模擬した headless Chrome で撮った (上の `w0-shots/`)。

## W2 に残すこと (試作ではしていない)

- 行の項目と状態の API と系統の表は、W1 のバックエンドの形に合わせる (試作の `kinds.ts`・`rowStatus.ts` の型は置き換える)。`routes.ts` に足した `configAiBackends` は、バックエンドのルートが無いので、API の契約のテストはこのブランチでは落ちる。
- 用途の割り当てのうち、チャットの既定と画像の説明以外は保存しない (画面の中だけ)。
- `UnifiedConfigForm.tsx` の `ToggleRow` の `paddingLeft` (インラインの style) と、`Settings.tsx`・`BenchmarkCard.tsx` のインラインは、まだ残っている。
- `settings.ai.aiEndpoint*` などの使われなくなった文言のキーを消す。e2e の台本と画面の比較 (`scenarios/admin.mjs` の行と、新しい API の模擬)。
- 行の開閉の状態の保存 (今は開くたびに閉じた状態から)。

## 決めてほしい点

1. **行の見せ方。**
   - (a) カードを既定で閉じ、見出しに状態を出す。開くと項目が出る。**(推奨)** 行が 10 を超えても一覧として読め、状態が一目で分かる。
   - (b) 全部の行を開いたまま並べる (今と同じ)。
   - (c) 表 (1 行 1 列) にし、項目は行をクリックしたときの横のパネルに出す。
2. **節の置き場所。**
   - (a) 設定のページの中の独立した節「AI バックエンド」(AI 設定の節の直後)。**(推奨)** 保存のボタンと検査を今の 1 つのフォームのまま使える。
   - (b) 設定の中に別のタブ (ページ) を作る。フォームが分かれるので、保存と検査を分ける必要がある。
3. **用途の割り当ての持ち方。**
   - (a) 新しい設定 `ai_assignments` に行の id で持ち、行の `caption`・`chat_default` は消す。**(推奨)** 用途が 7 つに増えるので、行ごとの印より 1 か所にまとまる。
   - (b) 今の行ごとの印 (`caption`・`chat_default`) を残し、新しい用途だけ印を足す。
4. **公開の API の行のベンチマーク。**
   - (a) 既定で OFF。ON にしたときだけ課金の注意を出す。**(推奨、方針 X のとおり)**
   - (b) 切り替えを出さず、公開の API の行は測らない (今のまま)。
