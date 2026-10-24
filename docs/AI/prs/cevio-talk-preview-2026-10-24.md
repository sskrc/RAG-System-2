# CeVIO のトークのプレビュー (段 F4、2026-10-24)

方針: [chat-features-2026-10-22.md](../plan/done/chat-features-2026-10-22.md) の F と段 F4。F3 の部品 ([voice-project-preview-2026-10-24.md](voice-project-preview-2026-10-24.md)) の上に載せた。

## 入ったもの

| 何 | どこ |
| --- | --- |
| CeVIO のトークを読むパーサ。`Category="TextVocal"` の `Unit` の `Text` を文に、`CastId` を話者に。木は自前のスタックで歩く | `Viewers/Audio/voiceProject/cevioProject.ts` |
| `.ccs` がトークかソングかを、頭 (先頭 64 KiB) の印で決める `looksLikeCevioTalk`: トークの `Unit` があり、歌の `Unit` (`Category="SingerSong"`) が無い | 同上 |
| 種別 `cevioTalk` (`ccs`・`ccst`)。Registry の行を `vocaloid` の前に置き、`.ccs` だけ頭を見る (`sniff.extensions`)。`.ccst` は見ずに取る | `utils/fileExtensions.ts`・`fileUtils.ts`・`Viewers/Registry.tsx`・`fileIconRules.ts` |
| 試験: 拡張子の重複の表に `ccs: cevioTalk > vocaloid`、`chooseViewer` の振り分け、パーサと印 | `registry.test.ts`・`voiceProject.test.ts` |

## 判断

- **同じ `.ccs` を 2 つのビューアが取る。** 頭の印で、トークだけのファイルをトークの表に、それ以外 (ソング・両方入り・トークの `Unit` が頭の外) を今までのソングのビューアに送る。ソングが入っていれば、ノートが見られるソングのほうが得なので、両方入りはソング。
- **バックエンドの `SharedExt` は使わない。** `.ccs`・`.ccst` は `media_types.rs` の `FORMATS` に行が無く (変換もサムネイルも無い)、バックエンドが見分ける用が無い。見分けるのはフロントの `sniff` だけ。
- **符号化された値は解読しない。** `Metadata` (調声、符号化された値) は読まない。`OuterAudio` の `FilePath` (プロジェクトの外のファイル) はたどらない。
- **音声のデータ:** CeVIO のトーク・ソングの形式に、音声のデータが入っている例は見つからなかった (LibSasara・見本の調査)。入っていないので、鳴らすのは F2 の読み上げ (Kokoro の声) だけ。

## 実物で測っていないこと

- **CeVIO の実物のファイルがリポジトリの外にも無い** (`sample/` は A.I.VOICE の 2 つだけ)。パーサの形 (`Unit` の `Category`・`Text`・`CastId`) と、見分ける印は、LibSasara の公開の説明から決めた。試験の XML はその説明の形で作った最小のもの。
- `CastId` が人の読める名前か (キャストの ID の文字列か) は未確認。今は書かれたまま話者に出す。
- 頭の 64 KiB に `Category="TextVocal"` が入るかは、実物の並びによる。入らない大きなファイルは、ソングのビューアで開く。実物が手に入ったら、印の位置を測り、必要なら見分けを頭だけでなくファイル全体を読む形にする。

## 試験

- `voiceProject.test.ts` に CeVIO の 3 件 (`.ccs`・`.ccst` の文と話者、音声の道を読まない・`Metadata` を読まないこと、印、XML でないものを断ること)。`registry.test.ts` に `.ccs` の振り分け (トーク・ソング・両方・`.ccst`)。
- `FileExplorer`・`utils`・`locales` の vitest、`tsc`、ESLint が通る (`kicadPcbLayers` の時間の試験は負荷で揺れる既知のもので、単独では通る)。
