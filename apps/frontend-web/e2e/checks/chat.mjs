// node e2e/checks/chat.mjs <label> [test ...]
// Behaviour checks for the AI chat on the mocked API (APP serves a build).
import { launch, mockApi, makeInodes, evaluate, waitFor, sleep, click, dblclick, byText, join, readFileSync, writeFileSync, mkdirSync } from '../lib.mjs';
import { chatRoutes, conversation, filesConversation, traceConversation, opsConversation, U, A, MARKDOWN_ANSWER, AI_STATUS, CAPABILITIES } from '../scenarios/chat.mjs';

const HERE = new URL('..', import.meta.url).pathname;
const S = (f) => join(HERE, 'samples', f);
const [, , label = 'chat', ...only] = process.argv;
const OUT = join(HERE, 'out', label);
mkdirSync(OUT, { recursive: true });
const APP = process.env.APP || 'http://127.0.0.1:28899';
const SHELL = { ai_processing_enabled: true };

const json = (o, status = 200) => ({ status, body: JSON.stringify(o) });
const jsClick = (cdp, expr) => evaluate(cdp, `(() => { const el = (${expr}); if (!el) throw new Error('no element: ' + ${JSON.stringify(expr.slice(0, 80))}); el.click(); return true; })()`);
const byButtonText = (text) => `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)})`;
/** A line of the tool trace that opens, by the tool's name on it (the time follows the name). */
const traceLine = (name) => `[...document.querySelectorAll('[data-row-key] button[aria-expanded]')].find((b) => b.textContent.trim().startsWith(${JSON.stringify(name)}))`;
const key = async (cdp, k, code, vk, modifiers = 0) => {
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers });
};

/** Several conversations: the first opens; the rest answer when picked. */
const routesFor = (convs, extra = () => undefined) => {
  const base = chatRoutes({ active: convs[0] });
  const routes = async (url, request) => {
    const p = url.pathname; let m;
    const r = await extra(url, request);
    if (r !== undefined) return r;
    if (p === '/api/fs/ai/chat/sessions' && request.method === 'GET') return json({ sessions: convs.map((c) => c.summary) });
    if ((m = p.match(/^\/api\/fs\/ai\/chat\/sessions\/([^/]+)$/)) && request.method === 'GET') {
      const hit = convs.find((c) => c.summary.id === decodeURIComponent(m[1]));
      return hit ? json(hit.detail) : json({ error: 'not_found' }, 404);
    }
    // The cut a real server makes: the conversation is read back without what was cut.
    if ((m = p.match(/^\/api\/fs\/ai\/chat\/sessions\/([^/]+)\/truncate$/))) {
      const hit = convs.find((c) => c.summary.id === decodeURIComponent(m[1]));
      let from = Infinity;
      try { from = JSON.parse(request.postData || '{}').from_seq ?? Infinity; } catch {}
      if (hit && Array.isArray(hit.detail.messages)) hit.detail.messages = hit.detail.messages.filter((message) => (message.seq ?? 0) < from);
      return json({ ok: true });
    }
    if (p === '/api/fs/ai/chat/stop') return json({ ok: true });
    return base(url, request);
  };
  // The chat opens on a new conversation (05e41768); openChat picks this one.
  routes.first = convs[0].summary.title;
  return routes;
};

/**
 * POST /api/fs/ai/chat answered in the page with a stream left open;
 * window.__chatPush(events) adds to the newest one.
 */
const CONTROLLED_STREAM = `(() => {
  const real = window.fetch.bind(window);
  window.__chatPush = () => {};
  window.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    const method = ((init && init.method) || (input && input.method) || 'GET').toUpperCase();
    if (method === 'POST' && /\\/api\\/fs\\/ai\\/chat$/.test(url.split('?')[0])) {
      try { (window.__chatBodies = window.__chatBodies || []).push(JSON.parse(init.body)); } catch (e) {}
      const signal = init && init.signal;
      const stream = new ReadableStream({ start(c) {
        const enc = new TextEncoder();
        window.__chatPush = (events) => { for (const e of events) c.enqueue(enc.encode('data: ' + JSON.stringify(e) + '\\n\\n')); };
        window.__chatClose = () => { try { c.close(); } catch (e) {} };
        if (signal) signal.addEventListener('abort', () => { try { c.error(new DOMException('aborted', 'AbortError')); } catch (e) {} });
      } });
      return Promise.resolve(new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }));
    }
    return real(input, init);
  };
  return true;
})()`;

/** Fake the fs-events EventSource: window.__fsEmit(event) delivers to whoever listens. */
const FAKE_FS_EVENTS = `(() => {
  const Real = window.EventSource;
  window.__fsSources = [];
  window.__fsEmit = (event) => { for (const s of window.__fsSources) if (!s.closed && s.onmessage) s.onmessage({ data: JSON.stringify(event) }); };
  window.EventSource = function (url, init) {
    if (String(url).includes('/fs/events')) {
      const s = { url: String(url), closed: false, onmessage: null, onerror: null, onopen: null, close() { this.closed = true; }, addEventListener() {}, removeEventListener() {} };
      window.__fsSources.push(s);
      return s;
    }
    return new Real(url, init);
  };
  window.EventSource.CONNECTING = 0; window.EventSource.OPEN = 1; window.EventSource.CLOSED = 2;
})();`;

const openChat = async (routes, { height = 1000, inodes = [], init = '', args = [] } = {}) => {
  const cdp = await launch({ dir: OUT, width: 1440, height, extraArgs: args });
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('rag-theme', '${process.env.THEME || 'dark'}'); localStorage.setItem('i18nextLng', 'ja'); localStorage.setItem('rag-ui-language', 'ja'); } catch (e) {}` });
  if (init) await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: init });
  await mockApi(cdp, { inodesByParent: { 1: inodes }, shell: SHELL, routes });
  await cdp.send('Page.navigate', { url: APP + '/chat' });
  if (routes.first) {
    const row = `[...document.querySelectorAll('li[class*="_row_"]')].find((r) => r.textContent.includes(${JSON.stringify(routes.first)}))?.querySelector('button')`;
    if (!(await waitFor(cdp, `!!(${row})`, 40000))) throw new Error('session list not ready');
    await jsClick(cdp, row);
  }
  if (!(await waitFor(cdp, `document.querySelectorAll('[data-row-key]').length >= 2 && !!document.querySelector('li[class*="_rowActive_"]')`, 40000))) throw new Error('chat not ready');
  await sleep(800);
  return cdp;
};
const send = async (cdp, text) => {
  await evaluate(cdp, `(() => { const t = document.querySelector('[class*=composerInput]'); t.focus(); return true; })()`);
  if (text) await cdp.send('Input.insertText', { text });
  if (!(await waitFor(cdp, `!document.querySelector('.chat-ctl-send-button').disabled`, 5000))) throw new Error('send disabled');
  await jsClick(cdp, `document.querySelector('.chat-ctl-send-button')`);
  if (!(await waitFor(cdp, `!!document.querySelector('.chat-ctl-send-button-stop')`, 8000))) throw new Error('not streaming');
};
const atBottom = `(() => { const t = document.querySelector('[class*="_messageList_"]'); return t.scrollHeight - t.scrollTop - t.clientHeight < 4; })()`;
const scrollTop = `document.querySelector('[class*="_messageList_"]').scrollTop`;

/** A copy of a conversation under another id (its messages get their own ids). */
const renamed = (conv, id, title) => conversation(id, title, conv.detail.messages.map((m) => ({ ...m, attachments: m.attachments })));

const runCodeConv = conversation('c-code', '計算', [
  U('1 + 1 を計算して'),
  A('結果は 2 です。', { tool_trace: [{ type: 'tool_result', tool: 'run_code', call_id: 'r1', step: 1, label: 'run_code', code: 'print(1 + 1)', content: '2' }] }),
]);

const TESTS = {
  // "Open in the explorer" on a file the chat presented goes to the explorer's
  // own link (/explorer?file=), and the explorer selects the file; Back
  // returns to the chat. The query used to be dropped on the way.
  'open-in-explorer': async () => {
    const budget = makeInodes([{ name: '2026-予算案.pdf', body: '%PDF-1.4\n', id: 711, mime: 'application/pdf' }]);
    const cdp = await openChat(routesFor([filesConversation]), { inodes: budget });
    try {
      const row = `[...document.querySelectorAll('button[aria-label="エクスプローラーで開く"]')].find((b) => b.closest('li, div')?.textContent.includes('2026-予算案.pdf'))`;
      if (!(await waitFor(cdp, `!!(${row})`, 10000))) return { ok: false, detail: 'button' };
      await jsClick(cdp, row);
      const at = await waitFor(cdp, `location.pathname === '/explorer' && new URLSearchParams(location.search).get('file') === '00000000-0000-4000-8000-000000000711'`, 10000);
      const selected = await waitFor(cdp, `[...document.querySelectorAll('[role=listbox] [data-file-id][aria-selected=true]')].map((e) => e.dataset.fileId).join() === '711'`, 15000);
      const explorerTab = await evaluate(cdp, `!!document.querySelector('.ui-nav-item.is-active')?.textContent.includes('エクスプローラー')`);
      await evaluate(cdp, '(history.back(), true)');
      // The chat's address names the conversation it is on (chat-share-link-2026-11-22.md).
      const backInChat = await waitFor(cdp, `location.pathname === '/chat/c-files' && !!document.querySelector('[class*="_messageList_"]')`, 10000);
      return { ok: at && selected && explorerTab && backInChat, detail: { at, selected, explorerTab, backInChat } };
    } finally { cdp.close(); }
  },

  // A file the chat presents right after writing it has no thumbnail yet
  // (404): the worker makes one later and says so with `attributes_changed`,
  // and the tile then shows it instead of keeping the icon
  // (present-files-thumbnail-2026-10-23.md).
  'presented-thumbnail-arrives': async () => {
    const uuid = '00000000-0000-4000-8000-000000000731';
    const conv = conversation('c-made', '作った画像', [
      U('グラフを作って'),
      A('作りました。', { presented_files: [{ id: '731', name: 'graph.png', place: '/work', path: '/work/graph.png', uuid, content_version: 1, size: 9313 }] }),
    ]);
    let ready = false;
    const extra = (url) => {
      if (url.pathname === `/api/fs/files/${uuid}/thumbnail`) {
        return ready ? { body: readFileSync(S('photo-a.png')), contentType: 'image/png' } : json({ error: 'not_found' }, 404);
      }
      return undefined;
    };
    const cdp = await openChat(routesFor([conv], extra), { init: FAKE_FS_EVENTS });
    try {
      const tile = `[...document.querySelectorAll('[data-row-key]')].pop()`;
      const fallback = await waitFor(cdp, `!!${tile}?.querySelector('.thumbnail-fallback')`, 10000);
      ready = true;
      await evaluate(cdp, `(window.__fsEmit({ type: 'attributes_changed', ino: 731, parent_ino: 2 }), true)`);
      const loaded = await waitFor(cdp, `!!${tile}?.querySelector('img.thumbnail-image.is-loaded')`, 8000);
      const listening = await evaluate(cdp, `window.__fsSources.filter((s) => !s.closed).length`);
      return { ok: fallback && loaded, detail: { fallback, loaded, listening } };
    } finally { cdp.close(); }
  },

  // A simulation an old conversation holds (the removed create_simulation,
  // chat-simulation-tool-removed-2026-12-11.md): its code is open the first
  // time, and nothing runs until Run is pressed (RS-28); then the page runs in the host page's frame, and the
  // frame the app holds is the host's, not the model's page itself.
  'simulation-runs-on-request': async () => {
    const conv = conversation('c-sim', '振り子', [
      U('振り子のシミュレーションを作って'),
      A('作りました。', { tool_trace: [{ type: 'tool_result', tool: 'create_simulation', call_id: 'c1', step: 1, label: 'create_simulation', content: 'ok', simulation: { id: 'att-sim', title: '振り子の運動', size: 600 } }] }),
    ]);
    let fetched = 0;
    const html = `<!doctype html><body style="margin:0"><canvas id="c" width="40" height="40"></canvas><script>parent.postMessage({type:'simulation:ran',value:'inline-ok'},'*');</script></body>`;
    const extra = (url) => {
      if (url.pathname === '/api/fs/ai/chat/sessions/c-sim/attachments/att-sim') { fetched += 1; return { body: html, contentType: 'application/octet-stream' }; }
      return undefined;
    };
    const cdp = await openChat(routesFor([conv], extra));
    try {
      await evaluate(cdp, `(window.__sim = [], window.addEventListener('message', (e) => { if (e.data && e.data.type === 'simulation:ran') window.__sim.push(e.data.value); }), true)`);
      // The thread runs no page: its line puts the page on the work area beside it, which runs it
      // (design-page-canvas; the thread's own run button went with chat-design-memory-schedule-2026-11-23.md).
      const shown = await waitFor(cdp, `[...document.querySelectorAll('[data-row-key] button')].some((b) => b.textContent.trim() === '右に開く')`, 10000);
      const noRunInThread = await evaluate(cdp, `![...document.querySelectorAll('[data-row-key] button')].some((b) => b.textContent.trim() === '動かす')`);
      await jsClick(cdp, `[...document.querySelectorAll('[data-row-key] button')].filter((b) => b.textContent.trim() === '右に開く').pop()`);
      // Drawn without its script; it runs when the user asks, in a frame that holds only scripts.
      const drawnIdle = await waitFor(cdp, `[...document.querySelectorAll('iframe')].length > 0`, 10000) && !(await evaluate(cdp, `window.__sim.includes('inline-ok')`));
      await jsClick(cdp, `document.querySelector('button[aria-label="スクリプトを動かす"]')`);
      const ran = await waitFor(cdp, `window.__sim.includes('inline-ok')`, 15000);
      const sandbox = await evaluate(cdp, `[...document.querySelectorAll('iframe')].map((f) => f.getAttribute('sandbox') || '').find((value) => value.includes('allow-scripts')) || null`);
      await jsClick(cdp, `document.querySelector('button[aria-label="スクリプトを止める"]')`);
      const stopped = await waitFor(cdp, `![...document.querySelectorAll('iframe')].some((f) => (f.getAttribute('sandbox') || '').includes('allow-scripts'))`, 5000);
      return { ok: shown && noRunInThread && fetched >= 1 && drawnIdle && ran && sandbox !== null && !sandbox.includes('allow-same-origin') && stopped, detail: { shown, noRunInThread, fetched, drawnIdle, ran, sandbox, stopped } };
    } finally { cdp.close(); }
  },

  // A panel opened in one conversation does not open the message at the same place in the next.
  'panels-per-conversation': async () => {
    const b = renamed(traceConversation, 'c-trace-b', '議事録の集計とグラフ (写し)');
    const cdp = await openChat(routesFor([traceConversation, b]));
    try {
      await jsClick(cdp, traceLine('コードを実行'));
      const opened = await waitFor(cdp, `!!document.querySelector('[class*=codeSource]')`, 5000);
      await jsClick(cdp, traceLine('ツールを 3 回使いました'));
      const run = await waitFor(cdp, `${traceLine('ツールを 3 回使いました')}.getAttribute('aria-expanded') === 'true'`, 5000);
      await jsClick(cdp, `[...document.querySelectorAll('li[class*="_row_"]')].find((r) => r.textContent.includes('(写し)')).querySelector('button')`);
      const switched = await waitFor(cdp, `[...document.querySelectorAll('li[class*="_rowActive_"]')].some((r) => r.textContent.includes('(写し)')) && document.querySelectorAll('[data-row-key]').length >= 2 && !!${traceLine('コードを実行')}`, 10000);
      await sleep(600);
      const codeAfter = await evaluate(cdp, `!!document.querySelector('[class*=codeSource]')`);
      const runAfter = await evaluate(cdp, `${traceLine('ツールを 3 回使いました')}.getAttribute('aria-expanded') === 'true'`);
      return { ok: opened && run && switched && !codeAfter && !runAfter, detail: { opened, run, switched, codeAfter, runAfter } };
    } finally { cdp.close(); }
  },

  // Editing a message: the answer that replaces the old one starts with its panels closed.
  'panels-after-edit': async () => {
    const cdp = await openChat(routesFor([runCodeConv]));
    try {
      await evaluate(cdp, CONTROLLED_STREAM);
      await jsClick(cdp, traceLine('コードを実行'));
      const opened = await waitFor(cdp, `!!document.querySelector('[class*=codeSource]')`, 5000);
      // The message opens for editing in its own bubble: nothing is cut, and the box is untouched
      // (chat-message-edit-branch-2026-11-30.md).
      const rows = await evaluate(cdp, `document.querySelectorAll('[data-row-key]').length`);
      await jsClick(cdp, `document.querySelector('[data-row-key] button[aria-label="編集"]')`);
      const inBubble = await waitFor(cdp, `document.querySelector('[data-row-key] textarea[aria-label="メッセージを直す"]')?.value.includes('1 + 1')`, 5000);
      const kept = await evaluate(cdp, `document.querySelectorAll('[data-row-key]').length === ${rows} && document.querySelector('[class*=composerInput]').value === ''`);
      // Sent from the bubble: only now is the thread cut there.
      await jsClick(cdp, `[...document.querySelectorAll('[data-row-key] button')].find((b) => b.textContent.trim() === '送信')`);
      // The send starts once the message's files are read back: the answer is pushed when it streams.
      const cut = await waitFor(cdp, `!document.querySelector('[data-row-key] textarea') && !!document.querySelector('.chat-ctl-send-button-stop')`, 8000);
      await evaluate(cdp, `window.__chatPush([
        { type: 'session', session_id: 'c-code', title: '計算', user_seq: 1, assistant_seq: 2 },
        { type: 'tool_result', tool: 'run_code', call_id: 'r2', step: 1, label: 'run_code', code: 'print(2 + 2)', content: '4' },
      ])`);
      // The rows go in on the next frame: the old answer's row has to be gone first.
      const redrawn = await waitFor(cdp, `![...document.querySelectorAll('[data-row-key]')].some((r) => r.getAttribute('data-row-key').startsWith('c-code-m')) && !!${traceLine('コードを実行')}`, 8000);
      const codeAfter = await evaluate(cdp, `!!document.querySelector('[class*=codeSource]')`);
      return { ok: opened && inBubble && kept && cut && redrawn && !codeAfter, detail: { opened, inBubble, kept, cut, redrawn, codeAfter } };
    } finally { cdp.close(); }
  },

  // A message the user edited pages through its versions: the previous one is put back on the line
  // by the server, and the conversation is read again (chat-message-edit-branch-2026-11-30.md).
  'versions-page-through': async () => {
    const newer = conversation('c-ver', '版', [U('直した質問', { versions: ['c-ver-old', 'c-ver-m1'] }), A('直した質問への答え')]);
    const older = conversation('c-ver', '版', [U('最初の質問', { versions: ['c-ver-old', 'c-ver-m1'] }), A('最初の質問への答え')]);
    older.detail.messages[0].id = 'c-ver-old';
    older.detail.messages[1].id = 'c-ver-old-a';
    const asked = [];
    const conv = { summary: newer.summary, detail: newer.detail };
    const cdp = await openChat(routesFor([conv], (url, request) => {
      if (url.pathname === '/api/fs/ai/chat/sessions/c-ver/versions') {
        const body = JSON.parse(request.postData || '{}');
        asked.push(body.message_id);
        conv.detail = body.message_id === 'c-ver-old' ? older.detail : newer.detail;
        return { status: 204, body: '' };
      }
      return undefined;
    }));
    try {
      const position = await waitFor(cdp, `[...document.querySelectorAll('[data-row-key] [role=group]')].some((g) => g.textContent.includes('2 / 2'))`, 8000);
      const nextOff = await evaluate(cdp, `document.querySelector('[data-row-key] button[aria-label="次の版"]').disabled`);
      await jsClick(cdp, `document.querySelector('[data-row-key] button[aria-label="前の版"]')`);
      const thread = `[...document.querySelectorAll('[data-row-key]')].map((r) => r.innerText).join(' ')`;
      const switched = await waitFor(cdp, `${thread}.includes('最初の質問への答え') && !${thread}.includes('直した質問への答え')`, 8000);
      const back = await waitFor(cdp, `[...document.querySelectorAll('[data-row-key] [role=group]')].some((g) => g.textContent.includes('1 / 2'))`, 5000);
      return { ok: position && nextOff && switched && back && asked[0] === 'c-ver-old', detail: { position, nextOff, switched, back, asked } };
    } finally { cdp.close(); }
  },

  // Opening a message for editing and cancelling it, or leaving for another conversation, asks the
  // server for nothing: the conversation stays whole (chat-message-edit-branch-2026-11-30.md).
  'edit-left-unsent-keeps-the-conversation': async () => {
    const cdp = await openChat(routesFor([runCodeConv]));
    try {
      await evaluate(cdp, `(() => { window.__writes = []; const real = window.fetch; window.fetch = (url, init) => { if (init && init.method && init.method !== 'GET') window.__writes.push(init.method + ' ' + url); return real(url, init); }; return true; })()`);
      const rows = await evaluate(cdp, `document.querySelectorAll('[data-row-key]').length`);
      await jsClick(cdp, `document.querySelector('[data-row-key] button[aria-label="編集"]')`);
      const opened = await waitFor(cdp, `!!document.querySelector('[data-row-key] textarea')`, 5000);
      await cdp.send('Input.insertText', { text: ' と書き換え' });
      await jsClick(cdp, `[...document.querySelectorAll('[data-row-key] button')].find((b) => b.textContent.trim() === 'キャンセル')`);
      const closed = await waitFor(cdp, `!document.querySelector('[data-row-key] textarea')`, 5000);
      const same = await evaluate(cdp, `document.querySelectorAll('[data-row-key]').length === ${rows} && document.body.innerText.includes('1 + 1') && !document.body.innerText.includes('と書き換え')`);
      // Open again, and leave by Escape: the same.
      await jsClick(cdp, `document.querySelector('[data-row-key] button[aria-label="編集"]')`);
      await waitFor(cdp, `!!document.querySelector('[data-row-key] textarea')`, 5000);
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      const escaped = await waitFor(cdp, `!document.querySelector('[data-row-key] textarea')`, 5000);
      const writes = await evaluate(cdp, `window.__writes.filter((w) => w.includes('/truncate') || w.split('?')[0].endsWith('/ai/chat'))`);
      return { ok: opened && closed && same && escaped && writes.length === 0, detail: { opened, closed, same, escaped, writes } };
    } finally { cdp.close(); }
  },

  // The thread follows a streaming answer, stays where the reader scrolled to, and follows again on the next message.
  'stick-to-bottom': async () => {
    const long = conversation('c-long', '長い会話', [U('まとめて'), A(MARKDOWN_ANSWER), U('もう一度'), A(MARKDOWN_ANSWER)]);
    const cdp = await openChat(routesFor([long]), { height: 700 });
    try {
      const openedAtBottom = await waitFor(cdp, atBottom, 5000);
      await evaluate(cdp, CONTROLLED_STREAM);
      await send(cdp, '続けて');
      await evaluate(cdp, `window.__chatPush([{ type: 'token', content: ${JSON.stringify(MARKDOWN_ANSWER)} }])`);
      await sleep(600);
      const followed = await evaluate(cdp, atBottom);
      // The reader scrolls up with the wheel: only that lets go of the bottom
      // (chat-stop-and-follow-2026-10-30.md CF1).
      const box = await evaluate(cdp, `(() => { const r = document.querySelector('[class*="_messageList_"]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      for (let i = 0; i < 6; i += 1) await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: box.x, y: box.y, deltaX: 0, deltaY: -1500 });
      await evaluate(cdp, `(() => { const t = document.querySelector('[class*="_messageList_"]'); t.scrollTop = 0; return true; })()`);
      await sleep(300);
      await evaluate(cdp, `window.__chatPush([{ type: 'token', content: ${JSON.stringify('\n\n' + MARKDOWN_ANSWER)} }])`);
      await sleep(800);
      const stayed = await evaluate(cdp, scrollTop);
      await jsClick(cdp, `document.querySelector('.chat-ctl-send-button-stop')`);
      const stopped = await waitFor(cdp, `!document.querySelector('.chat-ctl-send-button-stop')`, 20000);
      await sleep(500);
      await send(cdp, '次');
      await evaluate(cdp, `window.__chatPush([{ type: 'token', content: 'はい。' }])`);
      await sleep(600);
      const followedAgain = await evaluate(cdp, atBottom);
      return { ok: openedAtBottom && followed && stayed < 5 && stopped && followedAgain, detail: { openedAtBottom, followed, stayed, stopped, followedAgain } };
    } finally { cdp.close(); }
  },

  // A message the conversation refuses (a turn still running there) comes back into the box with the reason.
  'give-back': async () => {
    const refuse = async (url, request) => (url.pathname === '/api/fs/ai/chat' && request.method === 'POST'
      ? { status: 409, body: JSON.stringify({ error: 'turn_in_progress', message: 'busy' }) } : undefined);
    const cdp = await openChat(routesFor([runCodeConv], refuse));
    try {
      await evaluate(cdp, `(() => { const st = window.setTimeout; window.setTimeout = function (fn, ms, ...rest) { return ms === 7000 ? 0 : st.call(window, fn, ms, ...rest); }; return true; })()`);
      await send(cdp, '次の質問').catch(() => {});
      const back = await waitFor(cdp, `document.querySelector('[class*=composerInput]').value === '次の質問'`, 15000);
      const notice = await evaluate(cdp, `document.querySelector('[class*=composerNotice]')?.textContent || ''`);
      // The bubbles leave on the next frame (the thread's updates are applied once a frame).
      await waitFor(cdp, `document.querySelectorAll('[data-row-key]').length === 2`, 5000);
      const rows = await evaluate(cdp, `document.querySelectorAll('[data-row-key]').length`);
      const idle = await evaluate(cdp, `!document.querySelector('.chat-ctl-send-button-stop')`);
      return { ok: back && notice.length > 0 && rows === 2 && idle, detail: { back, notice, rows, idle } };
    } finally { cdp.close(); }
  },

  // The attach button's picker and a paste into the box both add chips; removing one takes it off.
  'picker-and-paste': async () => {
    const cdp = await openChat(routesFor([runCodeConv]));
    try {
      const { root } = await cdp.send('DOM.getDocument', { depth: -1 });
      const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '[class*=composerFrame] input[type=file]' });
      await cdp.send('DOM.setFileInputFiles', { nodeId, files: [S('photo.png')] });
      const picked = await waitFor(cdp, `document.querySelector('[class*=composerFrame]').textContent.includes('photo.png')`, 8000);
      await evaluate(cdp, `(() => { const dt = new DataTransfer(); dt.items.add(new File(['# メモ\\n'], 'メモ.md', { type: 'text/markdown' })); const e = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }); document.querySelector('[class*=composerInput]').dispatchEvent(e); return true; })()`);
      const pasted = await waitFor(cdp, `document.querySelector('[class*=composerFrame]').textContent.includes('メモ.md')`, 8000);
      const placeholder = await evaluate(cdp, `document.querySelector('[class*=composerInput]').placeholder`);
      await jsClick(cdp, `[...document.querySelectorAll('[class*=composerFrame] img[alt="photo.png"]')][0].parentElement.querySelector('button')`);
      const removed = await waitFor(cdp, `!document.querySelector('[class*=composerFrame]').textContent.includes('photo.png')`, 5000);
      const sendEnabled = await evaluate(cdp, `!document.querySelector('.chat-ctl-send-button').disabled`);
      return { ok: picked && pasted && removed && sendEnabled, detail: { picked, pasted, placeholder, removed, sendEnabled } };
    } finally { cdp.close(); }
  },

  // Execute settles the card and tells the model in a hidden turn; reject waits for that turn, then does the same.
  'approvals': async () => {
    const execute = async (url, request) => (url.pathname === '/api/fs/ai/operations/execute' && request.method === 'POST'
      ? json({ operation_result: { target: { path: '/docs/notes.md' } }, context: 'notes.md を直しました' }) : undefined);
    const cdp = await openChat(routesFor([opsConversation], execute));
    try {
      await evaluate(cdp, CONTROLLED_STREAM);
      const count = (label) => `[...document.querySelectorAll('[data-row-key] span')].filter((e) => e.textContent.trim() === ${JSON.stringify(label)}).length`;
      // A card that ran goes: its operation is its line (chat-media-output-and-noise-2026-10-28.md).
      const cards = `[...document.querySelectorAll('[data-row-key] button')].filter((b) => b.textContent.trim() === '実行').length`;
      const cardsBefore = await evaluate(cdp, cards);
      const rejectedBefore = await evaluate(cdp, count('却下しました'));
      await jsClick(cdp, `[...document.querySelectorAll('[data-row-key] button')].find((b) => b.textContent.trim() === '実行')`);
      const executed = await waitFor(cdp, `${cards} === ${cardsBefore - 1}`, 8000);
      const followUp = await waitFor(cdp, `(window.__chatBodies || []).some((b) => b.operation_followup && b.operation_followup.operation_id === 'op-1' && b.operation_followup.outcome === 'approved' && b.hidden_user_message === true)`, 8000);
      const rowsWhileFollowing = await evaluate(cdp, `document.querySelectorAll('[data-row-key]').length`);
      await jsClick(cdp, `[...document.querySelectorAll('[data-row-key] button')].find((b) => b.textContent.trim() === '却下')`);
      const rejected = await waitFor(cdp, `${count('却下しました')} === ${rejectedBefore + 1}`, 5000);
      const waited = await evaluate(cdp, `!(window.__chatBodies || []).some((b) => b.operation_followup && b.operation_followup.outcome === 'rejected')`);
      await evaluate(cdp, `(window.__chatPush([{ type: 'token', content: '直しました。' }]), window.__chatClose(), true)`);
      const rejectFollowUp = await waitFor(cdp, `(window.__chatBodies || []).some((b) => b.operation_followup && b.operation_followup.operation_id === 'op-2' && b.operation_followup.outcome === 'rejected')`, 8000);
      return { ok: executed && followUp && rowsWhileFollowing === 2 && rejected && waited && rejectFollowUp, detail: { cardsBefore, executed, followUp, rowsWhileFollowing, rejected, waited, rejectFollowUp } };
    } finally { cdp.close(); }
  },

  // Opening a conversation whose turn is still running joins it: the server replays the events and the bubble fills.
  'join-running': async () => {
    const running = conversation('c-run', '途中の会話', [U('要約して'), A('', { status: 'streaming' })]);
    const events = [
      { type: 'thinking', step: 1, content: '議事録を読む。' },
      { type: 'tool_start', tool: 'search_files', call_id: 's1', step: 1, label: 'ファイル検索', detail: 'query="議事録"' },
      { type: 'tool_result', tool: 'search_files', call_id: 's1', step: 1, label: 'ファイル検索', detail: 'query="議事録"', summary: '1 件見つかりました', duration_ms: 120 },
      { type: 'token', content: '再生された答えです。' },
      { type: 'done' },
    ];
    let streams = 0;
    const replay = async (url) => {
      if (/\/api\/fs\/ai\/chat\/sessions\/c-run\/stream$/.test(url.pathname)) {
        streams += 1;
        return { status: 200, body: events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), contentType: 'text/event-stream' };
      }
      return undefined;
    };
    const cdp = await openChat(routesFor([running], replay));
    try {
      const filled = await waitFor(cdp, `[...document.querySelectorAll('[data-row-key]')].pop().textContent.includes('再生された答えです。')`, 10000);
      const card = await evaluate(cdp, `[...document.querySelectorAll('[data-row-key]')].pop().textContent.includes('query="議事録"')`);
      const settled = await waitFor(cdp, `!document.querySelector('.chat-ctl-send-button-stop') && !document.querySelector('[data-row-key] [class*="_spin_"]')`, 8000);
      return { ok: filled && card && settled && streams === 1, detail: { filled, card, settled, streams } };
    } finally { cdp.close(); }
  },

  // chat-answer-unboxed-thinking-ticker-2026-10-29.md: the user's words are a
  // bubble and an answer is not; the folded thinking is a window one row high
  // on the newest row written to its end, as wide as the answer whatever the
  // row says.
  'thinking-window-shows-finished-row': async () => {
    const cdp = await openChat(routesFor([runCodeConv]));
    try {
      await evaluate(cdp, CONTROLLED_STREAM);
      await send(cdp, '考えて');
      const card = `[...document.querySelectorAll('[data-row-key]')].at(-1).querySelector('[role=button][aria-expanded]')`;
      // The row in the window: its line, where it ends in the line, and
      // whether a row of the line sits on the window's top edge.
      const shown = `(() => {
        const frame = ${card}?.querySelector('[class*=ticker]');
        if (!frame) return null;
        const r = frame.getBoundingClientRect();
        const y = r.top + r.height / 2;
        const a = document.caretRangeFromPoint(r.left + 1, y), b = document.caretRangeFromPoint(r.right - 1, y);
        if (!a || !b || a.startContainer !== b.startContainer) return { width: Math.round(r.width), line: null };
        const range = document.createRange(); range.selectNodeContents(a.startContainer);
        const aligned = [...range.getClientRects()].some((rect) => Math.abs(rect.top - r.top) < 1.5);
        return { width: Math.round(r.width), line: a.startContainer.data, row: a.startContainer.data.slice(a.startOffset, b.startOffset), end: b.startOffset, aligned };
      })()`;
      const push = async (events) => { await evaluate(cdp, `(window.__chatPush(${JSON.stringify(events)}), true)`); await sleep(500); };
      const think = (content) => push([{ type: 'thinking', step: 1, content }]);
      const steps = {};

      // The first row is drawn as it is written.
      await think('はじめに');
      steps.first = await evaluate(cdp, shown);
      await think('要件を読む');
      steps.firstGrown = await evaluate(cdp, shown);
      // A line of several rows: the window holds a finished row, not the one being written.
      const long = 'ユーザーは答えの吹き出しを外し、考えている行を一行ずつ送りたいと言っている。'.repeat(8);
      await think(long);
      steps.long = await evaluate(cdp, shown);
      // The line ends: its last row is finished.
      await think('\n\n');
      steps.ended = await evaluate(cdp, shown);
      // A new line being written waits under the window.
      await think('つぎの行');
      steps.next = await evaluate(cdp, shown);
      // Another width wraps the rows anew; the window still sits on one.
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 1000, deviceScaleFactor: 1, mobile: false });
      await sleep(500);
      steps.narrow = await evaluate(cdp, shown);
      await cdp.send('Emulation.clearDeviceMetricsOverride');
      await sleep(500);
      // A third line: the first leaves the reel, and the window stays on the finished second.
      await think('\n三つめの行');
      steps.third = await evaluate(cdp, shown);
      // A call follows: the thinking is over, and shows its last row.
      await push([{ type: 'tool_start', tool: 'search_files', call_id: 's1', step: 1, label: 'ファイル検索', detail: 'query="吹き出し"' }]);
      steps.over = await evaluate(cdp, shown);
      if (process.env.SHOT) { const { shot } = await import('../lib.mjs'); await shot(cdp, 'thinking-window'); }

      const looks = await evaluate(cdp, `(() => {
        const rows = [...document.querySelectorAll('[data-row-key]')];
        const user = rows.at(-2).querySelector('[class*="_messageBubble_"]'), answer = rows.at(-1).querySelector('.chat-md');
        const style = (e) => { const s = getComputedStyle(e); return { border: s.borderTopWidth, background: s.backgroundColor }; };
        const row = rows.at(-1).getBoundingClientRect(), column = answer.parentElement.getBoundingClientRect();
        return { user: style(user), answer: style(answer), answerReachesEnd: Math.abs(row.right - column.right) < 1 };
      })()`);
      await push([{ type: 'tool_result', tool: 'search_files', call_id: 's1', step: 1, label: 'ファイル検索', detail: 'query="吹き出し"', summary: '0 件', duration_ms: 10 }, { type: 'token', content: '終わりです。' }, { type: 'done' }]);
      await evaluate(cdp, `(window.__chatClose(), true)`);

      const firstLine = `はじめに要件を読む${long}`;
      const ok = steps.first?.row === 'はじめに' && steps.firstGrown?.row === 'はじめに要件を読む'
        && steps.long?.line === firstLine && steps.long.end < firstLine.length && steps.long.row.length > 0 && steps.long.aligned
        && steps.long.width === steps.first.width
        && steps.ended?.line === firstLine && steps.ended.end === firstLine.length && steps.ended.aligned
        && steps.next?.line === firstLine && steps.next.end === firstLine.length
        && steps.narrow?.line === firstLine && steps.narrow.end === firstLine.length && steps.narrow.aligned
        && steps.third?.row === 'つぎの行' && steps.third.aligned
        && steps.over?.row === '三つめの行' && steps.over.aligned
        && looks.user.border === '1px' && looks.answer.border === '0px' && looks.answer.background === 'rgba(0, 0, 0, 0)' && looks.answerReachesEnd;
      return { ok, detail: { ...steps, looks } };
    } finally { cdp.close(); }
  },

  // The copy button firms up under the pointer.
  'hover-copy': async () => {
    const cdp = await openChat(routesFor([runCodeConv]));
    try {
      const btn = `document.querySelector('[data-row-key] button[aria-label="コピー"]')`;
      const rest = await evaluate(cdp, `(() => { const s = getComputedStyle(${btn}); return [s.backgroundColor, s.color, s.borderRadius]; })()`);
      const box = await evaluate(cdp, `(() => { const r = ${btn}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
      await sleep(400);
      const hover = await evaluate(cdp, `(() => { const s = getComputedStyle(${btn}); return [s.backgroundColor, s.color, s.borderRadius]; })()`);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
      await sleep(400);
      const back = await evaluate(cdp, `(() => { const s = getComputedStyle(${btn}); return [s.backgroundColor, s.color, s.borderRadius]; })()`);
      const ok = hover[0] !== rest[0] && hover[1] !== rest[1] && back[0] === rest[0] && back[1] === rest[1];
      return { ok, detail: { rest, hover, back } };
    } finally { cdp.close(); }
  },

  // In the file preview's chat (Ctrl+L), Escape closes the open model menu only.
  'model-menu-escape-in-preview': async () => {
    const files = makeInodes([{ name: 'photo.png', path: S('photo.png') }]);
    const cdp = await launch({ dir: OUT, width: 1440, height: 1000 });
    try {
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('rag-theme', '${process.env.THEME || 'dark'}'); localStorage.setItem('i18nextLng', 'ja'); localStorage.setItem('rag-ui-language', 'ja'); } catch (e) {}` });
      await mockApi(cdp, { inodesByParent: { 1: files }, shell: SHELL, routes: async (url, request) => {
        const p = url.pathname;
        if (p === '/api/fs/ai/status') return json(AI_STATUS);
        if (p === '/api/fs/ai/chat/sessions' && request.method === 'GET') return json({ sessions: [] });
        if (p === '/api/fs/ai/chat/sessions' && request.method === 'POST') return json(conversation('c-new', '', []).summary);
        if (/\/photos\/assets\/by-file\//.test(p)) return json({ error: 'not_found' }, 404);
        return undefined;
      } });
      await cdp.send('Page.navigate', { url: APP + '/' });
      if (!(await waitFor(cdp, `!!(${byText('photo.png')})`, 30000))) throw new Error('list not ready');
      await dblclick(cdp, byText('photo.png'));
      if (!(await waitFor(cdp, `!!document.querySelector('.full-preview-card')`, 15000))) throw new Error('preview did not open');
      await sleep(1000);
      await key(cdp, 'l', 'KeyL', 76, 2);
      const panel = await waitFor(cdp, `!!document.querySelector('button[class*="_chip_"][aria-haspopup="menu"]')`, 15000);
      if (!panel) { const { shot } = await import('./lib.mjs'); await shot(cdp, 'menu-debug'); return { ok: false, detail: { panel, text: (await evaluate(cdp, 'document.body.innerText')).slice(0, 400), errors: cdp.errors().slice(0, 3) } }; }
      await sleep(600);
      await click(cdp, `document.querySelector('button[class*="_chip_"][aria-haspopup="menu"]')`);
      const menu = await waitFor(cdp, `!!document.querySelector('[class*=modelMenu]')`, 5000);
      // The menu takes the focus a frame after it is drawn; the host leaves Escape to the chat by where the focus is (RagSystemChat/chatKeys.ts).
      await waitFor(cdp, `!!document.activeElement?.closest('[class*=modelMenu]')`, 3000);
      await key(cdp, 'Escape', 'Escape', 27);
      await sleep(600);
      const menuGone = await evaluate(cdp, `!document.querySelector('[class*=modelMenu]')`);
      const previewOpen = await evaluate(cdp, `!!document.querySelector('.full-preview-card')`);
      const panelOpen = await evaluate(cdp, `!!document.querySelector('button[class*="_chip_"][aria-haspopup="menu"]')`);
      return { ok: panel && menu && menuGone && previewOpen && panelOpen, detail: { panel, menu, menuGone, previewOpen, panelOpen } };
    } finally { cdp.close(); }
  },

  // chat-history-light-2026-10-23.md: a long conversation opens on its newest
  // page at the bottom, and stays there while an answer streams in, though the
  // rows off screen are not drawn (their heights are guesses until they are).
  'long-opens-and-follows-at-the-bottom': async () => {
    const tall = (i) => Array.from({ length: 12 }, (_, line) => `${i}-${line}: 行が続く答え。`).join('\n\n');
    const msgs = Array.from({ length: 50 }, (_, i) => (i % 2 ? A(tall(i), { thinking: `考え ${i}\n最後の行 ${i}` }) : U(`質問 ${i}`)));
    const long = conversation('c-long', '長い会話', msgs);
    const cdp = await openChat(routesFor([long]));
    try {
      const openedAtBottom = await waitFor(cdp, atBottom, 8000);
      const tail = await evaluate(cdp, `[...document.querySelectorAll('[data-row-key]')].at(-1).textContent.includes('最後の行 49')`);
      await evaluate(cdp, CONTROLLED_STREAM);
      await send(cdp, '続けて');
      await evaluate(cdp, `(async () => { for (let i = 0; i < 400; i += 1) { window.__chatPush([{ type: 'token', content: i % 10 === 9 ? '\\n\\n' : '答えの続き。' }]); if (i % 20 === 19) await new Promise((r) => setTimeout(r, 16)); } return true; })()`);
      const followed = await waitFor(cdp, atBottom, 8000);
      await evaluate(cdp, `(window.__chatPush([{ type: 'done' }]), window.__chatClose(), true)`);
      return { ok: openedAtBottom && tail && followed, detail: { openedAtBottom, tail, followed } };
    } finally { cdp.close(); }
  },

  // chat-stop-and-follow-2026-10-30.md CF1: only the reader moving the list up
  // lets go of the bottom; going to the bottom again follows again.
  'reader-wheel-up-lets-go-of-the-bottom': async () => {
    const tall = (i) => Array.from({ length: 12 }, (_, line) => `${i}-${line}: 行が続く答え。`).join('\n\n');
    const msgs = Array.from({ length: 20 }, (_, i) => (i % 2 ? A(tall(i)) : U(`質問 ${i}`)));
    const cdp = await openChat(routesFor([conversation('c-wheel', '読み手の会話', msgs)]));
    try {
      await waitFor(cdp, atBottom, 8000);
      await evaluate(cdp, CONTROLLED_STREAM);
      await send(cdp, '続けて');
      const push = (n) => evaluate(cdp, `(async () => { for (let i = 0; i < ${n}; i += 1) { window.__chatPush([{ type: 'token', content: i % 5 === 4 ? '\\n\\n' : '答えの続き。' }]); if (i % 10 === 9) await new Promise((r) => setTimeout(r, 16)); } return true; })()`);
      await push(100);
      const followedFirst = await waitFor(cdp, atBottom, 8000);
      // The reader turns the wheel up over the list.
      const box = await evaluate(cdp, `(() => { const r = document.querySelector('[class*="_messageList_"]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: box.x, y: box.y, deltaX: 0, deltaY: -600 });
      await sleep(400);
      const left = await evaluate(cdp, scrollTop);
      await push(100);
      await sleep(600);
      const stayed = Math.abs((await evaluate(cdp, scrollTop)) - left) < 4;
      const notAtBottom = !(await evaluate(cdp, atBottom));
      // Back at the bottom (the reader's scroll), the next growth is followed again.
      await evaluate(cdp, `(() => { const t = document.querySelector('[class*="_messageList_"]'); t.scrollTop = t.scrollHeight; return true; })()`);
      await sleep(300);
      await push(100);
      const followedAgain = await waitFor(cdp, atBottom, 8000);
      await evaluate(cdp, `(window.__chatPush([{ type: 'done' }]), window.__chatClose(), true)`);
      return { ok: followedFirst && stayed && notAtBottom && followedAgain, detail: { followedFirst, stayed, notAtBottom, followedAgain } };
    } finally { cdp.close(); }
  },

  // chat-features-2026-10-22.md B: a file being written shows its file and the
  // lines so far, and the call's own card takes its place when it starts.
  'file-draft-card': async () => {
    const cdp = await openChat(routesFor([runCodeConv]));
    try {
      await evaluate(cdp, CONTROLLED_STREAM);
      await send(cdp, 'メモを書いて');
      await evaluate(cdp, `(window.__chatPush([
        { type: 'tool_draft', index: 0, tool: 'write_file', step: 1, lines: 0, bytes: 12 },
        { type: 'tool_draft', index: 0, tool: 'write_file', step: 1, lines: 40, bytes: 900, target: '/メモ/議事録.md' },
      ]), true)`);
      const text = `document.querySelector('[class*="_messageList_"]').innerText`;
      const growing = await waitFor(cdp, `${text}.includes('/メモ/議事録.md に書いています') && ${text}.includes('40 行')`, 5000);
      const cards = await evaluate(cdp, `[...document.querySelectorAll('[role=status]')].length`);
      await evaluate(cdp, `(window.__chatPush([
        { type: 'tool_start', tool: 'write_file', call_id: 'w1', step: 1, label: 'write_file', detail: 'target=/メモ/議事録.md' },
      ]), true)`);
      const replaced = await waitFor(cdp, `!${text}.includes('に書いています') && ${text}.includes('ファイルを書く')`, 5000);
      await evaluate(cdp, `(window.__chatPush([{ type: 'token', content: '済み' }, { type: 'done' }]), window.__chatClose(), true)`);
      return { ok: growing && cards === 1 && replaced, detail: { growing, cards, replaced } };
    } finally { cdp.close(); }
  },

  // The page above is read when the reader scrolls to the top, with the
  // message that was first kept where it was on screen.
  'older-page-above': async () => {
    const newest = conversation('c-paged', '続きのある会話', Array.from({ length: 20 }, (_, i) => (i % 2 ? A(`答え ${i + 41}`) : U(`質問 ${i + 41}`))));
    newest.detail.has_more = true;
    const older = conversation('c-paged', '続きのある会話', Array.from({ length: 10 }, (_, i) => (i % 2 ? A(`古い答え ${i}`) : U(`古い質問 ${i}`))));
    older.detail.messages.forEach((m, i) => { m.id = `old-${i}`; m.seq = i + 1; });
    let asked = null;
    const pages = async (url) => {
      if (url.pathname === '/api/fs/ai/chat/sessions/c-paged' && url.searchParams.get('before')) {
        asked = url.searchParams.get('before');
        return json(older.detail);
      }
      return undefined;
    };
    const cdp = await openChat(routesFor([newest], pages));
    try {
      const first = `[...document.querySelectorAll('[data-row-key]')].find((m) => m.textContent.includes('質問 41'))`;
      const button = await waitFor(cdp, `!!${byButtonText('前のメッセージを読み込む')}`, 5000);
      // Scrolling to the top reads the page by itself (the button is for a reader who does not scroll).
      const topBefore = await evaluate(cdp, `(() => { document.querySelector('[class*="_messageList_"]').scrollTop = 0; return ${first}.getBoundingClientRect().top; })()`);
      const loaded = await waitFor(cdp, `[...document.querySelectorAll('[data-row-key]')][0].textContent.includes('古い質問 0')`, 5000);
      await sleep(300);
      const topAfter = await evaluate(cdp, `${first}.getBoundingClientRect().top`);
      const buttonGone = await evaluate(cdp, `!${byButtonText('前のメッセージを読み込む')}`);
      const kept = Math.abs(topAfter - topBefore) < 60;
      return { ok: button && loaded && asked === 'c-paged-m1' && kept && buttonGone, detail: { button, loaded, asked, topBefore, topAfter, buttonGone } };
    } finally { cdp.close(); }
  },

  // A stored card the server cut says so, and its button puts the whole item back.
  'abridged-card-loads-whole': async () => {
    const cut = conversation('c-cut', '長い出力', [
      U('計算して'),
      A('出力は長いです。', { tool_trace: [{ type: 'tool_result', tool: 'run_code', call_id: 'r1', step: 1, label: 'run_code', code: 'print(1)', content: '先頭だけ', abridged: true, abridged_chars: 5000 }] }),
    ]);
    const whole = async (url) => {
      if (/\/messages\/c-cut-m2\/details$/.test(url.pathname) && url.searchParams.get('part') === 'trace') {
        return json({ tool_trace: [{ type: 'tool_result', tool: 'run_code', call_id: 'r1', step: 1, label: 'run_code', code: 'print(1)', content: '先頭だけではない全文の出力' }] });
      }
      return undefined;
    };
    const cdp = await openChat(routesFor([cut], whole));
    try {
      await jsClick(cdp, traceLine('コードを実行'));
      const note = await waitFor(cdp, `document.querySelector('[class*="_messageList_"]').innerText.includes('以下略 (5000 字)')`, 5000);
      await jsClick(cdp, byButtonText('全文を読み込む'));
      const gone = await waitFor(cdp, `!document.querySelector('[class*="_messageList_"]').innerText.includes('以下略')`, 5000);
      const full = await waitFor(cdp, `document.querySelector('[class*="_messageList_"]').innerText.includes('先頭だけではない全文の出力')`, 5000);
      return { ok: note && gone && full, detail: { note, gone, full } };
    } finally { cdp.close(); }
  },

  // T (10-24): a row that thinks and offers depths opens the chip on a slider
  // of its steps (off, then the depths); the pick rides in the request and
  // names itself on the chip.
  'thinking-depth-is-sent': async () => {
    const status = { ...AI_STATUS, models: { chat: { ...AI_STATUS.models.chat, available: AI_STATUS.models.chat.available.map((row, index) => (
      index === 0 ? { ...row, thinking: 'toggle', thinking_levels: ['low', 'medium', 'high', 'xhigh', 'max'], thinking_level: 'medium', images: false, reachable: true } : { ...row, thinking: null, thinking_levels: [], thinking_level: null, images: null, reachable: true })) } } };
    const extra = (url) => (url.pathname === '/api/fs/ai/status' ? json(status) : undefined);
    const cdp = await openChat(routesFor([runCodeConv], extra));
    try {
      if (process.env.NARROW) { await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await sleep(800); }
      await evaluate(cdp, CONTROLLED_STREAM);
      const chip = `document.querySelector('button[class*="_chip_"][aria-haspopup="menu"]')`;
      await waitFor(cdp, `!!(${chip})?.querySelector('[class*=chipEffort]')`, 8000);
      await sleep(300); // the first answers are still arriving, and a menu opened within milliseconds of the chip closes again
      // The chip grows and shrinks with the depth's word, but the buttons on
      // the bar's left stay where they are (chat-composer-narrow-bar-2026-10-29.md).
      const icons = `[...document.querySelectorAll('[class*=composerBar] > [class*="_composerIcon_"], [class*=composerBar] > [class*="_modeChip_"]')].map((el) => { const r = el.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.width)].join(':'); }).join(' ')`;
      const iconsBefore = await evaluate(cdp, icons);
      await jsClick(cdp, chip);
      const slider = `document.querySelector('[class*=modelMenu] input[type="range"]')`;
      const shown = await waitFor(cdp, `!!(${slider})`, 4000);
      const range = await evaluate(cdp, `[${slider}.max, ${slider}.value, ${slider}.getAttribute('aria-valuetext')]`);
      if (process.env.SHOT) { const { shot } = await import('../lib.mjs'); await shot(cdp, 'thinking-slider'); }
      await evaluate(cdp, `(() => { const el = ${slider}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '5'); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      const label = await evaluate(cdp, `${slider}.getAttribute('aria-valuetext')`);
      if (process.env.SHOT) { const { shot } = await import('../lib.mjs'); await shot(cdp, 'thinking-slider-max'); }
      const chipText = await evaluate(cdp, `${chip}.querySelector('[class*=chipEffort]')?.textContent ?? ''`);
      const iconsAfter = await evaluate(cdp, icons);
      const kept = await evaluate(cdp, `localStorage.getItem(Object.keys(localStorage).find((k) => k.startsWith('aiChat.thinkingLevel')) || '')`);
      await key(cdp, 'Escape', 'Escape', 27);
      await send(cdp, '深く考えて');
      const body = await evaluate(cdp, `(window.__chatBodies || [])[0] || null`);
      // While it answers the menu still opens, says the pick is for the next
      // message, and a pick goes with the next one (U1).
      await jsClick(cdp, chip);
      const whileAnswering = await waitFor(cdp, `!!(${slider}) && document.querySelector('[class*=modelMenu]').textContent.includes('次のメッセージから')`, 4000);
      if (process.env.SHOT) { const { shot } = await import('../lib.mjs'); await shot(cdp, 'thinking-while-answering'); }
      await evaluate(cdp, `(() => { const el = ${slider}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '0'); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      const chipOff = await evaluate(cdp, `${chip}.querySelector('[class*=chipEffort]')?.textContent ?? ''`);
      const iconsOff = await evaluate(cdp, icons);
      const ok = shown && range.join(',') === '5,2,中' && label === '最大' && chipText === '最大' && kept === 'max' && body?.thinking_level === 'max' && body?.thinking === true
        && whileAnswering && chipOff === 'Thinking なし' && iconsBefore === iconsAfter && iconsBefore === iconsOff;
      return { ok, detail: { shown, range, label, chipText, chipOff, kept, thinking: body?.thinking, level: body?.thinking_level, whileAnswering, icons: [iconsBefore, iconsAfter, iconsOff] } };
    } finally { cdp.close(); }
  },

  // ai-feature-availability-2026-10-27.md: without a whisper that answers
  // the microphone is not there; without it or the speech engine the empty
  // box's button is the send button, off. The guide tells only of the tools
  // the chat is given.
  'voice-unavailable': async () => {
    const engine = { available: true, about: null, voices: [{ id: 'jf_alpha', name: 'alpha', lang: 'ja' }] };
    const mic = `!!document.querySelector('button[aria-label="押している間、声を録音"]')`;
    const sendButton = `document.querySelector('.chat-ctl-send-button')`;
    const greySend = `${sendButton}.getAttribute('aria-label') === '送信' && ${sendButton}.disabled`;
    const look = async (status, names) => {
      const capabilities = names ? { ...CAPABILITIES, tools: { ...CAPABILITIES.tools, names } } : CAPABILITIES;
      const extra = (url) => (url.pathname === '/api/fs/ai/status' ? json(status) : url.pathname === '/api/fs/ai/speech/engine' ? json(engine) : url.pathname === '/api/fs/ai/chat/capabilities' ? json(capabilities) : undefined);
      const cdp = await openChat(routesFor([runCodeConv], extra));
      try {
        await waitFor(cdp, `!!(${sendButton})`, 8000);
        await sleep(600);
        await jsClick(cdp, byButtonText('できること'));
        await waitFor(cdp, `(document.querySelector('[class*=capabilityGuide]')?.textContent ?? '').includes('添付ファイル')`, 4000);
        const guide = await evaluate(cdp, `document.querySelector('[class*=capabilityGuide]').textContent`);
        return { mic: await evaluate(cdp, mic), greySend: await evaluate(cdp, greySend), imageGuide: guide.includes('画像生成'), musicGuide: guide.includes('音楽生成'), guide: guide.slice(0, 300) };
      } finally { cdp.close(); }
    };
    const noWhisper = await look({ ...AI_STATUS, voice_input: false }, ['search_rag', 'generate_music']);
    const all = [...CAPABILITIES.tools.names, 'generate_music'];
    const noSpeech = await look({ ...AI_STATUS, speech_output: false }, all);
    const both = await look(AI_STATUS, all);
    const ok = !noWhisper.mic && noWhisper.greySend && !noWhisper.imageGuide && noWhisper.musicGuide
      && noSpeech.mic && noSpeech.greySend
      && both.mic && !both.greySend && both.imageGuide && both.musicGuide;
    return { ok, detail: { noWhisper, noSpeech, both } };
  },

  // chat-voice-call-2026-10-24.md: the empty box's send button opens the
  // spoken conversation, which takes the place of the thread and the box as
  // a call; it thinks "off" until told otherwise, for the call only.
  // chat-files-2026-10-30.md U6c: a file of the conversation is saved into a
  // folder the user picks, by the file's own id; the answer is said beside
  // the button (where it went, or why not), and a refused save says so.
  'file-saves-into-a-folder': async () => {
    const conv = conversation('c-save', '画像の保存', [
      U('この画像を見て', { attachments: [{ id: 'att-photo', kind: 'image', name: '街.jpg', mime: 'image/jpeg', size: 40525 }] }),
      A('見ました。'),
    ]);
    const saved = [];
    let refuse = false;
    const extra = (url, request) => {
      if (request.method === 'POST' && url.pathname === '/api/fs/ai/chat/sessions/c-save/attachments/att-photo/save') {
        saved.push(JSON.parse(request.postData || '{}'));
        return refuse ? json({ error: 'forbidden', message: 'Write access denied' }, 403) : json({ path: '/docs/街.jpg', filename: '街.jpg', is_dir: false });
      }
    };
    const folders = makeInodes([{ name: 'docs', kind: 'Directory', id: 900 }]);
    const cdp = await openChat(routesFor([conv], extra), { inodes: folders });
    try {
      const button = `document.querySelector('button[aria-label="「街.jpg」をフォルダに保存"]')`;
      const offered = await waitFor(cdp, `!!(${button})`, 10000);
      const pick = async () => {
        await jsClick(cdp, button);
        if (!(await waitFor(cdp, `!!(${byText('docs')})`, 10000))) return false;
        await jsClick(cdp, byText('docs'));
        await jsClick(cdp, byButtonText('ここに保存'));
        return true;
      };
      const picked = offered && (await pick());
      const said = await waitFor(cdp, `document.querySelector('[data-row-key] [role="status"]')?.textContent.includes('/docs/街.jpg に保存しました')`, 8000);
      if (process.env.SHOT) await (await import('../lib.mjs')).shot(cdp, 'file-saved');
      const body = saved[0];
      refuse = true;
      const pickedAgain = await pick();
      const refused = await waitFor(cdp, `document.querySelector('[data-row-key] [role="status"]')?.textContent.includes('保存できませんでした')`, 8000);
      const closed = await evaluate(cdp, `!document.querySelector('[role="dialog"]')`);
      return { ok: offered && picked && said && body?.parent_path === '/docs' && pickedAgain && refused && closed && saved.length === 2, detail: { offered, picked, said, body, pickedAgain, refused, closed, saved: saved.length } };
    } finally { cdp.close(); }
  },

  // chat-camera-text-2026-10-30.md: the words a camera frame showed are
  // folded under its marker in the user's bubble, and the user can delete them
  // (the server drops them from the stored conversation; here the mock says so).
  'camera-words-fold-and-delete': async () => {
    const conv = conversation('c-cam', 'カメラ', [
      U('これは?', { attachments: [{ id: 'att-cam', kind: 'text', name: 'camera-frame', mime: 'application/x-camera-frame', size: 0, preview: '机の上に赤いマグカップ' }] }),
      A('マグカップです。'),
    ]);
    const deleted = [];
    const extra = (url, request) => {
      if (request.method === 'DELETE' && url.pathname === '/api/fs/ai/chat/sessions/c-cam/attachments/att-cam/camera-words') {
        deleted.push(url.pathname);
        return { status: 204, body: '' };
      }
    };
    const cdp = await openChat(routesFor([conv], extra));
    try {
      const folded = await waitFor(cdp, `!!document.querySelector('[data-row-key] details') && document.querySelector('[data-row-key] details').textContent.includes('机の上に赤いマグカップ')`, 10000);
      const closed = await evaluate(cdp, `!document.querySelector('[data-row-key] details').open`);
      await jsClick(cdp, `document.querySelector('[data-row-key] details summary')`);
      if (process.env.SHOT) await (await import('../lib.mjs')).shot(cdp, 'camera-words');
      await jsClick(cdp, `document.querySelector('button[aria-label="見えたものの文を消す"]')`);
      const gone = await waitFor(cdp, `!document.querySelector('[data-row-key] details') && !document.body.textContent.includes('赤いマグカップ')`, 8000);
      const marker = await evaluate(cdp, `document.body.textContent.includes('カメラ・画面の画像 (保存なし)')`);
      return { ok: folded && closed && gone && marker && deleted.length === 1, detail: { folded, closed, gone, marker, deleted: deleted.length } };
    } finally { cdp.close(); }
  },

  // After an answer read to its end, the box offers the next message faintly and Tab takes it
  // (chat-input-suggestion-2026-11-28.md). Opening a conversation asks nothing; a long suggestion
  // is not cut off, and on a narrow screen its key stays as a button.
  'input-suggestion': async () => {
    const SUGGESTION = '京都の観光プランをもう少し詳しくして、午後に行ける美術館と夕食のおすすめも足してくれませんか?';
    const SHOT = process.env.SHOT ? (await import('../lib.mjs')).shot : async () => undefined;
    let asked = 0;
    const extra = (url, request) => {
      if (/^\/api\/fs\/ai\/chat\/sessions\/[^/]+\/suggestion$/.test(url.pathname) && request.method === 'POST') {
        asked += 1;
        return json({ suggestion: SUGGESTION });
      }
      return undefined;
    };
    const cdp = await openChat(routesFor([runCodeConv], extra));
    try {
      const box = `document.querySelector('[class*=composerInput]')`;
      const keyButton = `document.querySelector('button[aria-label="次の入力の候補を入れる (Tab)"]')`;
      // Whether the box is tall enough for the suggestion as text (the placeholder is not measured by the browser).
      const fits = `(() => { const t = ${box}; const h = t.clientHeight; t.value = ${JSON.stringify(SUGGESTION)}; const need = t.scrollHeight; t.value = ''; return need <= h + 1; })()`;
      const openedAsksNothing = asked === 0;
      await evaluate(cdp, CONTROLLED_STREAM);
      await evaluate(cdp, `(${box}.focus(), true)`);
      await cdp.send('Input.insertText', { text: '明日の京都の観光プランを考えて' });
      await key(cdp, 'Enter', 'Enter', 13);
      if (!(await waitFor(cdp, `(window.__chatBodies || []).length === 1`, 8000))) throw new Error('not sent');
      await sleep(200);
      await evaluate(cdp, `(window.__chatPush([{ type: 'token', content: '午前は清水寺、午後は伏見稲荷です。' }]), window.__chatClose(), true)`);
      const offered = await waitFor(cdp, `${box}.placeholder === ${JSON.stringify(SUGGESTION)} && !!${keyButton}`, 8000);
      const wideFits = await evaluate(cdp, fits);
      await SHOT(cdp, 'input-suggestion-wide');
      // A narrow screen: the box grows to the whole suggestion, the key keeps its icon.
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 400, height: 860, deviceScaleFactor: 2, mobile: true });
      const narrowOffered = await waitFor(cdp, `${box}.placeholder === ${JSON.stringify(SUGGESTION)} && !!${keyButton}`, 5000);
      await sleep(300);
      const narrowFits = await evaluate(cdp, fits);
      const narrowLines = await evaluate(cdp, `Math.round(${box}.clientHeight / parseFloat(getComputedStyle(${box}).lineHeight))`);
      const keyShown = await evaluate(cdp, `(() => { const r = ${keyButton}.getBoundingClientRect(); return r.width > 0 && r.right <= window.innerWidth; })()`);
      await SHOT(cdp, 'input-suggestion-narrow');
      await cdp.send('Emulation.clearDeviceMetricsOverride');
      await waitFor(cdp, `!!${keyButton}`, 5000);
      // Tab takes it into the box.
      await evaluate(cdp, `(${box}.focus(), true)`);
      await key(cdp, 'Tab', 'Tab', 9);
      const taken = await waitFor(cdp, `${box}.value === ${JSON.stringify(SUGGESTION)} && document.activeElement === ${box} && !${keyButton}`, 4000);
      const ok = openedAsksNothing && offered && wideFits && narrowOffered && narrowFits && keyShown && taken && asked === 1;
      return { ok, detail: { openedAsksNothing, offered, wideFits, narrowOffered, narrowFits, narrowLines, keyShown, taken, asked } };
    } finally { cdp.close(); }
  },

  // A schedule's form says what a run does without asking and lets places, or everything, be
  // written (schedule-unattended-access-2026-11-28.md); the list says each one's permissions.
  'schedule-permissions': async () => {
    const SHOT = process.env.SHOT ? (await import('../lib.mjs')).shot : async () => undefined;
    const schedule = {
      id: 'sch_1', session_id: 'c-code', title: '朝のまとめ', prompt: 'メモを整理して', repeat: 'daily', at: null, time: '07:00', weekdays: [], every_hours: null,
      time_zone: 'Asia/Tokyo', model_id: null, enabled: true, next_run_at: 1795500000, last_run_at: null, last_status: null, last_error: null, created_at: 1, updated_at: 1,
      writable_places: ['/メモ'],
    };
    const sent = [];
    const extra = async (url, request) => {
      if (url.pathname === '/api/fs/ai/chat/schedules' && request.method === 'GET') return json({ schedules: [schedule], allowed: true, max: 20, unattended: true });
      if (url.pathname === '/api/fs/ai/chat/schedules/sch_1' && request.method === 'PUT') {
        sent.push(JSON.parse(request.postData || '{}'));
        return json({ schedules: [schedule], allowed: true, max: 20, unattended: true });
      }
      return undefined;
    };
    const folders = makeInodes([{ name: 'docs', kind: 'Directory', id: 900 }]);
    const cdp = await openChat(routesFor([runCodeConv], extra), { inodes: folders });
    try {
      await jsClick(cdp, byButtonText('定期実行'));
      const listed = await waitFor(cdp, `[...document.querySelectorAll('[role=dialog] li')].some((li) => li.textContent.includes('次のフォルダの中だけ書き込み・削除・移動を許す: /メモ'))`, 8000);
      await jsClick(cdp, `document.querySelector('[role=dialog] li button[aria-label="直す"]')`);
      const explained = await waitFor(cdp, `document.querySelector('[role=dialog]').textContent.includes('予定は、あなたが画面にいなくても確認なしで動きます')`, 4000);
      const radios = `[...document.querySelectorAll('[role=dialog] input[type=radio][name$="-access"]')]`;
      const placesChosen = await evaluate(cdp, `${radios}.map((r) => r.checked).join()`);
      await SHOT(cdp, 'schedule-permissions-places');
      // The app's picker opens over the dialog; Escape closes only the picker, and a pick adds the place.
      const pickButton = byButtonText('フォルダを選ぶ');
      await jsClick(cdp, pickButton);
      const pickerOpen = await waitFor(cdp, `!!(${byText('docs')})`, 10000);
      await key(cdp, 'Escape', 'Escape', 27);
      const escapeKeptForm = await waitFor(cdp, `!(${byText('docs')}) && !!document.querySelector('[role=dialog] input[type=radio][name$="-access"]')`, 3000);
      await jsClick(cdp, pickButton);
      await waitFor(cdp, `!!(${byText('docs')})`, 10000);
      await jsClick(cdp, byText('docs'));
      await jsClick(cdp, byButtonText('許す'));
      const added = await waitFor(cdp, `[...document.querySelectorAll('[role=dialog] li span')].some((span) => span.textContent === '/docs') && !!document.querySelector('[role=dialog] input[type=radio][name$="-access"]')`, 4000);
      await SHOT(cdp, 'schedule-permissions-picked');
      await jsClick(cdp, `[...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim() === '保存')`);
      for (let i = 0; i < 40 && sent.length === 0; i += 1) await sleep(100);
      const savedPlaces = JSON.stringify(sent[0]?.writable_places);
      if (!(await waitFor(cdp, `!!document.querySelector('[role=dialog] li button[aria-label="直す"]')`, 4000))) {
        return { ok: false, detail: { sent, dialogs: await evaluate(cdp, `[...document.querySelectorAll('[role=dialog]')].map((d) => d.textContent.slice(0, 200))`) } };
      }
      await jsClick(cdp, `document.querySelector('[role=dialog] li button[aria-label="直す"]')`);
      await waitFor(cdp, `!!document.querySelector('[role=dialog] input[type=radio][name$="-access"]')`, 3000);
      await jsClick(cdp, `${radios}[2]`);
      const warned = await waitFor(cdp, `document.querySelector('[role=dialog]').textContent.includes('フルアクセスでは')`, 3000);
      await SHOT(cdp, 'schedule-permissions-full');
      await jsClick(cdp, `[...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim() === '保存')`);
      for (let i = 0; i < 40 && sent.length < 2; i += 1) await sleep(100);
      const ok = listed && explained && placesChosen === 'false,true,false' && pickerOpen && escapeKeptForm && added && savedPlaces === '["/メモ","/docs"]' && warned && JSON.stringify(sent[1]?.writable_places) === '["/"]';
      return { ok, detail: { listed, explained, placesChosen, pickerOpen, escapeKeptForm, added, savedPlaces, warned, full: sent[1]?.writable_places, errors: cdp.errors().slice(0, 3) } };
    } finally { cdp.close(); }
  },

  // The schedules' dialog on a phone: nothing is wider than the screen, in the list or the form
  // (schedule-edit-model-phone-2026-11-29.md).
  'schedule-dialog-phone': async () => {
    const SHOT = process.env.SHOT ? (await import('../lib.mjs')).shot : async () => undefined;
    const schedule = {
      id: 'sch_1', session_id: 'c-code', title: '毎朝のテクノロジーニュースのまとめと、気になる論文の要約', prompt: '今日のテクノロジーのニュースを 3 つ、1 行ずつにまとめて。https://example.com/a/very/long/path/that/does/not/break/anywhere/at/all',
      repeat: 'weekly', at: null, time: '07:00', weekdays: [0, 1, 2, 3, 4], every_hours: null, time_zone: 'America/Argentina/ComodRivadavia', model_id: null, enabled: true,
      next_run_at: 1795500000, last_run_at: 1795400000, last_status: 'ok', last_error: '確認待ちの操作が 2 件あります。会話を開いて確かめてください。', created_at: 1, updated_at: 1,
      writable_places: ['/メモ/とても長いフォルダの名前がここに続いていて画面の幅を超えてしまうかもしれない/2026'],
    };
    const extra = async (url, request) => {
      if (url.pathname === '/api/fs/ai/chat/schedules' && request.method === 'GET') return json({ schedules: [schedule], allowed: true, max: 20, unattended: true });
      return undefined;
    };
    const routes = routesFor([runCodeConv], extra);
    const width = Number(process.env.PHONE_WIDTH || 360);
    const cdp = await launch({ dir: OUT, width, height: 780, mobile: true });
    try {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 780, deviceScaleFactor: 2, mobile: true });
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('rag-theme', 'dark'); localStorage.setItem('i18nextLng', 'ja'); localStorage.setItem('rag-ui-language', 'ja'); } catch (e) {}` });
      await mockApi(cdp, { inodesByParent: { 1: [] }, shell: SHELL, routes });
      await cdp.send('Page.navigate', { url: APP + '/chat/c-code' });
      if (!(await waitFor(cdp, `document.querySelectorAll('[data-row-key]').length >= 2`, 40000))) throw new Error('chat not ready');
      await jsClick(cdp, `document.querySelector('button[aria-label="会話一覧を開く"], button[aria-label="会話の一覧"]') || [...document.querySelectorAll('header button, button')].find((b) => /会話/.test(b.getAttribute('aria-label') || ''))`);
      if (!(await waitFor(cdp, `!!(${byButtonText('定期実行')})`, 8000))) throw new Error('no schedules button: ' + (await evaluate(cdp, `[...document.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') || b.textContent.trim()).join('|')`)));
      await jsClick(cdp, byButtonText('定期実行'));
      await waitFor(cdp, `!![...document.querySelectorAll('[role=dialog]')].find((d) => d.querySelector('h3')?.textContent === '定期実行')?.querySelector('li')`, 8000);
      await sleep(500);
      // What is wider than the screen, and what does not show at all (cut by the screen's foot).
      const D = `[...document.querySelectorAll('[role=dialog]')].find((d) => d.querySelector('h3')?.textContent === '定期実行')`;
      const wide = `(() => { const w = window.innerWidth, h = window.innerHeight; const d = ${D}; if (!d) return ['no dialog']; const out = []; const dr = d.getBoundingClientRect(); if (dr.bottom > h + 0.5 || dr.top < -0.5) out.push('dialog ' + Math.round(dr.top) + '..' + Math.round(dr.bottom) + ' of ' + h); for (const el of d.querySelectorAll('*')) { const r = el.getBoundingClientRect(); if (r.width > 0 && (r.right > w + 0.5 || r.left < -0.5)) out.push(el.tagName + '.' + String(el.className).slice(0, 40) + ' ' + Math.round(r.left) + '..' + Math.round(r.right)); } for (const el of d.querySelectorAll('*:not(input):not(textarea)')) { if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible') out.push('scrolls sideways: ' + el.tagName + '.' + String(el.className).slice(0, 30)); } return out.slice(0, 12); })()`;
      const listOut = await evaluate(cdp, wide);
      await SHOT(cdp, 'schedule-phone-list');
      await jsClick(cdp, `${D}.querySelector('li button[aria-label="直す"]')`);
      await waitFor(cdp, `!!${D}.querySelector('input[type=radio][name$="-access"]')`, 3000);
      await sleep(300);
      const formOut = await evaluate(cdp, wide);
      await SHOT(cdp, 'schedule-phone-form');
      // Each repeat brings its own field (a date and time, a time, a number): none is wider than the screen.
      const repeats = {};
      for (const [at, name] of [[0, 'once'], [3, 'hourly'], [1, 'daily']]) {
        await jsClick(cdp, `${D}.querySelectorAll('input[type=radio][name$="-repeat"]')[${at}]`);
        await sleep(200);
        const out = await evaluate(cdp, wide);
        if (out.length) repeats[name] = out;
        if (name === 'once') await SHOT(cdp, 'schedule-phone-once');
      }
      formOut.push(...Object.entries(repeats).map(([name, out]) => `${name}: ${out.join(' / ')}`));
      // The model's field, open: its list stays on the screen.
      await jsClick(cdp, `[...${D}.querySelectorAll('button')].find((b) => b.textContent.includes('チャットの既定'))`);
      await sleep(200);
      const listOpen = await evaluate(cdp, wide);
      if (listOpen.length) formOut.push('model list: ' + listOpen.join(' / '));
      await SHOT(cdp, 'schedule-phone-model');
      await key(cdp, 'Escape', 'Escape', 27);
      await evaluate(cdp, `(${D}.querySelector('[class*=_body_]').scrollTop = 99999, true)`);
      await sleep(200);
      const saveShown = await evaluate(cdp, `(() => { const b = [...${D}.querySelectorAll('button')].find((x) => x.textContent.trim() === '保存'); const r = b.getBoundingClientRect(); return r.bottom <= window.innerHeight && r.right <= window.innerWidth; })()`);
      await SHOT(cdp, 'schedule-phone-form-end');
      return { ok: listOut.length === 0 && formOut.length === 0 && saveShown, detail: { width, listOut, formOut, saveShown } };
    } finally { cdp.close(); }
  },

  'voice-call': async () => {
    const status = { ...AI_STATUS, models: { chat: { ...AI_STATUS.models.chat, available: AI_STATUS.models.chat.available.map((row, index) => (
      index === 0 ? { ...row, thinking: 'toggle', thinking_levels: ['low', 'medium', 'high'], thinking_level: 'medium', images: true, reachable: true } : { ...row, thinking: null, thinking_levels: [], thinking_level: null, images: null, reachable: true })) } } };
    const engine = { available: true, about: null, voices: [{ id: 'jf_alpha', name: 'alpha', lang: 'ja' }, { id: 'jm_kumo', name: 'kumo', lang: 'ja' }] };
    const extra = (url) => (url.pathname === '/api/fs/ai/status' ? json(status) : url.pathname === '/api/fs/ai/speech/engine' ? json(engine) : undefined);
    const cdp = await openChat(routesFor([runCodeConv], extra), { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
    const SHOT = process.env.SHOT ? (await import('../lib.mjs')).shot : async () => undefined;
    try {
      if (process.env.NARROW) { await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await sleep(800); }
      const sendButton = `document.querySelector('.chat-ctl-send-button')`;
      const rect = (expr) => `(() => { const r = (${expr}).getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width)]; })()`;
      const offered = await waitFor(cdp, `${sendButton}.getAttribute('aria-label') === '音声会話を始める' && !${sendButton}.disabled`, 8000);
      const sendAt = await evaluate(cdp, rect(sendButton));
      await jsClick(cdp, sendButton);
      const call = `document.querySelector('section[aria-label="音声会話"]')`;
      const opened = await waitFor(cdp, `!!(${call}) && !document.querySelector('[class*=composerInput]') && !document.querySelector('[class*="_messageList_"]')`, 8000);
      const listening = await waitFor(cdp, `${call}.textContent.includes('聞いています')`, 8000);
      // The end is where the button that opened the conversation was.
      const endButton = `${call}.querySelector('button[aria-label="終了"]')`;
      const endAt = await evaluate(cdp, rect(endButton));
      const chip = `${call}.querySelector('button[class*="_chip_"][aria-haspopup="menu"]')`;
      const thinkingOff = await evaluate(cdp, `${chip}.textContent.includes('Thinking なし')`);
      await SHOT(cdp, 'voice-call');
      await jsClick(cdp, chip);
      const slider = `document.querySelector('[class*=modelMenu] input[type="range"]')`;
      const sliderShown = await waitFor(cdp, `!!(${slider})`, 4000);
      await evaluate(cdp, `(() => { const el = ${slider}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '3'); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await SHOT(cdp, 'voice-call-thinking');
      await key(cdp, 'Escape', 'Escape', 27);
      const thinkingHigh = await evaluate(cdp, `${chip}.textContent.includes('高')`);
      // The voice the answers are read in is chosen here, and kept.
      const voiceMenu = `${call}.querySelector('[aria-label="読み上げの声"]')`;
      await jsClick(cdp, voiceMenu);
      await jsClick(cdp, `[...document.querySelectorAll('[role="option"]')].find((o) => o.textContent.includes('kumo'))`);
      const voiceKept = await waitFor(cdp, `localStorage.getItem('aiChat.voice.1000') === 'jm_kumo' && ${voiceMenu}.textContent.includes('kumo')`, 4000);
      const chipButton = (label) => `[...${call}.querySelectorAll('button')].find((b) => b.textContent === ${JSON.stringify(label)})`;
      const shown = (source) => `!!${call}.querySelector('video[data-source="${source}"]') && ${call}.querySelector('video').readyState >= 2`;
      await jsClick(cdp, chipButton('カメラ'));
      const camera = await waitFor(cdp, shown('camera'), 8000);
      // Only what the user shares is shown: it fills the stage.
      const cameraWide = await evaluate(cdp, `${call}.querySelector('video').getBoundingClientRect().width > ${call}.getBoundingClientRect().width * 0.8`);
      await SHOT(cdp, 'voice-call-camera');
      // The screen takes the camera's place.
      await jsClick(cdp, chipButton('画面'));
      const screen = await waitFor(cdp, shown('screen'), 8000);
      await SHOT(cdp, 'voice-call-screen');
      await jsClick(cdp, endButton);
      const closed = await waitFor(cdp, `!(${call}) && !!document.querySelector('[class*=composerInput]')`, 8000);
      // The box's own thinking is as it was: nothing of the call was kept.
      const kept = await evaluate(cdp, `[localStorage.getItem('aiChat.thinking.1000'), localStorage.getItem('aiChat.thinkingLevel.1000')]`);
      const noReadButtons = await evaluate(cdp, `![...document.querySelectorAll('[data-row-key] button')].some((b) => b.getAttribute('aria-label') === '読み上げ')`);
      const samePlace = JSON.stringify(sendAt) === JSON.stringify(endAt);
      const ok = offered && opened && listening && samePlace && thinkingOff && sliderShown && thinkingHigh && voiceKept && camera && cameraWide && screen && closed
        && kept.every((v) => v === null) && noReadButtons;
      return { ok, detail: { offered, opened, listening, sendAt, endAt, thinkingOff, sliderShown, thinkingHigh, voiceKept, camera, cameraWide, screen, closed, kept, noReadButtons } };
    } finally { cdp.close(); }
  },
};

const results = {};
for (const name of only.length ? only : Object.keys(TESTS)) {
  let r;
  try { r = await TESTS[name](); } catch (e) { r = { ok: false, detail: String(e).slice(0, 300) }; }
  results[name] = r;
  console.log(`${r.ok ? 'PASS' : 'FAIL'} ${name} ${JSON.stringify(r.detail)}`);
}
writeFileSync(join(OUT, 'chat.json'), JSON.stringify(results, null, 1));
process.exit(Object.values(results).every((r) => r.ok) ? 0 : 1);
