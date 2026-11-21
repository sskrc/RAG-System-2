import type { Plugin } from 'vite'

// The chat's browser page (public/browser.html, browser-b1a-2026-11-20.md) runs firefox-wasm,
// which needs SharedArrayBuffer, so the page is sent with Cross-Origin-Opener-Policy:
// same-origin and Cross-Origin-Embedder-Policy: require-corp (isolated as a top-level page), and
// Document-Isolation-Policy: isolate-and-require-corp (isolated as a frame inside the chat, whose
// own page is not; browser-in-chat-2026-11-21.md). It is the one page that is: with COOP/COEP on
// the whole app, the frames of Collabora, Scratch and WebVensim would stop loading. Caddy sends the
// same headers on this path alone in production (setup/container/80-caddy.sh,
// FRONTEND_OWN_POLICY_FILES); this is the dev server's.
export const browserPageHeadersPlugin = (): Plugin => ({
  name: 'browser-page-headers',
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      if ((req.url ?? '').split('?')[0] === '/browser.html') {
        res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
        res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp')
        res.setHeader('Document-Isolation-Policy', 'isolate-and-require-corp')
      }
      next()
    })
  },
})
