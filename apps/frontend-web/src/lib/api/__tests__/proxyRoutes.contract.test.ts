import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { buildProxy, proxyKey, type ProxyRoute } from '../../../../vite.proxy'

// The paths proxied to the backend and to Collabora are the rows of
// deploy/proxy-routes.json: Caddy builds its routes from it (checked on the
// Rust side, caddy_proxies_the_rows_of_the_one_route_table) and the dev server
// builds server.proxy from it here (architecture-review-proxy-routes-2026-10-30.md).

const readText = (relative: string) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8')
const routes = (JSON.parse(readText('../../../../../../deploy/proxy-routes.json')) as { routes: ProxyRoute[] }).routes

const targets = { backendUrl: 'http://backend.test', collaboraUrl: 'http://collabora.test', readCollaboraTarget: () => 'http://collabora.test' }

describe('the one route table', () => {
  it('has each path once, and none that an earlier row hides', () => {
    const seen: string[] = []
    for (const route of routes) {
      expect(route.path.startsWith('/')).toBe(true)
      const hiding = seen.find((earlier) => route.path.startsWith(earlier))
      expect(hiding, `${route.path} is a prefix match of ${hiding}, which comes first`).toBeUndefined()
      seen.push(route.path)
    }
  })

  it('says why a path is not proxied in dev', () => {
    for (const route of routes.filter((one) => one.dev === false)) expect(route.why, route.path).toBeTruthy()
  })

  it('is what the dev server proxies, in the table order, to the target of the row', () => {
    const proxy = buildProxy(routes, targets)
    const proxied = routes.filter((route) => route.dev !== false)
    // A Collabora path is a directory: "/browser/", so an app file named "/browser…" is not taken.
    const keyOf = (route: ProxyRoute) => proxyKey(route.target === 'collabora' ? `${route.path}/` : route.path)
    expect(Object.keys(proxy)).toEqual(proxied.map(keyOf))
    expect(Object.keys(proxy)).not.toContain('/browser')
    for (const route of proxied) {
      const entry = proxy[keyOf(route)]
      expect(entry.target, route.path).toBe(route.target === 'collabora' ? targets.collaboraUrl : targets.backendUrl)
      expect(entry.ws === true, route.path).toBe(route.websocket === true)
    }
  })

  it('does not proxy a path of its own in vite.config.ts', () => {
    const config = readText('../../../../vite.config.ts')
    expect(config).toContain('buildProxy(proxyRoutes')
    expect(config).not.toMatch(/^\s*'\^?\/[^']*':\s*\{/m)
  })

  it('follows FS_API_PORT for the backend', () => {
    expect(readText('../../../../vite.config.ts')).toContain('env.FS_API_PORT')
  })
})
