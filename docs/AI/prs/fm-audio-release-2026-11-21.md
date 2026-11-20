# FM 音源の束の最初の Release (2026-11-21)

方針: `fm-music-viewer-remaining-2026-11-15.md` の Release の行。利用者が 2026-11-21 に許可した。

## 変えたこと

- 写し `~/fm-f11` (取り込み済みの `b6014db4` の木) の束 `apps/frontend-web/public/libs/fm-audio` (エンジン 10: fmp・furnace・gme・kss・mdx・muc・pmd・syx・vgm・ymfm-probe) とソースの束 `apps/fm-audio/sources` を `assets-dist.py pack --tag fm-audio-20261121` で固め、`upload` で sskrc/RAG-System-2 の Release `fm-audio-20261121` に上げた (`fm-audio.tar.gz` 1.7 MB・`fm-audio-sources.tar.gz` 95 MB)。
- manifest を `apps/fm-audio/` からリポジトリ直下の `fm-audio-assets.manifest.json` へ移した (セットアップが取る)。
- `setup/lib/assets.sh`: `INSTALL_FRONTEND=false` の node は fm-audio も取らない。
- `scripts/tests/test_assets_dist.py`: 直下の manifest の一覧に足した。CI の画面の段で `ensure` する。
- 文書: `docs/assets-distribution.md` の表・`docs/fm-audio.md` の Release の節。

## 確かめたこと

- 空のディレクトリへ `ensure` した束が、写しの束と同じ (違いは展開の印 `.bundle-sha256` だけ)。
- 作業ツリーに `ensure` した後で `test_fm_audio` (束とソースの検めを含む) と `test_assets_dist` の 112 件が通る。それまで作業ツリーの束は vgm・furnace の無い古い写しで、束の検めが落ちていた。
- `asset_manifests` が直下の 3 つを返し、`INSTALL_FRONTEND=false` では ai-router だけを返す。

## 確かめていないこと・残り

- `fm-audio.md` の手順 3 (取ったソースの束から `build.sh` を流し直して `bundle.json` が同じになる) は流していない。
- M6 (mdxmini の tarball の `ym2151.c`) と M8 (`kmz80` の PDS の文言) は「配る前に見直す」のまま上げた。Release は private のリポジトリのもの。
- ソースの提供の道 (GPL の furnace・mdxmini・ym2414-lle) は決めていない。リポジトリが private なので、公開の demo の訪問者は Release のソースの束を取れない。
