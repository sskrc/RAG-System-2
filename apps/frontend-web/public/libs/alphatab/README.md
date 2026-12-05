# alphaTab runtime (vendored)

Copied from `node_modules/@coderline/alphatab/dist/` (1.9.0, MPL-2.0; the Sonivox soundfont is Apache-2.0, Bravura is OFL):
the four `*.min.mjs` files, `font/Bravura.woff2|woff` and `soundfont/sonivox.sf3`. `LICENSE` is alphaTab's own.
Load with `import(/* @vite-ignore */ '/libs/alphatab/alphaTab.min.mjs')`: the worker and the audio worklet are then found next to it
(`new Worker(new URL('./alphaTab.worker.min.mjs', import.meta.url))`), so the page's `script-src 'self'` and `worker-src` are enough.
Set `core.fontDirectory = '/libs/alphatab/font/'` and `player.soundFont = '/libs/alphatab/soundfont/sonivox.sf3'`.
