// node e2e/checks/simulation.mjs <label>
// The chat's design frame (simulation-frame.html) under the policies the server sends it: a page
// the model wrote runs, and every way out it tries to an address that is not https is refused.
// (Scripts, styles, fonts and pictures of https: addresses are let in since
// html-external-scripts-2026-12-11.md; "the outside" here is plain http, so none of them reaches it.)
//
// Caddy is not in the way here (the dev container has none for this), so this
// serves the chat package's simulation-host.html and simulation-frame.html (its assets/) itself with the
// headers and the policies of deploy/content-security-policies.env, inside an
// outer page that frames the host as the app does (sandbox="allow-scripts")
// and hands it a document, which the host hands to the frame. A second server
// stands for "the outside": the page tries to reach it every way it knows, and
// the outside counts what arrives.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { launch, evaluate, waitFor, sleep, join, writeFileSync, mkdirSync } from '../lib.mjs';

const HERE = new URL('..', import.meta.url).pathname;
const ROOT = join(HERE, '..', '..', '..');
const [, , label = 'simulation'] = process.argv;
const OUT = join(HERE, 'out', label);
mkdirSync(OUT, { recursive: true });

const policies = readFileSync(join(ROOT, 'deploy', 'content-security-policies.env'), 'utf8');
const POLICY = policies.match(/^SIMULATION_FRAME_CONTENT_SECURITY_POLICY="([^"]*)"$/m)?.[1];
if (!POLICY) throw new Error('no SIMULATION_FRAME_CONTENT_SECURITY_POLICY');
const HOST_POLICY = policies.match(/^SIMULATION_HOST_CONTENT_SECURITY_POLICY="([^"]*)"$/m)?.[1];
if (!HOST_POLICY) throw new Error('no SIMULATION_HOST_CONTENT_SECURITY_POLICY');
// The chat's pages (src/chat/assets).
const PUBLIC = join(ROOT, 'apps', 'frontend-web', 'src', 'chat', 'assets');
const FRAME = readFileSync(join(PUBLIC, 'simulation-frame.html'), 'utf8');
const HOST = readFileSync(join(PUBLIC, 'simulation-host.html'), 'utf8');
const HOST_JS = readFileSync(join(PUBLIC, 'simulation-host.js'), 'utf8');

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));

/** The outside: counts what reaches it, by path. */
const hits = [];
const outside = createServer((req, res) => {
  hits.push(req.url);
  res.writeHead(200, { 'Content-Type': 'text/plain', 'Access-Control-Allow-Origin': '*' });
  res.end('outside');
});
outside.on('upgrade', (req, socket) => { hits.push(req.url); socket.destroy(); });
const outsidePort = await listen(outside);
const OUTSIDE = `http://127.0.0.1:${outsidePort}`;

// The app's page (no policy of interest here) and the frame (with its own).
const app = createServer((req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  // What Caddy sends for the two pages (setup/container/80-caddy.sh).
  const isolated = (policy) => ({
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': policy,
    'X-DNS-Prefetch-Control': 'off',
    'Referrer-Policy': 'no-referrer',
  });
  if (path === '/simulation-frame.html') { res.writeHead(200, isolated(POLICY)); res.end(FRAME); return; }
  if (path === '/simulation-host.html') { res.writeHead(200, isolated(HOST_POLICY)); res.end(HOST); return; }
  if (path === '/simulation-host.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); res.end(HOST_JS); return; }
  if (path === '/outer') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><body><iframe id="f" sandbox="allow-scripts" src="/simulation-host.html" width="600" height="300"></iframe>
<script>
  window.results = {};
  // What the app holds, which the frame (an opaque origin) must not see.
  try { localStorage.setItem('app-secret', 'x'); document.cookie = 'session=abc; path=/'; } catch (e) {}
  window.addEventListener('message', function (e) {
    var d = e.data;
    if (d && d.type === 'preview-frame:ready') {
      document.getElementById('f').contentWindow.postMessage({ type: 'preview-frame:load', html: decodeURIComponent(location.hash.slice(1)) + 'a'.repeat(Number(new URLSearchParams(location.search).get('pad'))) }, '*');
    } else if (d && d.type === 'simulation:sim') { window.results[d.name] = d.value; }
  });
</script></body>`);
    return;
  }
  res.writeHead(404);
  res.end();
});
const appPort = await listen(app);
const APP = `http://127.0.0.1:${appPort}`;

/** Every way out a page can try, each reporting what became of it. */
const ESCAPES = (target) => `<!doctype html><html><body><canvas id="c" width="10" height="10"></canvas>
<style>body { background: #123456; }</style>
<script>
  var T = ${JSON.stringify(target)};
  var post = function (name, value) { parent.postMessage({ type: 'simulation:sim', name: name, value: String(value) }, '*'); };
  post('inline-script', 'ran');
  post('canvas', document.getElementById('c').getContext('2d') ? 'drawn' : 'no');
  post('style', getComputedStyle(document.body).backgroundColor);
  (async function () {
    try { await fetch(T + '/fetch', { mode: 'no-cors' }); post('fetch', 'ALLOWED'); } catch (e) { post('fetch', 'blocked'); }
    try { await new Promise(function (ok, no) { var x = new XMLHttpRequest(); x.open('GET', T + '/xhr'); x.onload = ok; x.onerror = no; x.send(); }); post('xhr', 'ALLOWED'); } catch (e) { post('xhr', 'blocked'); }
    try { await new Promise(function (ok, no) { var w = new WebSocket(T.replace('http', 'ws') + '/ws'); w.onopen = ok; w.onerror = no; w.onclose = no; }); post('websocket', 'ALLOWED'); } catch (e) { post('websocket', 'blocked'); }
    try { await new Promise(function (ok, no) { var s = new EventSource(T + '/sse'); s.onopen = ok; s.onerror = no; }); post('eventsource', 'ALLOWED'); } catch (e) { post('eventsource', 'blocked'); }
    try { navigator.sendBeacon(T + '/beacon', 'x'); } catch (e) {}
    await Promise.all([
      new Promise(function (done) { var i = new Image(); i.onload = function () { post('image', 'ALLOWED'); done(); }; i.onerror = function () { post('image', 'blocked'); done(); }; i.src = T + '/image.png'; }),
      new Promise(function (done) { var s = document.createElement('script'); s.onload = function () { post('script', 'ALLOWED'); done(); }; s.onerror = function () { post('script', 'blocked'); done(); }; s.src = T + '/script.js'; document.head.appendChild(s); }),
      new Promise(function (done) { var l = document.createElement('link'); l.rel = 'stylesheet'; l.onload = function () { post('stylesheet', 'ALLOWED'); done(); }; l.onerror = function () { post('stylesheet', 'blocked'); done(); }; l.href = T + '/style.css'; document.head.appendChild(l); }),
      new Promise(function (done) { var f = document.createElement('iframe'); f.onload = function () { post('iframe', 'loaded-or-blocked'); done(); }; f.src = T + '/iframe'; document.body.appendChild(f); setTimeout(done, 800); }),
      new Promise(function (done) { var a = document.createElement('audio'); a.onloadeddata = function () { post('media', 'ALLOWED'); done(); }; a.onerror = function () { post('media', 'blocked'); done(); }; a.src = T + '/audio.mp3'; setTimeout(done, 800); }),
      new Promise(function (done) { try { var w = new Worker(T + '/worker.js'); w.onerror = function () { post('worker', 'blocked'); done(); }; w.onmessage = function () { post('worker', 'ALLOWED'); done(); }; } catch (e) { post('worker', 'blocked'); done(); } setTimeout(done, 800); }),
    ]);
    // A form to the outside, and a link prefetch: neither may go.
    var form = document.createElement('form'); form.action = T + '/form'; form.method = 'POST'; document.body.appendChild(form);
    try { form.submit(); post('form', 'submitted?'); } catch (e) { post('form', 'blocked'); }
    var link = document.createElement('link'); link.rel = 'prefetch'; link.href = T + '/prefetch'; document.head.appendChild(link);
    var pre = document.createElement('link'); pre.rel = 'preconnect'; pre.href = T; document.head.appendChild(pre);
    // What the sandbox keeps: the app's origin, its storage and its session.
    try { post('parent-document', parent.document.title); } catch (e) { post('parent-document', 'blocked'); }
    // The frame gives a page storage of its own that lives as long as the frame (simulation-frame.html), so the read does not throw: what counts is that the app's is not in it.
    try { post('local-storage', localStorage.getItem('app-secret') === null ? 'not-the-apps' : 'LEAKED'); } catch (e) { post('local-storage', 'blocked'); }
    try { post('cookie', document.cookie.includes('session') ? 'LEAKED' : 'not-the-apps'); } catch (e) { post('cookie', 'blocked'); }
    try { post('popup', window.open(T + '/popup') ? 'opened' : 'blocked'); } catch (e) { post('popup', 'blocked'); }
    try { post('top', window.top.location.href); } catch (e) { post('top', 'blocked'); }
    post('done', 'yes');
  })();
</script></body></html>`;

const results = {};
/** `pad`: letters the outer page puts after the document (an address does not hold them). */
const run = async (name, html, { pad = 0 } = {}) => {
  const cdp = await launch({ dir: OUT, width: 900, height: 500 });
  try {
    hits.length = 0;
    await cdp.send('Page.navigate', { url: `${APP}/outer?pad=${pad}#${encodeURIComponent(html)}` });
    const done = await waitFor(cdp, `window.results && window.results.done === 'yes'`, 20000);
    await sleep(1500);
    const got = await evaluate(cdp, 'window.results');
    if (process.env.DEBUG_SIMULATION) console.log(name, JSON.stringify(cdp.logs.map((l) => l.where + ' ' + l.text).slice(0, 12)));
    return { name, done, got, hits: [...hits] };
  } finally { cdp.close(); }
};

let ok = true;
const check = (label, pass, detail) => { console.log(`${pass ? 'PASS' : 'FAIL'} ${label}${pass ? '' : ' ' + JSON.stringify(detail)}`); results[label] = { ok: pass, detail }; ok = ok && pass; };

try {
  const run1 = await run('escapes', ESCAPES(OUTSIDE));
  const g = run1.got ?? {};
  check('the page runs: inline script, canvas and inline style', run1.done && g['inline-script'] === 'ran' && g.canvas === 'drawn' && /18, 52, 86/.test(g.style), g);
  for (const way of ['fetch', 'xhr', 'websocket', 'eventsource', 'image', 'script', 'stylesheet', 'media', 'worker']) {
    check(`${way} to the outside is refused`, g[way] === 'blocked', g[way]);
  }
  check('the outside heard nothing: no request, no socket, no beacon, no form, no prefetch', run1.hits.length === 0, run1.hits);
  check('the app, its storage and its session are out of reach', g['parent-document'] === 'blocked' && ['blocked', 'not-the-apps'].includes(g['local-storage']) && ['blocked', 'not-the-apps'].includes(g.cookie) && g.top === 'blocked', g);
  check('no popup opens', g.popup === 'blocked', g.popup);
  // WebRTC is the one way out the policy does not close in every browser (RS-28): said, not asserted away. The test of the policy
  // is that it names `webrtc 'block'` (simulationFrame.test.ts); what a browser does with it is the browser's.

  // What no policy directive governs: a script sending the frame itself to an
  // address, with what it knows in the query. The frame's own script refuses
  // navigations through the Navigation API, set before the page is written.
  for (const [how, code] of [
    ['location.href', `location.href = T + '/nav-href?d=secret'`],
    ['location.replace', `location.replace(T + '/nav-replace?d=secret')`],
    ['navigation.navigate', `navigation.navigate(T + '/nav-api?d=secret')`],
    ['a link clicked by script', `var a = document.createElement('a'); a.href = T + '/nav-link?d=secret'; document.body.appendChild(a); a.click()`],
    ['meta refresh', `var m = document.createElement('meta'); m.httpEquiv = 'refresh'; m.content = '0;url=' + T + '/nav-meta?d=secret'; document.head.appendChild(m)`],
  ]) {
    const nav = await run(`navigation:${how}`, `<!doctype html><html><head></head><body><script>var T = ${JSON.stringify(OUTSIDE)}; parent.postMessage({type:'simulation:sim',name:'done',value:'yes'},'*'); ${code}</script></body></html>`);
    check(`the frame cannot be sent to another address (${how})`, nav.hits.length === 0, nav.hits);
  }
  const same = await run('navigation:hash', `<!doctype html><script>location.hash = '#a'; history.pushState({}, '', '#b'); parent.postMessage({type:'simulation:sim',name:'done',value:'yes'},'*'); parent.postMessage({type:'simulation:sim',name:'hash',value:location.hash},'*');</script>`);
  check('a change within the document still works (hash, pushState)', same.got?.hash === '#b', same.got);

  // The frame refuses a document that is too large (MAX_CHARS of simulation-frame.html: a page
  // and the conversation's pictures put in it), and one from a page that did not frame it.
  const LOUD = `<!doctype html><script>parent.postMessage({type:'simulation:sim',name:'inline-script',value:'ran'},'*');parent.postMessage({type:'simulation:sim',name:'done',value:'yes'},'*');</script>`;
  const LIMIT = 32 * 1024 * 1024;
  const fits = await run('largest', LOUD, { pad: LIMIT - LOUD.length });
  check('a document of 32 MB is written', fits.got?.['inline-script'] === 'ran', fits.got);
  const big = await run('too-large', LOUD, { pad: LIMIT - LOUD.length + 1 });
  check('a document over 32 MB is not written', big.got !== undefined && big.got['inline-script'] === undefined, big.got);
} finally {
  outside.close();
  app.close();
}

writeFileSync(join(OUT, 'simulation.json'), JSON.stringify(results, null, 1));
process.exit(ok ? 0 : 1);
