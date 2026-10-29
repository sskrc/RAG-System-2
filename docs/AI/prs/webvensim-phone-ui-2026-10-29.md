# WebVensim のスマホ向けの画面を取り込んだ (2026-10-29)

調査 [webvensim-phone-ui-2026-10-29.md](../research/done/webvensim-phone-ui-2026-10-29.md)、方針 [webvensim-phone-ui-2026-10-29.md](../plan/done/webvensim-phone-ui-2026-10-29.md) の U1〜U2・R1〜R4。
前の取り込みは [webvensim-integration-2026-10-28.md](webvensim-integration-2026-10-28.md)。

## 変えたこと

### WebVensim (sskrc/WebVensim、`a6ac340`、Release `v0.3.0`)

- スマホ向けの画面 (`cbc78ca`) は利用者が master に入れた。取り決めの名は `wv-embed/1` のまま。
- `e2e/embed.spec.ts` に 1 件足した。幅 390px の枠で開くと、次のとおりになる。
  - ツールが横一列になる。
  - 横にはみ出さない。
  - 「…」のメニューにシミュレーション設定があり、共有は無い。
- `docs/EMBEDDING.md` に「枠は箱の大きさのまま渡し、外から縮めない」と書いた。
- `scripts/release-embed.sh v0.3.0` で Release を作った。出す束で契約テスト 2 件が通った。

### RAG-System-2 (このコミット)

- `web-assets.manifest.json`: `webvensim-embed.tar.gz` を `v0.3.0` にした (`pin`)。
- `VensimPreview`: 960×560 より小さい箱で枠を外から縮めるのをやめた。
  - 枠はいつも箱いっぱいで、配置はエディタが自分の窓の大きさで選ぶ。
  - `EDITOR_LAYOUT`・`editorScale`・`.editorFrameScaled`・`.editorFrameFit` を消した。
  - 狭い幅のときの全画面のボタンは残した。
- 画面の台本 `vensim-mobile` を次の 3 つを確かめる形に変えた。
  - 枠の中の窓が箱と同じ大きさ。
  - ツールが横一列。
  - 横にはみ出さない。
- 使わなくなった `frameText` を `e2e/checks/preview.mjs` から消した。
- `docs/frontend-preview.md` の Vensim の行に、スマホ幅での配置を書いた。

## 確かめたこと

- WebVensim: 型検査、`e2e/embed.spec.ts` 2 件。master の `embed.html` を 5 つの大きさの枠で撮り、配置を見た (research の表)。
- RAG-System-2
  - `vensimPreview.test.tsx` と `webvensimEmbed.test.ts` で 7 件。後者は `v0.3.0` の束で版の照合まで流した。
  - eslint・tsc。
  - `src/theme/__tests__/` の 151 件中 1 件だけ落ちる。`styleConventions` の `PersonDetailView.tsx` で、HEAD で既に落ちている。
  - 画面の台本 `vensim` と `vensim-mobile` は、Release の束で通った。スマホの画面写真は目で見た。図は全画面・ツールは下に横一列・プロパティは下から出るシートで、こちらのヘッダの保存も効く。

## 残したこと (上流の仕事)

- 横向きのスマホで、最初から開くシートが図をほぼ隠す。
- マウスの窓で高さが 560px 前後以下だと、縦のツール列が下のパネルに重なる。
  前の縮小でも直っていなかった (research)。
