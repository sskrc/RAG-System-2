# `.gb` を GenBank と Game Boy ROM で振り分ける (2026-09-25)

調査: `specialized-format-gaps-2026-09-25.md` (「拡張子の衝突」の `gb`)

## 何が壊れていたか

`43c1d5e` (配列ビューア) で `bioSequence` 行に `gb` を入れ、レジストリの `sequence` が `.gb` を取った。
`FullPreviewOverlay` はレジストリを最優先に引き、エミュレータ (`isRomFile` → `ROM_SYSTEMS`) はその後なので、
**Game Boy の `.gb` ROM が配列ビューアに行き、「FASTA / FASTQ / GenBank ではない」と出ていた**。
`ROM_SYSTEMS` は拡張子表の外にあるので、`registry.test.ts` の重複スナップショットも `fileExtensions.test.ts` も気づけない。
実機 (dev の画面) で `ecoli.gb` の見出しにゲームパッドのアイコンが出ていたことから見つけた。

## 変えたもの

- `Specialized/GbDispatchPreview.tsx` (新規): `.gb` を 1 回だけ取得し、`sequence/gbSniff.ts` の `looksLikeGameBoyRom`
  (0x104 の Nintendo ロゴ、または先頭 4 KiB に NUL) で判定。ROM → `EmulatorFrame`、テキスト → `SequencePreview` に
  取得済みのバイト列 (`initialBytes`) を渡す (二重取得しない)
- `Viewers/Common/EmulatorFrame.tsx` (新規): オーバーレイに 2 か所書かれていた EmulatorJS の `<iframe>` を 1 つにし、
  オーバーレイとディスパッチャの両方から使う
- `Common/fileUrls.ts` に `buildNamedContentUrl` (ファイル名付きの取得 URL。共有リンクでは通常の取得 URL)。
  オーバーレイが ROM に渡していたものと同じ形
- `Registry.tsx`: `gb-dispatch` を追加、`sequence` は `.gb` を宣言しない (重複は作らない)
- `SequencePreview` に任意の `initialBytes`

## 検証

- vitest 56 ファイル / 862 件、`tsc` 0 件、変更ファイルの eslint 0 件
- 追加テスト: `registry.test.ts` (`.gb` → gb-dispatch、`.gbk` → sequence、`.gbc` はレジストリに無い)、
  `gbSniff.test.ts` 4 件 (ロゴ付きカートリッジ / ヘッダ破損のバイナリ / GenBank フィクスチャ / 空ファイル)
- 実機の画面 (dev の Vite を headless Chrome で開き、`/api/*` は CDP で全部ローカルの模擬応答にした。サーバーには
  書き込みも一覧取得もしていない): `puc19.gb` → 配列ビューア、合成カートリッジ `cart.gb` → `/emulator.html?rom=…/cart.gb&system=gambatte`
  で、変更していない `.gbc` と同じ URL の形・sandbox 属性になることを確認

## 残り

- ファイル一覧のアイコンは拡張子だけで決まるので、GenBank の `.gb` にもゲームパッドのアイコンが付く (中身を見ないと直せない)
