# SVGA player (vendored, patched)

`svga.min.js` is `build/svga.min.js` of `svgaplayerweb` 2.3.2 (Apache-2.0, `LICENSE` here) with two edits, so that it
runs under the page's CSP (`script-src 'self' 'wasm-unsafe-eval'`, no `unsafe-eval`):

1. protobufjs's `inquire` called `eval("quire".replace(/^/,"re"))(moduleName)` while the library loaded (4 CSP
   violations in the console); that expression is now `null`, which is what `inquire` returned when the lookup failed.
2. `Parser#loadViaWorker` takes an object `{ ver, movie, images }` (already decoded) in place of a URL and gives it
   to the `VideoEntity` without going through the library's own loader. That loader decodes protobuf with protobufjs
   codegen (`new Function`), which the CSP refuses; the viewer decodes the file itself
   (`src/components/FileExplorer/Viewers/Specialized/animScore/svgaDecode.ts`).

The page loads it as a classic script (`<script src="/libs/svga/svga.min.js">`, which sets `window.SVGA`): there
`this` is the window, so webpack's `new Function("return this")` fallback is not reached either.
The npm dependency `svgaplayerweb` is not in `package.json` (nothing imports it: the page loads this copy). Refresh: fetch the
package's `build/svga.min.js` (`npm pack svgaplayerweb@<version>` in a scratch directory) and redo the two replacements (each matches exactly once).
