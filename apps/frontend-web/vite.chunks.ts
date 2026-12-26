import type { Rollup } from 'vite'

/**
 * Which files the app's code is built into, where rollup's own answer is a
 * bad one (performance-2026-12-26.md).
 *
 * Rollup puts a module that several lazy parts share into a file by who
 * shares it. With six pages, a share link's page and the previews, that made
 * a file of nearly each: the explorer opened with 60 files and the chat with
 * 100, most of them under 2 KB, asked for six at a time over HTTP/1.1. So the
 * parts every page opens with are named here:
 *
 * - `react`, and `icons` (every icon in use) which is made with it;
 * - `shell`: all that the signed-in shell needs before any page;
 * - `common`: what two pages or more need besides.
 *
 * What the entry itself needs stays in the entry. Each of the others holds
 * whatever its modules import, or it is in one before it in this list: no two
 * of the files wait for each other.
 */

const SHELL = '/src/PrivateAppShell.tsx'
/** Holds the pages, each behind an `import()`. */
const PAGES = '/src/tabPages.ts'
const OTHER_PAGES = ['/src/pages/SharedView.tsx']
const ENTRY = '/src/main.tsx'

export const chunkOf = () => {
  let placed: Map<string, string | undefined> | undefined

  const place = ({ getModuleIds, getModuleInfo }: Rollup.ManualChunkMeta) => {
    const ids = [...getModuleIds()]
    const named = (path: string) => {
      const id = ids.find((one) => one.endsWith(path))
      if (id === undefined) throw new Error(`vite.chunks.ts: the app has no ${path} any more`)
      return id
    }
    /** `start` and all it imports, not what it only imports on demand. */
    const withImports = (start: string) => {
      const found = new Set<string>()
      const left = [start]
      for (let id = left.pop(); id !== undefined; id = left.pop()) {
        if (found.has(id)) continue
        found.add(id)
        left.push(...(getModuleInfo(id)?.importedIds ?? []))
      }
      return found
    }

    const files = new Map<string, string | undefined>()
    const put = (id: string, file: string | undefined) => {
      if (!files.has(id)) files.set(id, file)
    }
    for (const id of ids) {
      if (/\/node_modules\/lucide-react\//.test(id)) put(id, 'icons')
      if (/\/node_modules\/(?:react|react-dom|scheduler)\//.test(id) || id.includes('commonjsHelpers')) put(id, 'react')
    }
    for (const id of withImports(named(ENTRY))) put(id, undefined)
    for (const id of withImports(named(SHELL))) put(id, 'shell')

    const pages = [...(getModuleInfo(named(PAGES))?.dynamicallyImportedIds ?? []), ...OTHER_PAGES.map(named)]
    const users = new Map<string, number>()
    for (const page of pages) for (const id of withImports(page)) users.set(id, (users.get(id) ?? 0) + 1)
    for (const [id, count] of users) if (count > 1) put(id, 'common')
    return files
  }

  return (id: string, meta: Rollup.ManualChunkMeta) => (placed ??= place(meta)).get(id)
}
