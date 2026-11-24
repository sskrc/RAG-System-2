# FM 音源ビューア F13: 自動でできる検証と M2 (2026-11-20)

方針: [fm-music-viewer-remaining-2026-11-15.md](../plan/done/fm-music-viewer-remaining-2026-11-15.md) の「F13 の中身」と M2。写し `~/fm-f11` で実施 (HEAD `99277aaf` 以降、F10 Furnace 取り込み済み)。
**耳では聞いていない。Release は作っていない・上げていない。遅い機械の MDX・LFO の使用率も対象外。**

## 束の作り直し

`scripts/fm-audio/build.sh` で全エンジンを docker の emsdk で作り直した (束 52 ファイル。`ymfm-probe` `pmd` `fmp` `kss` `mdx` `syx` `muc` `gme` `vgm` `furnace`)。`OK fm-audio`。写しの `public/libs/fm-audio` と `apps/fm-audio/sources` は git の外。

## 結果

| 項目 | 道具 | 結果 |
| --- | --- | --- |
| 本番の CSP の下 | `scripts/fm-audio/csp-engines-probe.mjs` (**新規**。`FM_ENGINES` の表と `FmPlayer` を Vite の本番ビルドで作り、`deploy/content-security-policies.env` の方針を全応答に付けて配り、`localhost` で headless Chrome から) | 27 項目。pmd・fmp・kss・kss-mbm・mdx・syx-dx7・syx-tx81z・muc・furnace(fur・dmf)・gme・vgm の Worker が WASM を読んで `ready` (周波数も出る)・曲を読む 7 行 (pmd・fmp・kss・mdx・furnace・gme・vgm) が AudioWorklet で鳴って時計が進む (vgm の試験曲は 1.6 秒で終わるので `ended` も可とした)・Worklet の読み込み・方針の違反 0。`csp-probe.mjs` (`ymfm-probe`・Caddy・対照) 13 項目も通る |
| ゴールデン・壊したファイル | `python3 -m unittest discover -s scripts/tests -p "test_fm_*.py"` (各エンジンの Node のゴールデン・fuzz・番人を含む) | 400 件。1 件落ちて直した (下)。飛ばされた 10 件は `chip-compare` の道具 (gcc/g++ と上流の固定) が無い分で、通ったのではない |
| 実ブラウザの画面 | `source-probe.mjs` (secure と plain)・`viewer-probe.mjs`・`player-probe.mjs` | `viewer-probe` 160/160・`player-probe` 76/76・`source-probe` secure 149 項目と plain の全節 (最後の 15 分でタイムアウト 124 になった `step`・`share` は別に流して secure・plain とも 21/21)。落ちた 2 件は期待の間違い (下) |
| 番人 ①〜⑤ | `fm_audio.py check`・`notices --check`・`test_fm_audio*.py` | 通る |
| 束 | `assets-dist.py pack` → 展開 → `fm_audio.py check --bundle --sources` | `fm-audio.tar.gz` 1.7 MB・`fm-audio-sources.tar.gz` 95 MB。展開した 2 つの木で `OK fm-audio`。マニフェストは写しの外の複製を使い、リポジトリのものは書き換えていない |
| サイドバーの曲名 (F12 のタグ) | Rust `rag-core` `song_text` | 27 件。**画面 (dev のサイドバー) での表示は見ていない** (`source-probe` は API を模擬するので、サーバーのタグを返さない) |

## 直したもの

- **M2 (二重クリックで開かない)**: 同じページで 1 つ目の `.mdx` を閉じて 2 つ目を二重クリックすると、時々開かない。**再現できた** (3 本の `.mdx` を 8 周: 3 回の実行とも 2〜3 件落ちる)。落ちた回は行が選ばれるだけ (情報パネルが出る) でプレビューは出ない。クリックのイベントの時刻を記録すると、落ちた回は 1 回目と 2 回目の間が 317 ms・322 ms で、通った回は 111〜170 ms。`FileList.tsx` の `handleFileTap` は同じ行への 2 回のクリックが `DOUBLE_TAP_DELAY` (300 ms) 以内のとき開く。**原因は e2e の `dblclick`**: CDP の 6 回の往復を 1 つずつ待つので、プレビューを閉じた直後に描画側が詰まると間が 300 ms を超えた (詰まる理由までは調べていない)。ブラウザの時刻の付いたイベントで見るアプリの判定は、実機のマウスのように近いうちに来る 2 回のクリックでは通常どおり動く。**直し**: `apps/frontend-web/e2e/lib.mjs` の `dblclick` が 5 つのイベントを待たずに続けて送る。同じページでの連続 (3 本 × 8 周 = 24 回) が secure と plain とも通る。「曲ごとに別のページで開く」回避は MDX の節から外した (`source-probe` の節 `mdx` は同じページ)・新しい節 `cycle` (3 本 × 3 周) を足した。`.syx` の節の「ページを作り直す」は、状態が曲をまたいで残る別の期待に結びついているので残した。
- **`test_fm_audio_muc` の `test_the_bundle_check_passes_for_it`**: 全エンジンの束に対して `check muc` を流すと、束の通知 (全エンジンのもの) を `muc` だけの通知と比べて落ちた。束が 1 エンジンだけのときだけ `check muc`、全部のときは全体の `check` にした。
- **`source-probe` の期待の間違い 2 件** (一度も通っていなかった節): GME の NSFE に「Author」を求めていたが、試験の NSFE には `auth` の欄が無い。`.fur` のテキストに「読めませんでした」を求めていたが、`.fur` は共有の拡張子で sniff が通らないとテキストとして開くのが正しい。新しい節 `vgm`・`furnace` (VGM・GYM・S98・Furnace の `.fur` `.dmf` がビューアで開く) も足した。

## 見られなかったこと・注意

- **アプリ全体の本番ビルドを CSP の下で開くことはできなかった**: `vite build` がこの機械の 6〜8 GB の枠で OOM (137) か 1,700 秒で時間切れになった。代わりに、アプリ自身の `FM_ENGINES`・`FmPlayer`・Worker・Worklet の本番ビルドだけを小さなページで作って確かめた (`csp-engines-probe.mjs`)。アプリ全体を同じ方針で配ったときの、ビューア以外のところは見ていない。
- `.syx` の鍵盤の音 (Worklet 経由) は、`source-probe` の節 `syx` が見るのは Worker の PCM のピークまで。`csp-engines-probe` は syx で Worker の起動までを見て、Worklet で鳴らすのは曲を読む行 (上) だけ。`voice-*` 行は engine が無い。`muc` は曲の読み込みの前の Worker の起動までで、コンパイルとシーケンサはページの側で動く (Worker に曲は渡さない)。
- 耳は F13 の利用者の分。`chip-compare` の 10 件は道具を作っていないので未実行。
- Release に要るもの: `assets-dist.py pack` のタグ付けと `upload` (利用者の許可が要る)。マニフェストの `release_tag`・sha256 はそのとき書く。
