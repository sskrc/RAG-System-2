# 最終の整理: 済んだ plan・research を done へ、残りを plan に (2026-11-15)

利用者の指示: 「このチャットで行うべきことはすべて行った。残ったものは plan に残せ。すでに実行した plan や research はすべて done に移動せよ。」文書だけの変更 (コードは変えていない)。`plan/open/` と `research/open/` の全 21 ファイルを 1 つずつ仕分けた。

## done へ移した (全部済んだ)

| 文書 | 根拠 |
| --- | --- |
| plan `fm-compat-preview-2026-11-15.md` | 進捗表の F14a (`ad6c626f`)・F14b (`0fe6a0de`)・F14c (`043440a8`) が全部 ✅ |
| research `fm-compat-preview-2026-11-15.md` | 上の 3 段で調査から出た修正が全部入った。対象外にした `.mub`・FMP7・MNDRV は事実として残る |
| plan `fm-chip-core-choice-2026-11-15.md` | 核の選び ✅・F2e-3 の実装 `0fe6122f` を ✅ に直した (表は「コミット待ち」のまま古かった)。残る聴き取りと LFO 使用率は remaining の F13 に移した (この文書専用の `-remaining` は作らず、F13 の 1 行に統合) |
| research `fm-chip-cores-2026-11-15.md` | 比較から出た選びと実装 (`0fe6122f`) が入った。聴き取りは F13 |
| research `ai-router-split-coupling-2026-11-02.md` | 測った分け方 (D2) が 2026-11-07 に済んだ |

## 分けた (済んだ分は元の名前で done、残りは `-remaining-2026-11-15` で open)

| 元 | done | open |
| --- | --- | --- |
| plan `fm-music-viewer-2026-11-14.md` | 元の名前 (F0・F1・F2a〜F2d・F2e-1・F2e-3・F3・F4・F6・F7・F12 の PMD の分・F14 が ✅。コードのコメントが §3 などでこの名前を指す。残りの行は「→ remaining」とし、行は消していない) | `fm-music-viewer-remaining-2026-11-15.md` (F2e-2・F5・F8・F9・F10・F11 の音色ファイル・F12 のサーバー側・F13・細かい残り・利用者にしかできないこと) |
| plan `architecture-review-leftovers-2026-10-30.md` | 元の名前 (AR-107 以外の 13 項目) | `architecture-review-leftovers-remaining-2026-11-15.md` (AR-107 の使われない pub) |
| research `architecture-review-remaining-2026-10-26.md` | 元の名前 | research `architecture-review-remaining-2026-11-15.md` (AR-107) |

分けたあと、`done/` に動いた文書へ向く相対リンクを全部直した (`prs/` の記録の中の相対リンクを含む。`prs/` の本文は変えていない)。

## 新しく置いた plan

- `fm-music-viewer-remaining-2026-11-15.md`: FM 音源の残り。**決め**に「libvgm は使わない・自前 (道 c)」と止まっている理由 (libvgm に LICENSE が無く接着の約 12,350 行にも許諾の表示が無い) を書いた。F2e-2 (子の写し `~/fm-f2e2` の調査: PPZ8 は欠けていない・PPS・P86・外部音色が欠けている・鳴らす実装は作らず止まった)・F8 (写し `~/fm-f8` に実装があり未コミット・`.gbs` は `.gb` と衝突しない)・F9・F10・F11・F12・F13・細かい残り 9 件 (M1〜M9)・利用者にしかできないこと。
- `cleanup-and-dev-redeploy-leftovers-2026-11-15.md`: 実画面で見られなかったもの・`variant`・`benchmarks/`・dev のバックエンドの作り直し 4 件・本物の作業ツリーの 2 件・利用者の作業 (秘密 `UI_KIT_ASSETS_TOKEN` を消す)。
- 上の `architecture-review-leftovers-remaining-2026-11-15.md`。

## 取り込まなかったもの (指示どおり)

子の写し `~/fm-f5` (`a8cf8743`: 文書だけ)・`~/fm-f8`・`~/fm-f2e2` (未コミットの作業) は取り込んでいない。plan の行に事実と状態だけを書いた。

## open に残したもの

| 文書 | 理由 |
| --- | --- |
| plan `ai-router-remaining-2026-11-02.md` | C3・C5 の実機・持ち越しの判断が未 |
| plan `ai-router-switch-remaining-2026-11-07.md` | CI の確認 (秘密と課金)・`wav.rs` の写しが未 |
| plan `ai-router-security-fixes-remaining-2026-11-02.md` | 関門-1〜4・MCP の uid ほかが未 (状態欄が空) |
| plan `chat-features-remaining-2026-10-24.md` | 段 Z の実機の確認が未 |
| plan `chat-ask-user-remaining-2026-10-29.md` | R1・R2 の実機の確認が未 |
| plan `yue2-music-backends-2026-10-29.md` | B0 (別の PC)・B11 (本物の確認) が未 |
| research `ai-chat-dev-s4-findings-remaining-2026-11-14.md` | ai-chat の側の修正を待ち、dev で確かめ直してから done |
| research `ai-router-security-review-remaining-2026-11-02.md` | 確かめていない範囲が残る (上の security-fixes-remaining と対) |
| research `dead-pub-items-2026-10-30.md` | 17 件の判断待ち |
| research `security-leftovers-remaining-2026-10-31.md` | 42 の最後の点検・45・46・47 の残りの事実が残る |
| research `yue2-capabilities-2026-10-29.md` | 方針の B0・B11 が未 |
| research `fm-music-viewer-2026-11-14.md` | F5・F8・F9・F10・F11 の事実がまだ要る (一部だけ済んだ調査だが、事実の文書なので分けずに open に残した) |
| research `lfm3-on-linux-2026-10-28.md` | **触っていない**: 本物の作業ツリーで利用者が `done/` への移動をステージ済み。この写しは HEAD なので open にある。親が取り込むときに、利用者のステージを優先する |

## 触っていないもの

`docs/native-stack-distribution.md` と `docs/ai-service-lifecycle.json` (本物の作業ツリーでステージされた削除)。この写しでは `check-doc-links.py` が `docs/native-stack-distribution.md` の `../native-stack.manifest.json` の 1 件だけ落ちる (利用者の削除がコミットされれば消える)。

## 検証

- `scripts/check-doc-links.py`: 712 ファイル・壊れたリンク 1 件 (上の `native-stack-distribution.md` だけ。この整理の前からある)。
- `scripts/check-code-doc-refs.py`: OK (コードのコメントが名指す文書は全部あり、名指す節・番号 (F1・F12 など) も done の文書に残っている)。
