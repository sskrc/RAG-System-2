// node e2e/serve.mjs <distDir> [port]
// A built app (vite build) as static files, the index for any other path, and
// the repository's public/ for what the build does not hold. Nothing else:
// every /api request is the page's, answered by mockApi in lib.mjs.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, extname, normalize, resolve } from 'node:path';

const [, , dist, port = '28899'] = process.argv;
if (!dist) {
  console.error('usage: node e2e/serve.mjs <distDir> [port]');
  process.exit(2);
}
const DIR = resolve(dist);
const PUBLIC = new URL('../public', import.meta.url).pathname;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain', '.map': 'application/json', '.gif': 'image/gif', '.webp': 'image/webp', '.mp3': 'audio/mpeg', '.data': 'application/octet-stream', '.bin': 'application/octet-stream' };

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const path = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
  let file = join(DIR, path);
  try {
    if ((await stat(file)).isDirectory()) file = join(file, 'index.html');
  } catch {
    try {
      await stat(join(PUBLIC, path));
      file = join(PUBLIC, path);
    } catch {
      file = join(DIR, 'index.html');
    }
  }
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end();
  }
}).listen(Number(port), '127.0.0.1', () => console.log(`serving ${DIR} on http://127.0.0.1:${port}`));
