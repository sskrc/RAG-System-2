import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath, URL } from 'node:url'
import type { ClientRequest, IncomingMessage } from 'node:http'
import fs from 'node:fs'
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

const tsxPreviewRuntimePlugin = (): Plugin => {
  const projectRoot = fileURLToPath(new URL('./', import.meta.url))
  const entryDir = fileURLToPath(new URL('./preview-runtime/', import.meta.url))
  let pending: Promise<Map<string, string>> | null = null

  const bundleRuntime = () => {
    pending ??= (async () => {
      // Imported lazily and with `configFile: false` so this nested build does
      // not re-enter this very config.
      const { build } = await import('vite')
      const result = await build({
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
    plugins: [react(), dwvWorkerAssetsPlugin(), tsxPreviewRuntimePlugin()],
    define: {
      // NODE_ENV first and explicitly: the blanket `process.env` replacement
      // below turns every other read into `({}).X`, and a library that checks
      // `process.env.NODE_ENV !== 'production'` would then always take its
      // development branch and ship dev-only code (remaining.md W-21).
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
      ],
    },
    server: {
      proxy: {
        '/api/fs': {
          target: backendUrl,
          changeOrigin: true,
          ws: true,
          rewrite: (path) => path.replace(/^\/api\/fs/, '/api/v1/internal')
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
