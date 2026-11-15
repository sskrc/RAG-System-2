# ui-kit の解体 U4e: 資産から ui-kit を消す (2026-11-15)

方針は AI-Router の `ui-kit-dissolution-2026-11-14.md` の U4e。U4c・U4d の続きは [ui-kit-return-u4c-u4d-2026-11-15.md](ui-kit-return-u4c-u4d-2026-11-15.md)。
`@sskrc/ui-kit` を読むものが無くなったので、それを取る道を全部消した。

## 消したもの

- `ui-kit-assets.manifest.json` (`git rm`)。`vendor/ui-kit/` は `.gitignore` の `/vendor/` の中で追跡外 (手元の写しは消していない)。
- 直下の `package.json` の `pnpm.overrides` の `@sskrc/ui-kit` の行と、`pnpm-lock.yaml` の同じ行 (ほかの版は上げていない)。
- `.github/workflows/ci.yml`: ui-kit の `ensure` の行と `UI_KIT_TOKEN` の env、冒頭の注。
- `scripts/vendor-packages.py`: 表と docstring の ui-kit。**表が空でも止まらない形**にした (`no manifest at the root has a package's tarball` の検査を外した。ai-chat の U2z と同じ)。製品の表は `ai-router-assets.manifest.json` (1 パッケージ) と `ai-chat-assets.manifest.json` (3 パッケージ) の 2 つ。
- `scripts/tests/test_vendor_packages.py`: ui-kit を例にしていた場面を chat-types・chat-ui に差し替え、「表は 4 つのパッケージ」に直した。空の表は止まらない試験に変えた。
- `scripts/assets-dist.py` の docstring、`scripts/tests/test_assets_dist.py` の `PRODUCTS` の ui-kit の行 (直下の manifest は web-assets と製品の 2 つの計 3 つ)。
- `setup/lib/assets.sh` の注。manifest の列挙は `*.manifest.json` の glob なので、ファイルを消せば足りる。`ASSET_MANIFESTS` に ui-kit の名前は無かった。
- 文書: `docs/architecture.md` (28・100 行)・`docs/setup.md`・`docs/assets-distribution.md`・`docs/ai-features.md`。ついでに実際の manifest と食い違っていた版 (チャット v0.1.0 → v0.2.0、AI-Router v0.3.0 → v0.4.0) も合わせた。
- `apps/ui-kit/` は追跡されていない (clone には無い。本物の作業ツリーの手元の残りは触っていない)。
- U4c が持ち込んだ、このリポジトリに無い文書 `ui-kit-container-v0.2.0-2026-11-12.md` (ui-kit のリポジトリのもの) を指すコメント 4 か所 (`check-code-doc-refs.py` が落ちていた) を、ファイル名を書かず「ui-kit のリポジトリにあった設計。解体した」の事実だけに書き換えた。

## 検証

`vendor-packages.py check` は OK。`assets-dist.py ensure` は残る 2 つの manifest で通る。`python3 -I -m unittest discover -s scripts/tests` は 285 件 OK (skipped 28)。`check-code-doc-refs.py` OK。`check-doc-links.py` の落ち 1 件 (`docs/native-stack-distribution.md` の `../native-stack.manifest.json`) はこの変更の前からあり、別の作業 (そのファイルの削除) の途中のもの。`pnpm install --frozen-lockfile`・`tsc -b` は通る (誤り 0)。`eslint .` は誤り 0 (警告 103 は基準線の `any`)。**`vite build` は見られなかった**: 写しの cgroup (`HEAVY_MEM=6G` が上限) で、`--max-old-space-size=5120` でも 3584 でも OOM で落ちた (3 回。U4d は同じ 5120 で通っていたので、この変更で増えたのではなく、並走の負荷との兼ね合い。出力に chat-ui と mermaid の frame が入ることは未確認)。

## 別のコミット: ESLint の例外の範囲を狭める

U4c/U4d のレビューの指摘 2 件。`eslint.config.js` で、(1) `src/shortcuts/**` を丸ごと除いていたため、2 つ目のブロックが除いた `appShortcuts.ts` はどちらにも当たらず `no-restricted-syntax` が無かった。(2) keydown の免除が `src/shortcuts/` の全体だった。免除を唯一の `addEventListener('keydown')` を持つ `ShortcutProvider.tsx` だけにした。`eslint --print-config` で `appShortcuts.ts`・`ShortcutHelp.tsx`・`KeyChip.tsx` に 7 つの規則 (keydown の規則を含む)、`ShortcutProvider.tsx` に 6 つ (keydown の規則を除く) が入ることを確かめた。新しく掛かった規則の違反は無かった。

## 利用者の仕事

- **GitHub の秘密 `UI_KIT_ASSETS_TOKEN` を、このリポジトリの Actions の設定から消す** (もう参照する step が無い)。
- Fine-grained PAT に `sskrc/ui-kit` の Contents: read が要らなくなった (U6 のアーカイブの後でよい)。
