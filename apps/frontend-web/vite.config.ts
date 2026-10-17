import { build as viteBuild, defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath, URL } from 'node:url'
import type { ClientRequest, IncomingMessage } from 'node:http'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

const DWV_WORKER_FILES = [
  'jpeg2000.worker.min.js',
  'jpeg2000.worker.min.js.map',
  'jpegbaseline.worker.min.js',
  'jpegbaseline.worker.min.js.map',
  'jpegloss.worker.min.js',
  'jpegloss.worker.min.js.map',
  'labeling.worker.min.js',
  'labeling.worker.min.js.map',
  'resampling.worker.min.js',
  'resampling.worker.min.js.map',
  'rle.worker.min.js',
  'rle.worker.min.js.map',
] as const

const dwvWorkerAssetsPlugin = (): Plugin => {
  const workerDir = fileURLToPath(new URL('./node_modules/dwv/dist/assets/workers/', import.meta.url))

  return {
    name: 'dwv-worker-assets',
    configureServer(server) {
      server.middlewares.use('/assets/workers', (req, res, next) => {
        const requestPath = decodeURIComponent((req.url ?? '').split('?')[0].replace(/^\/+/, ''))
        if (!DWV_WORKER_FILES.includes(requestPath as (typeof DWV_WORKER_FILES)[number])) {
          next()
          return
        }

        const filePath = join(workerDir, requestPath)
        res.setHeader('Content-Type', requestPath.endsWith('.map') ? 'application/json' : 'text/javascript')
        fs.createReadStream(filePath)
          .on('error', () => next())
          .pipe(res)
      })
    },
    generateBundle() {
      for (const fileName of DWV_WORKER_FILES) {
        this.emitFile({
          type: 'asset',
          fileName: `assets/workers/${fileName}`,
          source: fs.readFileSync(join(workerDir, fileName)),
        })
      }
    },
  }
}

// The app's policy, from the one copy of the policies
// (deploy/content-security-policies.env: Caddy sends it as a header, the
// backend with the /share page). The built index.html carries it as a meta
// too, so the app keeps it wherever the page is served from (SC-23). Not in
// dev: Vite's own page needs inline scripts, and the dev server sends no
// policy.
const SPA_CONTENT_SECURITY_POLICY = (() => {
  const policies = fs.readFileSync(fileURLToPath(new URL('../../deploy/content-security-policies.env', import.meta.url)), 'utf8')
  const value = policies.match(/^SPA_CONTENT_SECURITY_POLICY="([^"]*)"$/m)?.[1]
  if (!value) throw new Error('deploy/content-security-policies.env has no SPA_CONTENT_SECURITY_POLICY')
  return value
})()

const spaPolicyMetaPlugin = (): Plugin => ({
  name: 'spa-policy-meta',
  apply: 'build',
  transformIndexHtml: () => [
    {
      tag: 'meta',
      attrs: { 'http-equiv': 'Content-Security-Policy', content: SPA_CONTENT_SECURITY_POLICY },
      injectTo: 'head-prepend',
    },
  ],
})

// The .swf preview runs Ruffle in an opaque-origin frame (public/swf-frame.html,
// SC-1), and Ruffle fetches its wasm, which is a cross-origin read from there.
// async-setup.sh's Caddyfile sends the same header in production.
const ruffleCorsPlugin = (): Plugin => ({
  name: 'ruffle-cors',
  configureServer(server) {
    server.middlewares.use('/libs/ruffle', (_req, res, next) => {
      res.setHeader('Access-Control-Allow-Origin', '*')
      next()
    })
  },
})

// The `.tsx` preview runs compiled user code in an opaque-origin sandbox
// iframe, so the iframe cannot reach the app's own bundle and has to import
// React itself. That import map used to point at esm.sh, which made the
// preview fail silently on a LAN-only install. Bundle the copies already in
// node_modules and serve them from our own origin instead.
//
// The three entries go through ONE build so they share a single React chunk:
// bundling them separately would give react-dom its own React instance and
// break hooks.
const TSX_PREVIEW_RUNTIME_BASE = '/libs/tsx-preview'

// The runtime only changes when react / react-dom / lucide-react change, so
// the nested production build is cached on disk keyed by their installed
// versions; without this every `vite build` re-bundled the 1,500-icon lucide
// set (~600 KB minified) (efficiency-fixes-2026-09-19.md 段 7).
const runtimeCacheKey = (projectRoot: string): string | null => {
  try {
    const versions = ['react', 'react-dom', 'lucide-react', 'vite'].map((name) => {
      const pkg = JSON.parse(fs.readFileSync(join(projectRoot, 'node_modules', name, 'package.json'), 'utf8')) as { version?: string }
      return `${name}@${pkg.version ?? '?'}`
    })
    const entries = fs
      .readdirSync(join(projectRoot, 'preview-runtime'))
      .filter((file) => file.endsWith('.ts'))
      .sort()
      .map((file) => fs.readFileSync(join(projectRoot, 'preview-runtime', file), 'utf8'))
    return createHash('sha256').update(versions.join('|')).update(entries.join('\0')).digest('hex').slice(0, 20)
  } catch {
    return null
  }
}

const tsxPreviewRuntimePlugin = (): Plugin => {
  const projectRoot = fileURLToPath(new URL('./', import.meta.url))
  const entryDir = fileURLToPath(new URL('./preview-runtime/', import.meta.url))
  let pending: Promise<Map<string, string>> | null = null

  // Beside Vite's own cache (the `cacheDir` below) when the service sets
  // XDG_CACHE_HOME: the dev server runs as a user that owns that directory and
  // nothing in the source tree, so a write into the tree would need a root
  // that prepares one (security-review-fixes-2026-10-10.md SD-93). Otherwise, as
  // before, under node_modules.
  const cacheRoot = process.env.XDG_CACHE_HOME
    ? join(process.env.XDG_CACHE_HOME, 'tsx-preview-runtime')
    : join(projectRoot, 'node_modules', '.cache', 'tsx-preview-runtime')
  const cacheDirFor = (key: string) => join(cacheRoot, key)

  const readCached = (key: string): Map<string, string> | null => {
    try {
      const dir = cacheDirFor(key)
      const files = new Map<string, string>()
      for (const name of fs.readdirSync(dir)) {
        if (name.endsWith('.js')) files.set(name, fs.readFileSync(join(dir, name), 'utf8'))
      }
      return files.size > 0 ? files : null
    } catch {
      return null
    }
  }

  const writeCached = (key: string, files: Map<string, string>) => {
    try {
      const dir = cacheDirFor(key)
      fs.mkdirSync(dir, { recursive: true })
      for (const [name, code] of files) fs.writeFileSync(join(dir, name), code)
    } catch {
      // A read-only node_modules just means no cache; the build still works.
    }
  }

  const bundleRuntime = () => {
    pending ??= (async () => {
      const key = runtimeCacheKey(projectRoot)
      if (key) {
        const cached = readCached(key)
        if (cached) return cached
      }
      // With `configFile: false` so this nested build does not re-enter this
      // very config. `build` is imported at the top, not here: the dev server
      // loads this file with `--configLoader runner` (it writes no bundled
      // copy of the config into node_modules, SD-93), and a dynamic import
      // from a config the runner has finished loading fails ("module runner
      // has been closed").
      const result = await viteBuild({
        configFile: false,
        root: projectRoot,
        mode: 'production',
        logLevel: 'warn',
        build: {
          write: false,
          minify: true,
          target: 'es2022',
          rollupOptions: {
            // An app build treats entries as roots and tree-shakes their
            // exports away; these entries exist only to be imported.
            preserveEntrySignatures: 'strict',
            input: {
              react: join(entryDir, 'react.ts'),
              'react-dom-client': join(entryDir, 'react-dom-client.ts'),
              'lucide-react': join(entryDir, 'lucide-react.ts'),
            },
            output: {
              format: 'es',
              entryFileNames: '[name].js',
              chunkFileNames: 'chunk-[hash].js',
            },
          },
        },
      })

      const outputs = Array.isArray(result) ? result.flatMap((one) => one.output) : 'output' in result ? result.output : []
      const files = new Map<string, string>()
      for (const item of outputs) {
        if (item.type === 'chunk') files.set(item.fileName, item.code)
      }
      if (key) writeCached(key, files)
      return files
    })().catch((error) => {
      // Reset so the next request retries instead of caching the failure.
      pending = null
      throw error
    })

    return pending
  }

  return {
    name: 'tsx-preview-runtime',
    configureServer(server) {
      server.middlewares.use(TSX_PREVIEW_RUNTIME_BASE, (req, res, next) => {
        const requested = decodeURIComponent((req.url ?? '').split('?')[0].replace(/^\/+/, ''))
        if (!/^[\w.-]+\.js$/.test(requested)) {
          next()
          return
        }

        bundleRuntime()
          .then((files) => {
            const code = files.get(requested)
            if (code === undefined) {
              next()
              return
            }
            res.setHeader('Content-Type', 'text/javascript')
            // The frame has an opaque origin, and module scripts are always
            // fetched in CORS mode, so without this every import fails
            // (PA-176; async-setup.sh's Caddyfile sends the same header).
            res.setHeader('Access-Control-Allow-Origin', '*')
            res.end(code)
          })
          .catch(next)
      })
    },
    async generateBundle() {
      for (const [fileName, code] of await bundleRuntime()) {
        this.emitFile({
          type: 'asset',
          fileName: `${TSX_PREVIEW_RUNTIME_BASE.replace(/^\//, '')}/${fileName}`,
          source: code,
        })
      }
    },
  }
}

// The Mermaid frame's script (public/mermaid-frame.html). mermaid lays a chart
// out in a sandboxed frame and not in the app's window, because it fetches a
// node's `img` while it lays out, ahead of any policy on the finished SVG
// (security-review-2026-10-12.md SE-3). The frame's page is a classic script
// from an opaque origin, so mermaid is bundled whole into one IIFE file
// (every diagram type inlined, no dynamic import) and served from
// /libs/mermaid-frame/. The nested build is cached on disk like the TSX
// preview's runtime above, keyed by what goes into it.
const MERMAID_FRAME_BASE = '/libs/mermaid-frame'
const MERMAID_FRAME_FILE = 'mermaid-frame.js'

const mermaidFramePlugin = (): Plugin => {
  const projectRoot = fileURLToPath(new URL('./', import.meta.url))
  const entry = join(projectRoot, 'src', 'mermaidFrame', 'entry.ts')
  const sourceDir = join(projectRoot, 'src', 'mermaidFrame')
  let pending: Promise<string> | null = null

  // Beside Vite's own cache when the service sets XDG_CACHE_HOME (as the TSX
  // preview's runtime does, SD-93), otherwise under node_modules.
  const cacheRoot = process.env.XDG_CACHE_HOME
    ? join(process.env.XDG_CACHE_HOME, 'mermaid-frame')
    : join(projectRoot, 'node_modules', '.cache', 'mermaid-frame')

  const cacheKey = (): string | null => {
    try {
      const hash = createHash('sha256')
      for (const name of ['mermaid', 'vite']) {
        const pkg = JSON.parse(fs.readFileSync(join(projectRoot, 'node_modules', name, 'package.json'), 'utf8')) as { version?: string }
        hash.update(`${name}@${pkg.version ?? '?'}|`)
      }
      // What mermaid's own dependencies resolve to is in the lock file.
      hash.update(fs.readFileSync(join(projectRoot, 'pnpm-lock.yaml')))
      for (const file of fs.readdirSync(sourceDir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts')).sort()) {
        hash.update(`|${file}|`).update(fs.readFileSync(join(sourceDir, file)))
      }
      return hash.digest('hex').slice(0, 20)
    } catch {
      return null
    }
  }

  const bundleFrame = () => {
    pending ??= (async () => {
      const key = cacheKey()
      if (key) {
        try {
          return fs.readFileSync(join(cacheRoot, key, MERMAID_FRAME_FILE), 'utf8')
        } catch {
          // Not built yet.
        }
      }
      // `configFile: false` so this nested build does not re-enter this very
      // config (see tsxPreviewRuntimePlugin). The defines are the app's own.
      const result = await viteBuild({
        configFile: false,
        root: projectRoot,
        mode: 'production',
        logLevel: 'warn',
        define: { 'process.env.NODE_ENV': '"production"', 'process.env': {} },
        build: {
          write: false,
          minify: true,
          target: 'es2022',
          // The file's one script is the whole frame: its CSS has nowhere to go.
          cssCodeSplit: false,
          rollupOptions: {
            input: { 'mermaid-frame': entry },
            output: {
              format: 'iife',
              entryFileNames: '[name].js',
              inlineDynamicImports: true,
            },
          },
        },
      })
      const outputs = Array.isArray(result) ? result.flatMap((one) => one.output) : 'output' in result ? result.output : []
      const chunk = outputs.find((item) => item.type === 'chunk' && item.isEntry)
      if (!chunk || chunk.type !== 'chunk') throw new Error('the Mermaid frame bundle has no entry chunk')
      if (key) {
        try {
          fs.mkdirSync(join(cacheRoot, key), { recursive: true })
          fs.writeFileSync(join(cacheRoot, key, MERMAID_FRAME_FILE), chunk.code)
        } catch {
          // A read-only cache just means a rebuild next time.
        }
      }
      return chunk.code
    })().catch((error) => {
      pending = null
      throw error
    })
    return pending
  }

  return {
    name: 'mermaid-frame',
    configureServer(server) {
      server.middlewares.use(`${MERMAID_FRAME_BASE}/${MERMAID_FRAME_FILE}`, (_req, res, next) => {
        bundleFrame()
          .then((code) => {
            res.setHeader('Content-Type', 'text/javascript')
            res.end(code)
          })
          .catch(next)
      })
    },
    async generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: `${MERMAID_FRAME_BASE.replace(/^\//, '')}/${MERMAID_FRAME_FILE}`,
        source: await bundleFrame(),
      })
    },
  }
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const backendUrl = env.INTERNAL_BACKEND_URL || 'http://127.0.0.1:3000'
  const collaboraUrl = env.INTERNAL_COLLABORA_URL || 'http://127.0.0.1:28080'
  // Keep Vite's prebundle cache outside the mounted source tree so dev services
  // can write it safely even when node_modules on the host is read-only.
  const cacheDir = process.env.VITE_CACHE_DIR || (process.env.XDG_CACHE_HOME ? join(process.env.XDG_CACHE_HOME, 'vite') : undefined)

  return {
    ...(cacheDir ? { cacheDir } : {}),
    build: {
      // `public/` is 450 MB of vendored runtimes (emulatorjs, ruffle, scratch…).
      // Copying it into dist/ on every build stored it twice and took as long
      // as the bundle itself; async-setup.sh hard-links it into dist/ after
      // the build instead (efficiency-fixes-2026-09-19.md 段 7).
      copyPublicDir: false,
      // Matches tsconfig.app.json; Vite's default would down-level for nothing.
      target: 'es2022',
    },
    plugins: [react(), dwvWorkerAssetsPlugin(), tsxPreviewRuntimePlugin(), mermaidFramePlugin(), ruffleCorsPlugin(), spaPolicyMetaPlugin()],
    define: {
      // NODE_ENV first and explicitly: the blanket `process.env` replacement
      // below turns every other read into `({}).X`, and a library that checks
      // `process.env.NODE_ENV !== 'production'` would then always take its
      // development branch and ship dev-only code.
      // esbuild prefers the more specific key, so this wins for NODE_ENV.
      'process.env.NODE_ENV': JSON.stringify(mode === 'development' ? 'development' : 'production'),
      'process.env': {},
      'process.version': '"v20.0.0"',
      'process.platform': '"browser"',
    },
    worker: {
      format: 'es',
    },
    resolve: {
      alias: {
        '@alexaltea/capstone-js': '@alexaltea/capstone-js/dist/capstone.min.js',
        '@cornerstonejs/codec-libjpeg-turbo-8bit/decodewasmjs': fileURLToPath(new URL('./src/shims/cornerstoneCodecLibjpegDecodeWasm.ts', import.meta.url)),
        '@cornerstonejs/codec-charls/decodewasmjs': fileURLToPath(new URL('./src/shims/cornerstoneCodecCharlsDecodeWasm.ts', import.meta.url)),
        '@cornerstonejs/codec-openjpeg/decodewasmjs': fileURLToPath(new URL('./src/shims/cornerstoneCodecOpenjpegDecodeWasm.ts', import.meta.url)),
        '@cornerstonejs/codec-openjph/wasmjs': fileURLToPath(new URL('./src/shims/cornerstoneCodecOpenjphWasm.ts', import.meta.url)),
        // y-monaco 0.1.6 (the latest) imports this path. Since monaco-editor
        // 0.56 the package's `exports` map serves `monaco-editor/<x>` from
        // esm/vs/<x>.js, so the old spelling no longer resolves and the build
        // fails. Same file as the `monaco-editor` entry re-exports, so y-monaco
        // still binds to the one Monaco instance. tsconfig.app.json maps the
        // same path for the types.
        'monaco-editor/esm/vs/editor/editor.api.js': 'monaco-editor/editor/editor.api.js',
        'path': 'path-browserify',
        'stream': 'stream-browserify',
        'util': 'util/',
        'events': 'events',
        'buffer': 'buffer',
      },
    },
    optimizeDeps: {
      exclude: [
        // Cornerstone's DICOM loader creates an ESM worker via import.meta.url.
        // Vite's dep optimizer rewrites that URL into the deps cache, where the
        // worker file is not emitted, leaving image loads stuck indefinitely.
        '@cornerstonejs/dicom-image-loader',
      ],
      include: [
        '@cornerstonejs/codec-libjpeg-turbo-8bit',
        '@cornerstonejs/codec-charls',
        '@cornerstonejs/codec-openjpeg',
        '@cornerstonejs/codec-openjph',
        'wabt',
        '@alexaltea/capstone-js',
        'util',
        'stream-browserify',
        'path-browserify',
        'events',
        'buffer',
        'inherits',
        'gerber-to-svg',
        'pcb-stackup',
      ],
    },
    server: {
      proxy: {
        '/api/fs': {
          target: backendUrl,
          changeOrigin: true,
          ws: true,
        },
        '/api/auth': {
          target: backendUrl,
          changeOrigin: true,
        },
        '/pages': {
          target: backendUrl,
          changeOrigin: true,
        },
        '/api/v1/public': {
          target: backendUrl,
          changeOrigin: true,
        },
        '/api/setup': {
          target: backendUrl,
          changeOrigin: true,
        },
        // Google Drive OAuth (start + callback). The backend derives the
        // redirect_uri from X-Forwarded-Host/Proto, so forward the original
        // host; cookies must pass through for the admin check on /start.
        '/api/google-drive': {
          target: backendUrl,
          changeOrigin: true,
          configure: (proxy) => {
            proxy.on('proxyReq', (proxyReq, req) => {
              if (req.headers.host) {
                proxyReq.setHeader('X-Forwarded-Host', req.headers.host);
              }
              proxyReq.setHeader('X-Forwarded-Proto', getForwardedProto(req));
            });
          },
        },
        '/dav': {
          target: backendUrl,
          changeOrigin: true,
        },
        // cool.html must go through the backend proxy so WOPISrc/data-host get
        // rewritten for the current deployment; other /browser assets go to
        // Collabora directly.
        '^/browser/dist/cool\\.html': {
          target: backendUrl,
          changeOrigin: true,
          configure: (proxy) => {
            proxy.on('proxyReq', (proxyReq, req) => setCollaboraForwardHeaders(proxyReq, req));
          }
        },
        '/browser': {
          target: collaboraUrl,
          changeOrigin: true,
          router: () => readProxyTarget(),
          configure: (proxy) => {
            proxy.on('proxyReq', (proxyReq, req) => setCollaboraForwardHeaders(proxyReq, req));
          }
        },
        '/hosting': {
          target: collaboraUrl,
          changeOrigin: true,
          router: () => readProxyTarget(),
          configure: (proxy) => {
            proxy.on('proxyReq', (proxyReq, req) => setCollaboraForwardHeaders(proxyReq, req));
          }
        },
        '/cool': {
          target: collaboraUrl,
          changeOrigin: true,
          ws: true,
          router: () => readProxyTarget(),
          configure: (proxy) => {
            proxy.on('proxyReq', (proxyReq, req) => setCollaboraForwardHeaders(proxyReq, req));
            // Websocket upgrades fire proxyReqWs, not proxyReq. coolwsd
            // (ssl.termination=true) validates Origin against https://<Host>,
            // so normalize it to keep any public scheme/host working.
            proxy.on('proxyReqWs', (proxyReq, req) => {
              setCollaboraForwardHeaders(proxyReq, req);
              if (req.headers.host) {
                proxyReq.setHeader('Origin', `https://${req.headers.host}`);
              }
            });
          }
        }
      }
    }
  }
})

function setCollaboraForwardHeaders(proxyReq: ClientRequest, req: IncomingMessage) {
  if (req.headers.host) {
    proxyReq.setHeader('X-Forwarded-Host', req.headers.host);
  }
  proxyReq.setHeader('X-Forwarded-Proto', getForwardedProto(req));
  // Collabora never uses the app's cookies (WOPI auth travels in the
  // access_token), and oversized cookies (e.g. Authentik sessions) exceed
  // coolwsd's header size limit, which makes it hang without replying.
  proxyReq.removeHeader('cookie');
}

function getForwardedProto(req: IncomingMessage) {
  const forwardedProto = req.headers['x-forwarded-proto'];
  if (typeof forwardedProto === 'string') {
    const firstProto = forwardedProto.split(',')[0]?.trim();
    if (firstProto) return firstProto;
  } else if (Array.isArray(forwardedProto)) {
    const firstProto = forwardedProto[0]?.split(',')[0]?.trim();
    if (firstProto) return firstProto;
  }

  return (req.socket as { encrypted?: boolean }).encrypted ? 'https' : 'http';
}

function readProxyTarget() {
  if (process.env.INTERNAL_COLLABORA_URL) {
    return process.env.INTERNAL_COLLABORA_URL;
  }
  try {
    return fs.readFileSync('.proxy-target', 'utf-8').trim();
  } catch {
    return 'http://127.0.0.1:28080';
  }
}
