import type { ClientRequest, IncomingMessage } from 'node:http'
import type { HttpProxy, ProxyOptions } from 'vite'

// The dev server's `server.proxy`, built from deploy/proxy-routes.json, the
// table Caddy's routes come from too (setup/container/80-caddy.sh;
// architecture-review-proxy-routes-2026-10-30.md). A path is added to the
// table, not here.

export type ProxyRoute = {
  path: string
  target: 'backend' | 'collabora'
  body_limit: string | null
  websocket?: boolean
  forward?: 'origin' | 'collabora'
  dev?: false
  why?: string
}

// What Vite's `server.proxy` takes, plus `router`: where one route's target is
// read from at the time of each request (the Collabora paths).
type ProxyEntry = ProxyOptions & { router?: () => string }

type ProxyTargets = {
  backendUrl: string
  collaboraUrl: string
  // Where the Collabora paths go (a file the dev setup may write).
  readCollaboraTarget: () => string
}

// A key of Vite's `server.proxy`: a plain string matches a prefix, a leading
// `^` makes it a regular expression (a `.` in a path is then escaped).
export function proxyKey(path: string): string {
  return path.includes('.') ? `^${path.replace(/\./g, '\\.')}` : path
}

export function buildProxy(routes: readonly ProxyRoute[], targets: ProxyTargets): Record<string, ProxyEntry> {
  const proxy: Record<string, ProxyEntry> = {}
  for (const route of routes) {
    if (route.dev === false) continue
    const entry: ProxyEntry = {
      target: route.target === 'collabora' ? targets.collaboraUrl : targets.backendUrl,
      changeOrigin: true,
    }
    if (route.websocket) entry.ws = true
    if (route.target === 'collabora') entry.router = targets.readCollaboraTarget
    const forward = route.forward ?? (route.target === 'collabora' ? 'collabora' : undefined)
    if (forward) {
      entry.configure = (server: HttpProxy.ProxyServer) => {
        server.on('proxyReq', (proxyReq, req) => (forward === 'origin' ? setForwardedOrigin(proxyReq, req) : setCollaboraForwardHeaders(proxyReq, req)))
        // Websocket upgrades fire proxyReqWs, not proxyReq. coolwsd
        // (ssl.termination=true) validates Origin against https://<Host>, so
        // normalize it to keep any public scheme/host working.
        if (route.target === 'collabora' && route.websocket) {
          server.on('proxyReqWs', (proxyReq, req) => {
            setCollaboraForwardHeaders(proxyReq, req)
            if (req.headers.host) proxyReq.setHeader('Origin', `https://${req.headers.host}`)
          })
        }
      }
    }
    // Collabora's paths are directories (/browser/<hash>/..., /hosting/..., /cool/...). A bare
    // "/browser" would also take /browser.html, the chat's browser page, which is the app's own.
    proxy[proxyKey(route.target === 'collabora' ? `${route.path}/` : route.path)] = entry
  }
  return proxy
}

// Google Drive OAuth (start + callback): the backend derives the redirect_uri
// from X-Forwarded-Host/Proto, so forward the original host; cookies must pass
// through for the admin check on /start.
function setForwardedOrigin(proxyReq: ClientRequest, req: IncomingMessage) {
  if (req.headers.host) proxyReq.setHeader('X-Forwarded-Host', req.headers.host)
  proxyReq.setHeader('X-Forwarded-Proto', getForwardedProto(req))
}

function setCollaboraForwardHeaders(proxyReq: ClientRequest, req: IncomingMessage) {
  setForwardedOrigin(proxyReq, req)
  // Collabora never uses the app's cookies (WOPI auth travels in the
  // access_token), and oversized cookies (e.g. Authentik sessions) exceed
  // coolwsd's header size limit, which makes it hang without replying.
  proxyReq.removeHeader('cookie')
}

function getForwardedProto(req: IncomingMessage) {
  const forwardedProto = req.headers['x-forwarded-proto']
  if (typeof forwardedProto === 'string') {
    const firstProto = forwardedProto.split(',')[0]?.trim()
    if (firstProto) return firstProto
  } else if (Array.isArray(forwardedProto)) {
    const firstProto = forwardedProto[0]?.split(',')[0]?.trim()
    if (firstProto) return firstProto
  }

  return (req.socket as { encrypted?: boolean }).encrypted ? 'https' : 'http'
}
