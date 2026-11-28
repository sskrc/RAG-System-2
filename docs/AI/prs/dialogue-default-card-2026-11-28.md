# 対話モード (Haru-4B) の既定のカードを人物の説明にした (2026-11-28)

Issue #17「対話モード (Haru-4B) の既定のカードが薄く、返事が的外れ・沈黙になる」への対応。調べは Issue の本文にある (haru-server に機械音声を流した比べ)。

## 裏を取ったこと

Issue の主張は正しい。上流の haru (`haru/assets/card_templates.json` の `ja`) は、カードを次の形で組む。

```
あなたは以下の人物として、相手と音声で会話します。
【あなたの人物設定】
<persona>
…
【関係性】
<relationship>
【状況】
<situation>
```

今までの既定の人格「あなたは親しみやすく、聞き上手な話し相手です。…短く自然な言葉で答えます。」は、「人物設定」の見出しの下に指示を置いていた。年齢・趣味・話し方といった話の材料が無い。上流のお手本カード (`haru/assets/cards/ja.json`) は、人物の事実、話し方、話の進め方の順に書いている。

## 変えたこと

既定値を、上流のお手本と同じ形の人物の説明に替えた。

| 設定 | 前 | 後 |
| --- | --- | --- |
| `AI_CHAT_DIALOGUE_PERSONA` | あなたは親しみやすく、聞き上手な話し相手です。… | 20歳の大学2年生。明るく好奇心旺盛で、カフェ巡りと音楽が好き。最近は料理にも凝っている。普段はフランクで親しみやすく、友達とは冗談も言い合う。相手の話をよく聞き、気になったことはすぐ質問する。自分の体験や意見も積極的に話し、話題が途切れたら自分から新しい話題を振る。 |
| `AI_CHAT_DIALOGUE_RELATIONSHIP` | 友人 | 相手とは仲の良い友達。 |
| `AI_CHAT_DIALOGUE_SITUATION` | 気軽な雑談 | 電話で気軽に雑談している。話題は決めず、お互いに質問や相槌、ツッコミを交えながら自然に会話を続ける。 |

- Issue の案から変えた点は 3 つ。
  - 関係に名前 (ハル) を書かない。名前は別の設定で、変えると食い違うため。
  - 場面は「放課後」でなく「電話で」にした。通話の画面で使うため。
  - 「最初に自己紹介をしてから始める」(上流) は入れない。RAG-System は `speak_first: false` で始めるので、モデルからは話し出さない。
- 「短く」の言葉は入れていない。
- 置いた場所: `core/src/settings.rs` (既定値)、`setup/host/10-settings.sh` (表)、`docs/settings-reference.toml` (`async-setup.sh settings --toml` で作り直した)、`settings.generated.ts` (試験で作り直した)。
  - `settings-reference.toml` は前から表とずれていた (`AI_CHAT_CODE_SANDBOX`・`AI_CHAT_BROWSER`・`AI_CHAT_SANDBOX_CONCURRENT` の説明)。作り直したので、それも直った。
- 設定画面の人格の欄の下に「人物の説明を書く。指示は書かない」の説明 (`settings.chat.dialogue.personaHint`) を足した。表の説明にも同じことを書いた。

## 確かめ方

- `cargo test -p rag-core --lib settings`: 17 件通る。
- 画面: `tsc -p tsconfig.app.json --noEmit` と eslint は通る。`vitest run src/components/Config/ChatSettings`: 16 件通る。
- **新しい既定のカードそのものは、haru-server で比べていない。** Issue が比べたのは上流のお手本カードで、今回の文言はそれと同じ形 (人物の事実→話し方→話の進め方) にそろえた。耳での確認は dev の通話で行う。

## 既存の設置

保存された設定 (`system_config.db` の `settings` 表) と `backend.env` に前の既定値が残っていると、新しい既定は効かない。
dev の扱いは下に書く。
