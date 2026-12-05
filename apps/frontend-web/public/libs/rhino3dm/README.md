# rhino3dm WASM (vendored)

`rhino3dm.module.min.js` and `rhino3dm.wasm` are copied from `node_modules/rhino3dm/` (8.35.0, MIT). The npm package ships no
LICENSE file; `LICENSE` here is the one in github.com/mcneel/rhino3dm. The module finds the wasm next to itself (`import.meta.url`):
`const { default: rhino3dm } = await import(/* @vite-ignore */ '/libs/rhino3dm/rhino3dm.module.min.js'); const rhino = await rhino3dm();`
The emscripten/embind glue builds functions with `new Function`: run it in a worker served under its own policy with `'unsafe-eval'`
(like the STEP worker in `deploy/content-security-policies.env`), never under the page's `script-src 'self'`.
