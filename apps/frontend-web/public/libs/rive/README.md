# Rive runtime WASM (vendored)

`rive.wasm` and `rive_fallback.wasm` are copied from `node_modules/@rive-app/canvas/` (2.57.1, MIT).
The runtime fetches them from unpkg / jsdelivr by default; point it at these files before the first `Rive` is made:
`RuntimeLoader.setWasmUrl('/libs/rive/rive.wasm'); RuntimeLoader.setWasmFallbackUrl('/libs/rive/rive_fallback.wasm');`
Refresh by copying again after a version bump (the CDN URL embeds the version, these do not).
