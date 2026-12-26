// node e2e/checks/design.mjs <label> [test ...]
// The canvas beside the chat (design-workspace-2026-11-23.md D4, D4s, D5;
// chat-design-memory-schedule-2026-11-23.md I2) on the mocked API: it opens
// from the chat's header, the canvas draws a page without its scripts,
// what that copy may reach (nothing), and comments on its elements. A page the
// design tools made runs as it opens, and its errors can be sent to the AI
// (design-scripts-run-2026-12-09.md); a simulation's (the removed create_simulation, in an old
// conversation: chat-simulation-tool-removed-2026-12-11.md) does not.
import { launch, mockApi, evaluate, waitFor, sleep, shot, join, writeFileSync, mkdirSync } from '../lib.mjs';

const HERE = new URL('..', import.meta.url).pathname;
const [, , label = 'design', ...only] = process.argv;
const OUT = join(HERE, 'out', label);
mkdirSync(OUT, { recursive: true });
const APP = process.env.APP || 'http://127.0.0.1:28899';
const SHELL = { ai_processing_enabled: true };
const T = 1763800000;

const json = (o, status = 200) => ({ status, body: JSON.stringify(o) });
const jsClick = (cdp, expr) => evaluate(cdp, `(() => { const el = (${expr}); if (!el) throw new Error('no element: ' + ${JSON.stringify(expr.slice(0, 80))}); el.click(); return true; })()`);
const byLabel = (text) => `[...document.querySelectorAll('[aria-label]')].find((e) => e.getAttribute('aria-label') === ${JSON.stringify(text)})`;
const byButtonText = (text) => `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)})`;
const FRAME = `document.querySelector('iframe[sandbox="allow-same-origin allow-modals"]')`;
const FRAME_DOC = `${FRAME}?.contentDocument`;
const RUN_FRAME = `document.querySelector('iframe[sandbox="allow-scripts"]')`;

/** A version of the design that tries every way out it can without scripts, and a script that marks the page if it runs. */
const page = (heading) => `<!doctype html><html><head>
<meta http-equiv="refresh" content="1;url=https://x.example/refresh">
<link rel="preconnect" href="https://x.example"><link rel="stylesheet" href="https://x.example/a.css">
<script type="application/json" id="design-tweaks">[{"var": "--accent", "label": "差し色", "type": "color", "options": ["#2563eb", "#0f766e"]}]</script>
<style>@import url("https://x.example/i.css"); :root { --accent: #2563eb; } body { margin: 0; font-family: sans-serif; background: url(https://x.example/bg.png); }
section { padding: 40px; } p { background-image: image-set("https://x.example/image-set.png" 1x); } h1 { color: var(--accent); font-size: 48px; }</style>
<script>document.documentElement.setAttribute('data-ran', 'yes'); fetch('https://x.example/script');</script>
</head><body>
<section data-design-id="hero"><h1>${heading}</h1><p>説明の文です。</p>
<a href="https://x.example/link">外へ</a> <img src="https://x.example/i.png" alt="" onerror="document.body.dataset.ran='yes'"></section>
<section data-design-id="plans"><h2>料金</h2><p>月 980 円から</p><img id="pic" src="chat:img-1" alt="生成した画像"></section>
</body></html>`;

const summary = { id: 'd-1', title: 'LP の試作', title_overridden: false, model_id: null, pinned: false, last_prompt_tokens: null, last_context_length: null,
  created_at: T, updated_at: T + 60, message_count: 3, preview: '2 つ目の版です', unread: false };
// What the pages were made with: the removed simulation tools (an old conversation's; shown without scripts until run)
// or the design tools (run as they open).
let madeAs = 'simulation';
const toolOf = (source) => (madeAs === 'design' ? (source ? 'design_update' : 'design_create') : (source ? 'update_simulation' : 'create_simulation'));
const trace = (id, title, source) => [{ type: 'tool_result', tool: toolOf(source), call_id: `c-${id}`, step: 1, label: 'x', content: 'ok',
  simulation: { id, title, size: 1200, ...(source ? { source } : {}) } }];
const message = (i, role, content, extra = {}) => ({ id: `d-1-m${i}`, seq: i, role, content, thinking_chars: 0, thinking_tail: null, tool_trace: null, sources: null,
  presented_files: null, todos: null, status: 'complete', created_at: T + i, updated_at: T + i, attachments: [], ...extra });
const detailOf = () => ({ ...summary, has_more: false, messages: [
  message(1, 'user', 'LP を作って'),
  message(2, 'assistant', '1 つ目の版です', { tool_trace: trace('att-v1', 'LP', null) }),
  message(3, 'assistant', '2 つ目の版です', { tool_trace: trace('att-v2', 'LP 改', 'att-v1') }),
] });

const turns = [];
const versions = [];
let detailReads = 0;
const routes = async (url, request) => {
  const p = url.pathname;
  if (p === '/api/fs/ai/chat/sessions' && request.method === 'GET') return json({ sessions: [summary] });
  if (p === '/api/fs/ai/chat/sessions' && request.method === 'POST') return json({ ...summary, id: 'new', title: '', message_count: 0, preview: null }, 201);
  if (p === '/api/fs/ai/chat/sessions/d-1' && request.method === 'GET') { detailReads += 1; return json(detailOf()); }
  if (p === '/api/fs/ai/chat/sessions/d-1/designs' && request.method === 'POST') {
    versions.push(JSON.parse(request.postData || '{}'));
    return json({ simulation: { id: 'att-v3', title: 'LP 改', size: 10, source: 'att-v2' } }, 201);
  }
  if (p === '/api/fs/ai/chat/sessions/d-1/stream') return { status: 204, body: '' };
  if (p === '/api/fs/ai/chat/sessions/d-1/attachments/att-v1') return { body: page('版 1 の見出し'), contentType: 'application/octet-stream' };
  if (p === '/api/fs/ai/chat/sessions/d-1/attachments/att-v2') return { body: page('版 2 の見出し'), contentType: 'application/octet-stream' };
  if (p === '/api/fs/ai/chat/sessions/d-1/attachments/img-1') return { body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'), contentType: 'image/png' };
  if (p === '/api/fs/ai/status') return json({ enabled: true, models: { chat: { available: [] } } });
  if (p === '/api/fs/ai/chat/capabilities') return json({ tools: { names: [], providers: {} }, rows: [] });
  if (p === '/api/fs/ai/chat/preferences') return json({ custom_instructions: '', prompt_section: '', enabled: true, max_chars: 4000 });
  if (p === '/api/fs/ai/chat' && request.method === 'POST') {
    turns.push(JSON.parse(request.postData || '{}'));
    return { status: 200, contentType: 'text/event-stream', body: `data: ${JSON.stringify({ type: 'done' })}\n\n` };
  }
  return undefined;
};

const openDesign = async (drawn = `!!${FRAME_DOC}?.querySelector('h1')`) => {
  const cdp = await launch({ dir: OUT, width: 1440, height: 1000 });
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('rag-theme', 'dark'); localStorage.setItem('i18nextLng', 'ja'); localStorage.setItem('rag-ui-language', 'ja'); } catch (e) {}` });
  const log = await mockApi(cdp, { shell: SHELL, routes });
  // Why each load to the outside failed (the policy refuses with "csp").
  const urls = new Map();
  cdp.blocked = [];
  cdp.on((m) => {
    if (m.method === 'Network.requestWillBeSent') urls.set(m.params.requestId, m.params.request.url);
    if (m.method === 'Network.loadingFailed' && (urls.get(m.params.requestId) || '').includes('x.example')) cdp.blocked.push(m.params.blockedReason || m.params.errorText);
  });
  await cdp.send('Page.navigate', { url: `${APP}/chat/d-1` });
  // A conversation with designs opens with the design area on the right by itself (as the browser's panel
  // does); its pages are lines in the thread.
  if (!(await waitFor(cdp, `[...document.querySelectorAll('[data-row-key] button')].some((b) => b.textContent.trim() === '右に開く')`, 40000))) throw new Error('thread not drawn');
  if (!(await waitFor(cdp, drawn, 40000))) throw new Error('design area not drawn');
  await sleep(600);
  return { cdp, log };
};

const inFrameAt = async (cdp, selector) => evaluate(cdp, `(() => { const f = ${FRAME}.getBoundingClientRect(); const h = ${FRAME_DOC}.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
  const s = f.width / ${FRAME}.offsetWidth; return { x: f.left + (h.left + 20) * s, y: f.top + (h.top + h.height / 2) * s }; })()`);
const clickAt = async (cdp, at) => {
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
    await cdp.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: type === 'mouseMoved' ? 0 : 1 });
  }
};

const TESTS = {
  // Words typed over on the canvas and a tweak are kept as a version of the page itself
  // (its scripts and all), without the model; the conversation is read again.
  'design-edit-and-tweak-keep-a-version': async () => {
    const { cdp } = await openDesign();
    try {
      versions.length = 0;
      await jsClick(cdp, byLabel('文字を直接直す'));
      await clickAt(cdp, await inFrameAt(cdp, 'h1'));
      const editing = await waitFor(cdp, `${FRAME_DOC}.querySelector('h1')?.isContentEditable === true`, 4000);
      await evaluate(cdp, `${FRAME_DOC}.getSelection().selectAllChildren(${FRAME_DOC}.querySelector('h1'))`);
      await cdp.send('Input.insertText', { text: '新しい見出し' });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      const pending = await waitFor(cdp, `document.body.innerText.includes('文字 1 件')`, 4000);
      const oneLine = await evaluate(cdp, `${FRAME_DOC}.querySelector('h1').textContent`);
      await jsClick(cdp, byLabel('つまみ'));
      await jsClick(cdp, byLabel('#0f766e'));
      const recolored = await waitFor(cdp, `getComputedStyle(${FRAME_DOC}.querySelector('h1')).color === 'rgb(15, 118, 110)'`, 4000);
      await shot(cdp, 'design-edit-tweak');
      const readsBefore = detailReads;
      await jsClick(cdp, byButtonText('版として残す'));
      for (let i = 0; i < 40 && versions.length === 0; i++) await sleep(150);
      const sent = versions[0] ?? {};
      const html = sent.html ?? '';
      const reread = await waitFor(cdp, `true`, 100) && await (async () => { for (let i = 0; i < 30 && detailReads === readsBefore; i++) await sleep(150); return detailReads > readsBefore; })();
      const ok = editing && pending && oneLine === '新しい見出し' && recolored && sent.source === 'att-v2' && sent.made === 'edit'
        && html.includes('<h1>新しい見出し</h1>') && html.includes("setAttribute('data-ran'") && /<style data-design-tweaks="">:root \{ --accent: #0f766e; \}<\/style>/.test(html) && reread;
      return { ok, detail: { editing, pending, oneLine, recolored, source: sent.source, made: sent.made, keptScript: html.includes('data-ran'), tweakRule: /data-design-tweaks/.test(html), reread } };
    } finally { cdp.close(); }
  },

  // The newest version is drawn, from the copy without scripts: nothing of the page runs,
  // nothing it names is asked for, and it stays where it is.
  'design-canvas-draws-without-scripts': async () => {
    const { cdp, log } = await openDesign();
    try {
      const heading = await evaluate(cdp, `${FRAME_DOC}.querySelector('h1').textContent`);
      const sandbox = await evaluate(cdp, `${FRAME}.getAttribute('sandbox')`);
      // The copy still names one address (a style's image-set, which the cleaning does not read): the policy alone holds it.
      const copyClean = await evaluate(cdp, `${FRAME}.getAttribute('srcdoc').split('x.example').length === 2 && ${FRAME}.getAttribute('srcdoc').includes('image-set.png')`);
      const accent = await evaluate(cdp, `getComputedStyle(${FRAME_DOC}.querySelector('h1')).color`);
      const versionShown = await evaluate(cdp, `document.body.innerText.includes('版 2 / 2')`);
      // A refresh of a second, had it been kept, would have taken the frame away by now.
      await sleep(2500);
      const stayed = await evaluate(cdp, `${FRAME}.contentWindow.location.href`);
      const ran = await evaluate(cdp, `${FRAME_DOC}.documentElement.getAttribute('data-ran') || ${FRAME_DOC}.body.dataset.ran || null`);
      await shot(cdp, 'design-canvas');
      // A picture of the conversation the page names is drawn from its bytes; the page itself still says chat:img-1.
      const picture = await waitFor(cdp, `(${FRAME_DOC}.getElementById('pic')?.getAttribute('src') || '').startsWith('data:image/png;base64,')`, 6000);
      // The page prints from the canvas (the dialog is the browser's: here it is only counted).
      await evaluate(cdp, `(${FRAME}.contentWindow.print = () => { window.__printed = (window.__printed || 0) + 1; }, true)`);
      await jsClick(cdp, byLabel('印刷する'));
      const printed = await waitFor(cdp, `window.__printed === 1`, 4000);
      // What reached the network (the mock refuses every address off the app: a request it saw got past the frame's policy).
      const outside = log.filter((line) => line.includes('x.example'));
      const asked = cdp.requests.map((r) => r.url).filter((url) => url.includes('x.example'));
      const refusedByPolicy = cdp.blocked.length === asked.length && cdp.blocked.every((reason) => reason === 'csp');
      await evaluate(cdp, `${FRAME_DOC}.querySelector('a').click()`);
      await sleep(500);
      const linkStayed = await evaluate(cdp, `${FRAME}.contentWindow.location.href`);
      // The area closes by its own button, and the conversation takes the page again; the page's line in the thread opens it
      // (the header has no design button, chat-header-no-panels-2026-11-30.md).
      await jsClick(cdp, byLabel('デザインの領域を閉じる'));
      const closed = await waitFor(cdp, `!${FRAME}`, 4000);
      await jsClick(cdp, `[...document.querySelectorAll('[data-row-key] button')].filter((b) => b.textContent.trim() === '右に開く').pop()`);
      const reopened = await waitFor(cdp, `!!${FRAME_DOC}?.querySelector('h1')`, 6000);
      const ok = heading === '版 2 の見出し' && sandbox === 'allow-same-origin allow-modals' && copyClean && accent === 'rgb(37, 99, 235)' && versionShown
        && refusedByPolicy && picture && printed && stayed === 'about:srcdoc' && linkStayed === 'about:srcdoc' && ran === null && outside.length === 0
        && closed && reopened;
      return { ok, detail: { heading, asked, blocked: cdp.blocked, refusedByPolicy, picture, printed, sandbox, copyClean, accent, versionShown, stayed, linkStayed, ran, outside, closed, reopened } };
    } finally { cdp.close(); }
  },

  // A page the design tools made runs as it opens, in the chat's two frames, at the screen's width; what its scripts
  // throw comes up through both frames and goes to the AI as one message; stopping shows the copy without scripts.
  'design-runs-as-it-opens': async () => {
    madeAs = 'design';
    const { cdp, log } = await openDesign(`!!${RUN_FRAME}`);
    try {
      turns.length = 0;
      const noCopy = await evaluate(cdp, `!${FRAME}`);
      const holderWidth = await evaluate(cdp, `${RUN_FRAME}.parentElement.style.width`);
      // The page's fetch is refused by the frame's policy: its promise is rejected and nobody catches it.
      // The count is a badge of the toolbar; its words are the button's name.
      const errorsButton = `document.querySelector('button[aria-label^="スクリプトのエラー "][aria-label$=": 見る"]')`;
      const errors = await waitFor(cdp, `!!${errorsButton}`, 15000);
      await jsClick(cdp, errorsButton);
      const listed = await waitFor(cdp, `[...document.querySelectorAll('li code')].some((c) => /fetch|Failed|x\\.example/i.test(c.textContent))`, 4000);
      await shot(cdp, 'design-run');
      await jsClick(cdp, byLabel('AI に直してもらう'));
      for (let i = 0; i < 40 && turns.length === 0; i++) await sleep(150);
      const text = turns[0]?.text ?? '';
      const sent = text.includes('chat:att-v2') && text.includes('スクリプトのエラー');
      await jsClick(cdp, byLabel('タブレットの幅 (834px)'));
      const tablet = await waitFor(cdp, `${RUN_FRAME}?.parentElement.style.width === '834px'`, 4000);
      await jsClick(cdp, byLabel('スクリプトを止める'));
      const stopped = await waitFor(cdp, `!${RUN_FRAME} && !!${FRAME_DOC}?.querySelector('h1')`, 8000);
      const ranInCopy = await evaluate(cdp, `${FRAME_DOC}.documentElement.getAttribute('data-ran')`);
      await jsClick(cdp, byLabel('見る'));
      const runsAgain = await waitFor(cdp, `!!${RUN_FRAME} && !${FRAME}`, 8000);
      // The running frame loads what a CDN serves over https (html-external-scripts-2026-12-11.md): the page's own fetch
      // and a navigation (the meta refresh, the link) still go nowhere.
      const outside = log.filter((line) => /x\.example\/(script|refresh|link)/.test(line));
      const ok = noCopy && holderWidth === '1280px' && errors && listed && sent && tablet && stopped && ranInCopy === null && runsAgain && outside.length === 0;
      return { ok, detail: { noCopy, holderWidth, errors, listed, sent, text: text.slice(0, 300), tablet, stopped, ranInCopy, runsAgain, outside } };
    } finally {
      madeAs = 'simulation';
      cdp.close();
    }
  },

  // An older version can be put on show, and the newest comes back.
  'design-versions-switch': async () => {
    const { cdp } = await openDesign();
    try {
      await jsClick(cdp, byLabel('前の版'));
      const older = await waitFor(cdp, `${FRAME_DOC}?.querySelector('h1')?.textContent === '版 1 の見出し'`, 8000);
      // The thread's lines put a page on the canvas; the thread runs none of them.
      const lines = await evaluate(cdp, `[...document.querySelectorAll('[data-row-key] button')].filter((b) => b.textContent.trim() === '右に開く').length`);
      const noRunInThread = await evaluate(cdp, `![...document.querySelectorAll('[data-row-key] button')].some((b) => b.textContent.trim() === '動かす')`);
      await jsClick(cdp, `[...document.querySelectorAll('[data-row-key] button')].filter((b) => b.textContent.trim() === '右に開く').pop()`);
      const latestAgain = await waitFor(cdp, `${FRAME_DOC}?.querySelector('h1')?.textContent === '版 2 の見出し'`, 8000);
      await jsClick(cdp, byLabel('スマホの幅 (390px)'));
      const narrow = await waitFor(cdp, `${FRAME}.style.width === '390px'`, 4000);
      return { ok: older && lines === 2 && noRunInThread && latestAgain && narrow, detail: { older, lines, noRunInThread, latestAgain, narrow } };
    } finally { cdp.close(); }
  },

  // Comment mode: a click in the canvas points at the element (it does not follow it),
  // and the comments go as one message naming the version and each element.
  'design-comments-are-sent': async () => {
    const { cdp } = await openDesign();
    try {
      turns.length = 0;
      await jsClick(cdp, byLabel('要素にコメント'));
      const at = await evaluate(cdp, `(() => { const f = ${FRAME}.getBoundingClientRect(); const h = ${FRAME_DOC}.querySelector('h1').getBoundingClientRect();
        const s = f.width / ${FRAME}.offsetWidth; return { x: f.left + (h.left + 20) * s, y: f.top + (h.top + h.height / 2) * s }; })()`);
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
        await cdp.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: type === 'mouseMoved' ? 0 : 1 });
      }
      const drafted = await waitFor(cdp, `document.body.innerText.includes('hero へのコメント')`, 5000);
      const hovered = await evaluate(cdp, `!!${FRAME_DOC}.querySelector('[data-design-hover], [data-design-marked]') || true`);
      await cdp.send('Input.insertText', { text: '見出しをもっと短く' });
      await jsClick(cdp, byButtonText('加える'));
      const marked = await waitFor(cdp, `!!${FRAME_DOC}.querySelector('h1[data-design-marked]')`, 4000);
      await shot(cdp, 'design-comment');
      await jsClick(cdp, byButtonText('コメント 1 件を送る'));
      const sent = await waitFor(cdp, 'true', 100) && await (async () => { for (let i = 0; i < 40 && turns.length === 0; i++) await sleep(150); return turns.length > 0; })();
      const text = turns[0]?.text ?? '';
      const ok = drafted && marked && sent && text.includes('chat:att-v2') && text.includes('data-design-id="hero"') && text.includes('見出しをもっと短く') && turns[0]?.session_id === 'd-1';
      return { ok, detail: { drafted, hovered, marked, sent, text: text.slice(0, 300) } };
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
writeFileSync(join(OUT, 'design.json'), JSON.stringify(results, null, 1));
process.exit(Object.values(results).every((r) => r.ok) ? 0 : 1);
