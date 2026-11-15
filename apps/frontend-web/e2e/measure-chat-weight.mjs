// node e2e/measure-chat-weight.mjs <label> <session.json>
//
// How heavy a long conversation is for the page (chat-history-weight-2026-10-23.md):
// opens /chat with <session.json> (what `GET /ai/chat/sessions/:id` answered,
// written by the backend test `opening_the_heavy_conversation`) as the open
// conversation, then streams a turn of thinking chunks into it.
//
// Prints one JSON line: the answer's bytes, the time to the last message
// drawn, the JS heap after a GC, the DOM nodes, and for the stream the time
// the main thread spent and the time to the last chunk drawn.
// MOBILE=1 measures a phone: 390x844, touch, the CPU 4x slower.
import { launch, mockApi, evaluate, waitFor, sleep, readFileSync, join, mkdirSync } from './lib.mjs';
import { chatRoutes, conversation } from './scenarios/chat.mjs';

const HERE = new URL('.', import.meta.url).pathname;
const [, , label = 'weight', file] = process.argv;
if (!file) throw new Error('usage: measure-chat-weight.mjs <label> <session.json>');
const OUT = join(HERE, 'out', label);
mkdirSync(OUT, { recursive: true });
const APP = process.env.APP || 'http://127.0.0.1:28899';
const MOBILE = process.env.MOBILE === '1';
const CHUNKS = Number(process.env.CHUNKS || 3000);

const body = readFileSync(file, 'utf8');
const detail = JSON.parse(body);
const visible = detail.messages.filter((m) => !m.hidden && m.role !== 'system').length;
const active = conversation(detail.id, detail.title, []);
active.detail = detail;
const base = chatRoutes({ active });
const routes = async (url, request) => {
  if (url.pathname === `/api/fs/ai/chat/sessions/${detail.id}` && request.method === 'GET') {
    return { status: 200, body, contentType: 'application/json' };
  }
  return base(url, request);
};

// POST /ai/chat answered in the page; window.__chatPush(events) streams into it.
const STREAM = `(() => {
  const real = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    const method = ((init && init.method) || 'GET').toUpperCase();
    if (method === 'POST' && /\\/api\\/fs\\/ai\\/chat$/.test(url.split('?')[0])) {
      const stream = new ReadableStream({ start(c) {
        const enc = new TextEncoder();
        window.__chatPush = (events) => { for (const e of events) c.enqueue(enc.encode('data: ' + JSON.stringify(e) + '\\n\\n')); };
        window.__chatClose = () => { try { c.close(); } catch (e) {} };
      } });
      return Promise.resolve(new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }));
    }
    return real(input, init);
  };
})()`;

const metric = async (cdp, name) => (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === name)?.value ?? 0;

const cdp = await launch({ dir: OUT, width: MOBILE ? 390 : 1440, height: MOBILE ? 844 : 1000, mobile: MOBILE });
try {
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('rag-theme', 'dark'); localStorage.setItem('i18nextLng', 'ja'); localStorage.setItem('rag-ui-language', 'ja'); } catch (e) {}\n${STREAM}` });
  await mockApi(cdp, { shell: { ai_processing_enabled: true }, routes });
  await cdp.send('Performance.enable');
  if (MOBILE) await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  // When the conversation's answer had arrived: the rest of open_ms is the page's.
  const sent = new Map(); let fetchedAt = 0;
  cdp.on((m) => {
    if (m.method === 'Network.requestWillBeSent' && m.params.request.url.includes(`/ai/chat/sessions/${detail.id}`)) sent.set(m.params.requestId, true);
    if (m.method === 'Network.loadingFinished' && sent.has(m.params.requestId) && !fetchedAt) fetchedAt = Date.now();
  });
  const started = Date.now();
  await cdp.send('Page.navigate', { url: APP + '/chat' });
  if (!(await waitFor(cdp, `document.querySelectorAll('[data-row-key]').length >= ${Math.min(visible, 2)}`, 120000))) throw new Error('chat not ready');
  // The thread is drawn when the last message is (all of them, or the window).
  await waitFor(cdp, `(() => { const n = document.querySelectorAll('[data-row-key]').length; const prev = window.__n; window.__n = n; return n > 0 && n === prev; })()`, 120000);
  const openMs = Date.now() - started;
  await sleep(1000);
  await cdp.send('HeapProfiler.collectGarbage');
  const heap = await cdp.send('Runtime.getHeapUsage');
  const nodes = await evaluate(cdp, 'document.getElementsByTagName("*").length');
  const drawn = await evaluate(cdp, `document.querySelectorAll('[data-row-key]').length`);

  // A turn of thinking: CHUNKS chunks of ~40 characters, a line every 4.
  await evaluate(cdp, `(() => { const t = document.querySelector('[class*=composerInput]'); t.focus(); return true; })()`);
  await cdp.send('Input.insertText', { text: '続けて' });
  await waitFor(cdp, `!document.querySelector('[class*="_sendButton_"]').disabled`, 5000);
  await evaluate(cdp, `(document.querySelector('[class*="_sendButton_"]').click(), true)`);
  await waitFor(cdp, `typeof window.__chatPush === 'function'`, 10000);
  const before = { task: await metric(cdp, 'TaskDuration'), script: await metric(cdp, 'ScriptDuration'), layout: await metric(cdp, 'LayoutDuration') };
  const streamStart = Date.now();
  const last = `最後の行 ${CHUNKS}`;
  await evaluate(cdp, `(async () => {
    for (let i = 0; i < ${CHUNKS}; i += 1) {
      const text = i === ${CHUNKS} - 1 ? '\\n${last}' : 'chunk ' + i + ' の考えを少し書き足す。' + (i % 4 === 3 ? '\\n' : '');
      window.__chatPush([{ type: 'thinking', step: 1, content: text }]);
      if (i % 20 === 19) await new Promise((r) => setTimeout(r, 0));
    }
    return true;
  })()`);
  const shown = await waitFor(cdp, `document.querySelector('[class*=messageList]')?.innerText.includes(${JSON.stringify(last)})`, 120000);
  const streamMs = Date.now() - streamStart;
  const after = { task: await metric(cdp, 'TaskDuration'), script: await metric(cdp, 'ScriptDuration'), layout: await metric(cdp, 'LayoutDuration') };
  await evaluate(cdp, `(window.__chatPush([{ type: 'token', content: 'おわり' }, { type: 'done' }]), window.__chatClose(), true)`);
  await sleep(500);
  await cdp.send('HeapProfiler.collectGarbage');
  const heapAfterStream = await cdp.send('Runtime.getHeapUsage');

  console.log(JSON.stringify({
    label, mobile: MOBILE, answer_bytes: Buffer.byteLength(body), messages: visible, drawn, open_ms: openMs, fetched_ms: fetchedAt ? fetchedAt - started : null,
    heap_mb: +(heap.usedSize / 1048576).toFixed(1), dom_nodes: nodes,
    stream: { chunks: CHUNKS, shown, ms: streamMs, task_s: +(after.task - before.task).toFixed(2), script_s: +(after.script - before.script).toFixed(2), layout_s: +(after.layout - before.layout).toFixed(2) },
    heap_after_stream_mb: +(heapAfterStream.usedSize / 1048576).toFixed(1),
    errors: cdp.errors().slice(0, 5),
  }));
} finally {
  cdp.close();
}
