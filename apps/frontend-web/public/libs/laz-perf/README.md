# laz-perf WASM (vendored)

`laz-perf.wasm` is copied from `node_modules/laz-perf/lib/web/` (0.0.7, Apache-2.0). The npm package ships no licence file;
`LICENSE` here is `COPYING` of github.com/hobuinc/laz-perf. The bundled loader looks for the wasm next to the script, which is
wrong once Vite has bundled it, so hand it the path: `const lp = await createLazPerf({ locateFile: () => '/libs/laz-perf/laz-perf.wasm' });`
