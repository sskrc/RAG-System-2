# 音声プロジェクトのプレビュー: A.I.VOICE・A.I.VOICE 2・VOICEVOX・AivisSpeech (段 F3、2026-10-24)

方針: [chat-features-2026-10-22.md](../plan/open/chat-features-2026-10-22.md) の F と段 F3。
形の調査: [ai-media-services-and-settings-2026-10-23.md](../research/open/ai-media-services-and-settings-2026-10-23.md) の 6。

## 入ったもの

| 何 | どこ |
| --- | --- |
| 形式ごとのパーサ (純粋な関数、1 ファイルずつ)。`{speaker?, text}[]` を返す | `Viewers/Audio/voiceProject/` の `aiVoiceProject.ts` (`.aieproj`)・`aiVoice2Project.ts` (`.aieprojx`)・`voicevoxProject.ts` (`.vvproj` と `.aisp`)。入口は `index.ts` の `parseVoiceProject` |
| 共通の上限と部品 (`VOICE_PROJECT_LIMITS`・`LineCollector`・`readJson`) | `voiceProject/types.ts` |
| 上限付きの XML の読み (`parseBoundedXml`) | `voiceProject/boundedXml.ts` |
| ファイルを先頭から上限まで読み (`fetchHead`)、パーサに渡すフック | `Viewers/Audio/useVoiceProject.ts` |
| 話者・文の表 (`VoiceProjectPreview`) | `Viewers/Audio/VoiceProjectPreview.tsx`・`.module.css` |
| 配線: 種別 `voiceProject`・`isVoiceProjectFile`・Registry の行・アイコンの規則 (音楽と同じ)・日本語と英語の文言 | `utils/fileExtensions.ts`・`utils/fileUtils.ts`・`Viewers/Registry.tsx`・`fileIconRules.ts`・`locales/*/translation.json` |
| 画面の台本 (`vwa-voice-project`) と、同じ形の最小の見本 | `e2e/scenarios/viewers-a.mjs`・`e2e/samples/vwa/talk.aieprojx` |

## 形式ごとの読み方

- **`.aieproj` (A.I.VOICE):** BOM 付きの XML。根は `ProjectSettings`。文は `<Text>` で、`IsNewLineUsedAsDelimiter` が真 (既定) なら 1 行ずつ。話者は `VoicePreset/PresetName` が空でないときだけ。辞書とプリセットの `PartialPath` はたどらない。
- **`.aieprojx` (A.I.VOICE 2):** JSON。`textblocks[]` の `character` を話者、`text` を文に。`imkana` (暗号化された読み) と `tuning` は読まない・解読しない。
- **`.vvproj` (VOICEVOX)・`.aisp` (AivisSpeech):** JSON。AivisSpeech のエディタは VOICEVOX のフォークで、同じ形で書く。`talk.audioKeys` の順に `talk.audioItems[key].text`。話者は UUID で名前が無いので出さない。`query` (アクセント・調声) は読まない。曲の部分は読まない。`__proto__` のような継承のキーは項目として扱わない。
- 見本 (`sample/` の `sample.aieproj`・`Sample.aieprojx`、git の外) で読んで確かめた: 文 1 つ、`.aieprojx` は話者 `唯世かのん(NV)` が付く。`.vvproj`・`.aisp` の実物は無く、VOICEVOX の公開の形から書いた (**実物で測っていない**)。

## 安全

- 読む大きさは 4 MB まで。それより大きいファイルは、切らずに断る (半分のプロジェクトはプロジェクトではない)。文は 5,000 件、1 文は 5,000 字、話者の名前は 200 字まで。XML の入れ子は 32 段まで (木の深さは自前のスタックで数え、呼び出しの深さを使わない)。
- XML は既存の `xmlLite` で読む。DOCTYPE と内部の宣言は飛ばし、宣言した実体は展開しない (外のファイルの実体も、増える実体も、書かれた文字のまま残る)。何も取りに行かない。
- ファイルの中に書かれたパスは読まない。符号化された値 (`imkana`) は解読しない。
- **音声のデータ:** ここで扱う 4 形式には、音声と分かっているデータが入っていない (見本と公開の情報で確かめた)。なので「入っていればそれを使う」の道は作っていない。入っている形式が分かったら、その形式のパーサが行に音を持たせる。

## 判断

- **`.vvproj` と `.aisp` は 1 つのパーサ。** 形が同じなので 2 つに分けると同じ関数が 2 つになる。アプリの名前だけを引数で渡す。
- **拡張子の競合は無い。** 4 つとも他の種別・ROM・サムネイルの表に無い (`ROM_SYSTEMS` も確かめた)。`.ccs`・`.ccst` (CeVIO) は F4。

## 試験

- `voiceProject.test.ts` 12 件: 見本と同じ形の最小のファイルで 4 形式、BOM、行の区切り、実体と `PartialPath` を読まないこと、`imkana` を読まないこと、継承のキー、上限 (大きさ・深さ・件数・文字数)、形の違うファイルを断ること。
- `registry.test` の拡張子の重複の検査、`translationKeys` (en と ja の同期)、`tokens` を含む `FileExplorer`・`locales`・`utils`・`theme` の vitest、`tsc`、ESLint が通る。
- `e2e/screens.mjs` の `vwa-voice-project` で表を撮り、見た (話者・文・件数)。前後の比較は新しい場面なので無い。
- **読み上げは未接続。** 表の「読み上げ」は F2 の `AudioPlayer` ができてから付ける。
