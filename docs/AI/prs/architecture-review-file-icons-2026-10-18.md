# アイコンを規則の表にし、変換と高解像度化の可否をサーバーの答え 1 つで決めるようにした (段 W6、2026-10-18)

方針: [architecture-review-2026-10-16.md](../plan/open/architecture-review-2026-10-16.md) の段 W6 (AR-82)。前の段: `architecture-review-viewer-extensions-2026-10-18.md`。

ファイルの形式の知識が、種別の表 (`FILE_KIND_EXTENSIONS`) の外にもあった。この段では、次の 3 つを表とサーバーに寄せた。

- **アイコン** (`FileIcon.tsx`)
  - `if` の連鎖で、それぞれが拡張子の一覧を持っていた。
  - アーカイブの一覧は `zip rar tar gz 7z xz ace lzh lha` だった。種別の `archive` の tgz・cab・bz2・tbz2・osz が抜け、どの種別にも無い xz が入っていた。
  - その後に足した種別 (回路・分子・配列・地図・波形・メールなど約 30) は、どれも素のファイルのアイコンに落ちていた。
  - EPS の色の規則は、画像の規則が先に取るので一度も使われなかった。
- **UtaFormatix の形式の絵**: アイコンの表と、変換の画面の出力形式の表に、同じ絵のパスが 2 回書かれていた。
- **変換と高解像度化の可否**
  - 詳細の欄のメニューは、種別で決めていた (動画・音声・画像なら変換、`upscaleableImage` の種別なら高解像度化)。
  - 画面 (ConversionModal・ImageUpscaleModal) は、サーバーの表 (`jobs/capabilities`) をそれぞれ読んでいた。
  - そのためメニューが変換を出しても、画面がその形式を断ることがあった。

## 変えたこと

- **アイコンの規則の表** (`Components/fileIconRules.ts` の `ICON_RULES`)
  - 先に当たったものを使う。行は、拡張子・種別・検査の関数 (ROM の表は種別の外にある) で対象を言い、アイコンと色を持つ。
  - 並びは、言語の色と Office の製品の色 (特定の拡張子) → 種別 → 最後に平文の順にした。
  - 色は鍵 (`IconTint`) で持ち、`FileIcon.tsx` が CSS Modules のクラスに対応させる。対応表は型で全部の鍵を要求する (`satisfies Record<IconTint, string>`)。
  - アーカイブは種別 `archive` と `gzip` で決めるので、抜けていた 5 つも入った。
  - 素のアイコンだった種別に、それぞれのアイコンと色を足した。
    - 回路: CircuitBoard
    - 波形: Activity
    - 分子: Atom
    - 配列: Dna
    - 天文: Telescope
    - パケット: Network
    - 地図: Map
    - メール・予定・連絡先・証明書・リンク・ディスク・字幕・プレイリスト・楽譜
  - EPS は、自分の色で出る。
- **UtaFormatix の形式の絵**: `utaformatixIcon(format)` の 1 つにし、アイコンと変換の画面が使う。
- **変換と高解像度化の可否** は、`jobs/capabilities` の答えで決める。
  - 1 回だけ読み、画面と詳細の欄が同じ答えを使う (`loadJobCapabilities`・`useJobCapabilities`)。
  - 判定は `conversionMediaType` (変換の種類) と `canUpscale` (高解像度化) である。
  - 2 つの画面は、自分で読む effect を消した。
  - 高解像度化の画面は、選んだモデルを派生値にした。選んだものが無ければ既定を使う。
  - 種別 `upscaleableImage` と `isUpscaleableImageFile` を消した (サーバーの `supported_input_extensions` が決める)。

## 確かめたこと

- tsc・eslint・vitest (198 ファイル・1,822 件) が通った。
- 足した試験 (`fileIconRules.test.ts`):
  - 全部の種別の全部の拡張子と、ファイル名で決まるものに、素でないアイコンがある。
  - 特定のものが一般のものより先に当たる (rs・csv・svg・tar.gz・kicad_pcb・md)。
  - 知らない拡張子は素のアイコンになる。
- CSS Modules の番人 (定義したクラスが全部使われ、使うクラスが全部定義されている) が通った。
- 画面の比較 (e2e): エクスプローラの一覧・格子・詳細の欄・変換・高解像度化・UtaFormatix・共有のページ・アーカイブ・Gerber の 18 場面を前の版と比べた。差は、素のアイコンだった `.excalidraw` (Workflow) と `.musicxml` (Music) の 2 つのアイコンだけだった (一覧の行と詳細の欄。13 場面)。
