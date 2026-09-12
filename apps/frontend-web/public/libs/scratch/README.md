# Scratch editor bundle (vendored)

`gui/` is a standalone build of the official Scratch 3 editor (scratch-gui,
`GUI.createStandaloneRoot`). It is loaded by `editor.html`, which the
`ScratchPreview` viewer embeds as a same-origin iframe and drives over
`postMessage` (load `.sb3`/`.sb2`/`.sb` bytes in, get `.sb3` bytes back for
saving, switch editor/player mode).

`gui/` is **not tracked in git** (about 55MB). It is distributed through
GitHub Releases and fetched by `scripts/web-assets-dist.sh ensure`, which
`async-setup.sh` runs before the source tree is copied into the container
(step "Ensuring web assets"). The release tag and sha256 live in
`web-assets.manifest.json` at the repository root; `gui/.dist-release`
records which tag is currently extracted. To refresh the bundle, replace the
files under `gui/`, then run `pack <tag>`, `upload`, and commit the manifest.

Origin: copied from the reference viewer in `viewer/scratch/gui/` (not tracked).

Trimming applied to keep the repository small:

- `gui/static/assets/` only contains the files referenced by the main bundle
  and by the `ja` tutorial chunk (English tutorial images live in the main
  bundle). Tutorial images for other locales were dropped; the editor is
  mounted with `canChangeLanguage: false` and follows the app's `ja`/`en`
  locale via `?locale=`.
- Everything else (`chunks/`, `libraries/`, `static/blocks-media/`,
  `extension-worker.js`, the micro:bit `.hex`) is copied as is.

`self.SCRATCH_GUI_BASE` must point at `gui/` (with trailing slash) before the
bundle script runs; the bundle uses it as webpack public path and as the base
for `static/` and `extension-worker.js`.

Library sprites/backdrops/sounds added from the editor's library are fetched
from `assets.scratch.mit.edu`, as in upstream Scratch.
