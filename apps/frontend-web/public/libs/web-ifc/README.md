# web-ifc WASM (vendored)

`web-ifc.wasm` (single-thread build) and `LICENSE.md` (MPL-2.0) are copied from `node_modules/web-ifc/` (0.0.81).
`const api = new IfcAPI(); api.SetWasmPath('/libs/web-ifc/', true); await api.Init(undefined, true);`
(`true` as the second argument keeps the single-thread build, which needs no cross-origin isolation; `web-ifc-mt.wasm` is not copied).
