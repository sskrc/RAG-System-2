# 専門分野ビューア 8 つを実機の画面で開いた (2026-09-25)

`specialized-viewers-2026-09-25.md` の「実機の画面ではまだ開いていない」の続き。

## 方法

dev (`http://100.89.33.65:28080`) の Vite が配るアプリを headless Chrome で開き、`/api/*` は CDP の
`Fetch.requestPaused` で**全部ローカルの模擬応答**にした (偽のフォルダ一覧 + スクラッチの実データ)。GET 以外は失敗させる。
共有の dev にファイルを置くことと、実際のファイル一覧を読むことは許可されなかったため (他のセッションと利用者の
データがある)。アプリのコード (レジストリ → `FullPreviewOverlay` → lazy チャンク → ビューア) は本物のまま通る。

## 結果

一覧からダブルクリックで開き、12 ファイルすべてでビューアが立ち上がり、例外 0・GET 以外の要求 0:
`swerv1.vcd` (14 MB) / `1AON.pdb` (58,870 原子) / `caffeine.sdf` / Microsoft 形式の `.pdb` (告知) /
`ecoli.gb` (11.7 MB) / `reads.fastq` / `HorseHead.fits` / `mni152.nii.gz` / `amp.s2p` / `sip.pcapng` /
`psg.edf` (途中で切れたファイル、告知付き) / フォントの `.bdf` (告知)。

見つけたもの:

- `.gb` が Game Boy ROM と衝突していた → `gb-genbank-rom-dispatch-2026-09-25.md` で修正
- EDF ビューアはエラー表示中も「波形 / ヘッダー」のタブを出していた (押しても何も無い) → エラー中はタブを出さない
  (分子ビューアと同じ扱い)。フォントの `.bdf` を開いてタブが 0 個になることを確認
