// The chat's browser page (browser.html, browser-b1a-2026-11-20.md): starts firefox-wasm and
// answers the chat's tab over BroadcastChannel('chat-browser:<conversation id>').
//
//   request   {kind:'req', id, op, arg}
//   response  {kind:'res', id, ok:true, result} | {kind:'res', id, ok:false, error}
//   hello     {kind:'hello', state:'ready'|'failed'|'starting', reason?}   (when the page comes up, and to a ping)
//
// ops: ping, navigate {url, timeoutMs?}, snapshot {maxChars?, maxElements?}, click {ref|selector},
// type {text, ref|selector, submit?}, scroll {direction, amount?}, screenshot, preview_html {html, timeoutMs?}.
// The ops and their arguments are typed in src/chat/browser/browserProtocol.ts.
import * as ops from '/browser-ops.js';

const GECKO = '/libs/gecko/gecko.js/dist/gecko.js';
// The engine bakes in Liberation Sans alone, so Japanese drew as boxes. Noto Sans JP (OFL, pinned in
// web-assets.manifest.json) goes into the directory the engine reads its fonts from, after it is up and
// before the first page: the engine lists its fonts when it first lays out text
// (browser-japanese-fonts-2026-11-21.md).
const FONT_URL = '/libs/browser-fonts/';
const FONTS = ['NotoSansJP-Regular.otf', 'NotoSansJP-Bold.otf'];
const ENGINE_FONT_DIR = '/gre-baked/fonts/';
const GECKO_WASM = '/libs/gecko/gecko.js/dist/gecko.wasm.zst';
const WISP_PATH = '/api/fs/ai/browser/wisp/';
const DEFAULT_NAVIGATE_MS = 30000;
const MAX_NAVIGATE_MS = 120000;
const SETTLE_MS = 8000;
const MAX_HTML_BYTES = 1500000;

const ja = (navigator.language || '').startsWith('ja');
const text = (jaText, enText) => (ja ? jaText : enText);
const statusEl = document.getElementById('status');
const canvas = document.getElementById('screen');
const conversation = new URL(location.href).searchParams.get('c') || 'default';
// Opened as a frame inside the chat (browser-in-chat-2026-11-21.md), or as a tab of its own.
const inFrame = window.top !== window;
if (inFrame) document.body.dataset.inFrame = '';
const channel = new BroadcastChannel('chat-browser:' + conversation);

const page = (window.__ragBrowser = { state: 'starting', reason: null, conversation });
function setState(state, message, reason) {
  page.state = state;
  page.reason = reason || null;
  statusEl.dataset.state = state;
  statusEl.textContent = message;
  channel.postMessage({ kind: 'hello', state, reason: page.reason });
}

/** Why this page cannot run the engine, or null. */
function unmet() {
  if (!window.isSecureContext) {
    return { code: 'insecure_context', message: text('安全なコンテキストではありません (https か localhost で開いてください)。', 'This is not a secure context (open it over https or on localhost).') };
  }
  if (!window.crossOriginIsolated) {
    // In the chat's frame, isolation comes from Document-Isolation-Policy, which only Chrome 137+ on the
    // desktop knows; the chat then opens this page in a tab instead (browser-in-chat-2026-11-21.md).
    return inFrame
      ? { code: 'not_cross_origin_isolated', message: text('このブラウザでは、会話の中でブラウザを動かせません。別のページで開きます。', 'This browser cannot run the browser inside the chat; it opens in a page of its own instead.') }
      : { code: 'not_cross_origin_isolated', message: text('crossOriginIsolated ではありません (サーバーがこのページに COOP/COEP を付けていません)。', 'This page is not cross-origin isolated (the server did not send COOP/COEP with it).') };
  }
  if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Suspending !== 'function') {
    return { code: 'no_jspi', message: text('このブラウザは WebAssembly の JSPI に対応していません (Chrome 137 以降が必要です)。', 'This browser has no WebAssembly JSPI (Chrome 137 or later is needed).') };
  }
  return null;
}

let gecko = null;
const ready = (async () => {
  const problem = unmet();
  if (problem) {
    setState('failed', problem.message, problem.code);
    throw Object.assign(new Error(problem.message), { code: problem.code });
  }
  setState('starting', text('ブラウザを起動しています…', 'Starting the browser…'));
  try {
    const { default: Gecko } = await import(GECKO);
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    gecko = new Gecko({
      canvas,
      width: canvas.width,
      height: canvas.height,
      wasm: { url: GECKO_WASM, compressed: true },
      wispUrl: `${proto}://${location.host}${WISP_PATH}`,
      print: () => {},
      printErr: () => {},
    });
    // Fetched while the engine starts; a font that does not come leaves that script as boxes, nothing worse.
    const fonts = Promise.all(FONTS.map(async (name) => {
      const response = await fetch(FONT_URL + name);
      if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
      return [name, new Uint8Array(await response.arrayBuffer())];
    }));
    fonts.catch(() => {}); // awaited below, after the engine is up
    await gecko.init();
    try {
      for (const [name, bytes] of await fonts) gecko.mod.FS.writeFile(ENGINE_FONT_DIR + name, bytes);
    } catch (error) {
      console.warn('the Japanese fonts were not added', error);
    }
  } catch (error) {
    const message = text('ブラウザを起動できませんでした: ', 'The browser did not start: ') + String((error && error.message) || error);
    setState('failed', message, 'start_failed');
    throw Object.assign(new Error(message), { code: 'start_failed' });
  }
  setState('ready', inFrame ? text('準備ができました。', 'Ready.') : text('準備ができました。このページを開いたままにしてください。', 'Ready. Keep this page open.'));
})();
ready.catch(() => {});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function evaluate(source) {
  return String(await gecko.evalChrome(source));
}

/** What a script returned, as an object; a script that threw in the page returns nothing. */
function parsed(text) {
  if (!text) throw new Error('the script did not run in the page (the page may have been replaced while it ran)');
  return JSON.parse(text);
}

async function where() {
  try {
    return parsed(await evaluate(ops.script(ops.where)));
  } catch {
    return null;
  }
}

/** Waits until the page that was asked for has loaded (load() itself returns early). */
async function settled({ from, timeoutMs, minimumMs }) {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeoutMs) {
    await sleep(250);
    last = (await where()) || last;
    if (last && last.state === 'complete' && last.url !== 'about:blank' && (last.url !== from || Date.now() - start >= minimumMs)) {
      return { ...last, timedOut: false };
    }
  }
  return { ...(last || { state: 'unknown', url: from, title: '' }), timedOut: true };
}

function pickTimeout(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.min(n, MAX_NAVIGATE_MS) : fallback;
}

async function open(url, timeoutMs) {
  const before = ((await where()) || {}).url || '';
  await gecko.load(url);
  return settled({ from: before, timeoutMs, minimumMs: 1500 });
}

/** Replaces a preview's page with an empty one, and waits until it is gone (2 s at most). */
async function leavePreview() {
  const here = ((await where()) || {}).url || '';
  if (!here.startsWith('data:')) return;
  await gecko.load('about:blank');
  const start = Date.now();
  while (Date.now() - start < 2000) {
    if ((((await where()) || {}).url || '') === 'about:blank') return;
    await sleep(50);
  }
}

function checkedTarget(arg) {
  if ((arg.ref === undefined || arg.ref === null) && !arg.selector) throw new Error('ref or selector is required');
}

function toBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

const handlers = {
  async ping() {
    return { state: page.state, reason: page.reason, conversation };
  },
  async navigate(arg) {
    let url;
    try {
      url = new URL(String(arg.url || ''));
    } catch {
      throw new Error('url is not an absolute address');
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('only http and https addresses can be opened');
    // A preview's page (data:) is shown with the network shut, and the server opens it for
    // this navigation: the preview goes first, so its scripts do not get the network
    // (github-issues-2-13-2026-11-24.md A3).
    await leavePreview();
    return open(url.href, pickTimeout(arg.timeoutMs, DEFAULT_NAVIGATE_MS));
  },
  async snapshot(arg) {
    const maxChars = Math.min(Math.max(Number(arg.maxChars) || 20000, 1), 200000);
    const maxElements = Math.min(Math.max(Number(arg.maxElements) || 200, 1), 1000);
    return parsed(await evaluate(ops.script(ops.snapshot, { maxChars, maxElements })));
  },
  async click(arg) {
    checkedTarget(arg);
    const before = ((await where()) || {}).url || '';
    const result = parsed(await evaluate(ops.script(ops.click, { ref: arg.ref, selector: arg.selector })));
    if (!result.ok) throw new Error(result.error);
    return { ...result, page: await settled({ from: before, timeoutMs: SETTLE_MS, minimumMs: 800 }) };
  },
  async type(arg) {
    checkedTarget(arg);
    if (typeof arg.text !== 'string') throw new Error('text is required');
    const before = ((await where()) || {}).url || '';
    const result = parsed(await evaluate(ops.script(ops.type, { ref: arg.ref, selector: arg.selector, text: arg.text, submit: !!arg.submit })));
    if (!result.ok) throw new Error(result.error);
    return arg.submit ? { ...result, page: await settled({ from: before, timeoutMs: SETTLE_MS, minimumMs: 800 }) } : result;
  },
  async scroll(arg) {
    const direction = ['up', 'down', 'top', 'bottom'].includes(arg.direction) ? arg.direction : 'down';
    const amount = Math.min(Math.max(Number(arg.amount) || 600, 1), 20000);
    return parsed(await evaluate(ops.script(ops.scroll, { direction, amount })));
  },
  async screenshot() {
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('the screen could not be read');
    return { mime: 'image/png', width: canvas.width, height: canvas.height, base64: toBase64(new Uint8Array(await blob.arrayBuffer())) };
  },
  async preview_html(arg) {
    const html = String(arg.html ?? '');
    if (new TextEncoder().encode(html).length > MAX_HTML_BYTES) throw new Error('the HTML is too large to preview');
    return open('data:text/html;charset=utf-8,' + encodeURIComponent(html), pickTimeout(arg.timeoutMs, DEFAULT_NAVIGATE_MS));
  },
};

// One engine, one request at a time.
let queue = Promise.resolve();
channel.onmessage = (event) => {
  const message = event.data;
  if (!message || typeof message !== 'object') return;
  if (message.kind === 'hello?') {
    channel.postMessage({ kind: 'hello', state: page.state, reason: page.reason });
    return;
  }
  if (message.kind !== 'req' || typeof message.id !== 'string') return;
  const answer = (body) => channel.postMessage({ kind: 'res', id: message.id, ...body });
  queue = queue.then(async () => {
    const handler = Object.hasOwn(handlers, message.op) ? handlers[message.op] : null;
    if (!handler) return answer({ ok: false, error: 'unknown op ' + String(message.op) });
    try {
      if (message.op !== 'ping') await ready;
      answer({ ok: true, result: await handler(message.arg && typeof message.arg === 'object' ? message.arg : {}) });
    } catch (error) {
      answer({ ok: false, error: String((error && error.message) || error), code: error && error.code });
    }
  });
};
