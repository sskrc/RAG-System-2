# WebVensim のスマホ向けの画面を取り込む (2026-10-29)

事実は [webvensim-phone-ui-2026-10-29.md (research)](../../research/done/webvensim-phone-ui-2026-10-29.md)。実装は [webvensim-phone-ui-2026-10-29.md (prs)](../../prs/webvensim-phone-ui-2026-10-29.md)。

## 方針

- **枠は箱の大きさのまま渡す。外からの縮小はやめる。** 配置はエディタが自分の窓の大きさで選ぶ。
  こちらが WebVensim の切り替えの幅 (768px) を写して持つことはしない。前の取り込みで
  「狭い幅に合わせた画面は上流の仕事」とした仕事を、上流が済ませた。
- 上流の契約テストに、狭い枠でスマホ向けの配置になる 1 件を足す。埋め込む側の前提を上流が守る形にする。
- 上流の版は `v0.3.0`。取り決めの名は `wv-embed/1` のままなので、こちらのホストの取り決めの部分は触らない。
- 全画面のボタン (狭い幅のときだけ出す) は残す。スマホではエディタの面積が増える。

### 採らなかった案

- **こちらで `COMPACT_QUERY` を写し、デスクトップの配置になる大きさだけ縮める。** 上流が幅を変えると黙ってずれる。
  しかも縮めても、デスクトップの配置の重なりは直らない (research の 1300×560 と 800×500)。

## 段

| # | 内容 | 状態 |
| --- | --- | --- |
| U1 | 上流の `e2e/embed.spec.ts` に「幅 390px の枠ではツールが横一列・はみ出さない・「…」に共有が無い」。`docs/EMBEDDING.md` に「枠は箱の大きさで渡し、縮めない」 | ✅ (`a6ac340`) |
| U2 | 上流の master を push し、`v0.3.0` を打って `scripts/release-embed.sh v0.3.0` で Release を作る | ✅ (出す束で契約テスト 2 件) |
| R1 | `VensimPreview` から外の縮小 (`EDITOR_LAYOUT`・`editorScale`・`.editorFrameScaled`) を消し、枠を箱いっぱいにする | ✅ (`vensimPreview.test.tsx` 4 件・eslint・tsc) |
| R2 | `web-assets.manifest.json` を `v0.3.0` に pin → ensure → `webvensimEmbed.test.ts` | ✅ |
| R3 | 画面の台本 `vensim-mobile` を「枠が箱と同じ大きさ・ツールが横一列・はみ出さない」に変える | ✅ (Release の束で `vensim` と一緒に通った) |
| R4 | `docs/frontend-preview.md` の Vensim の行にスマホの配置を書く | ✅ |

R1 は R2 と同じコミットに入れる。`v0.2.1` の束のまま縮小を外すと、スマホでデスクトップの配置が潰れて出る。

## 上流に残すこと (こちらでは直さない)

- 横向きのスマホで、最初から開くシートが図をほぼ隠す。
- マウスの窓で高さが 560px 前後以下だと、縦のツール列が下のパネルに重なる。

→ どちらも上流の `84ed1e8` (`v0.3.1`) で直り、同じ日に取り込んだ ([prs](../../prs/webvensim-phone-ui-2026-10-29.md) の追記)。
