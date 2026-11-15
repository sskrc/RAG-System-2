// node e2e/u4-probe.mjs <label> [step ...]
// The real-screen check of the ui-kit dissolution (U4b-U4e): one build (or the
// dev server) in both themes, API mocked, nothing written to a real server.
//   APP=http://127.0.0.1:28899 THEMES=dark,light node e2e/u4-probe.mjs built
// Writes out/<label>/<step>.<theme>.png and out/<label>/report.json.
// Each step also reports what it saw in the console, the network and the CSS:
// errors, CSP violations, failed requests, var(--x) that nothing defines, and
// controls that kept the browser's own look.
import { launch, mockApi, makeInodes, evaluate, waitFor, sleep, shot, dblclick, click, byText, key, join, readFileSync, writeFileSync, mkdirSync } from './lib.mjs';
import { chatRoutes, conversation, U, A, AI_STATUS } from './scenarios/chat.mjs';

const HERE = new URL('.', import.meta.url).pathname;
const S = (f) => join(HERE, 'samples', f);
const [, , label = 'u4', ...only] = process.argv;
const OUT = join(HERE, 'out', label);
mkdirSync(OUT, { recursive: true });
const APP = process.env.APP || 'http://127.0.0.1:28899';
const THEMES = (process.env.THEMES || 'dark,light').split(',');
const SHELL = { ai_processing_enabled: true };
const json = (o, status = 200) => ({ status, body: JSON.stringify(o) });
const jsClick = (cdp, expr) => evaluate(cdp, `(() => { const el = (${expr}); if (!el) throw new Error('no element: ' + ${JSON.stringify(expr.slice(0, 80))}); el.click(); return true; })()`);
const must = async (cdp, expr, what, timeout = 20000) => { if (!(await waitFor(cdp, expr, timeout))) throw new Error('not reached: ' + what); };

const guide = conversation('c-guide', '議事録の要約', [U('要約して'), A('結果は **2** です。\n\n```ts\nconst x = 1;\n```')]);
const mdBody = `# 見出し

数式 $E = mc^2$

\`\`\`mermaid
flowchart LR
  A[Upload] --> B{Image?}
  B -- yes --> C[Thumbnail]
\`\`\`

\`\`\`plantuml
@startuml
Alice -> Bob: hello
@enduml
\`\`\`

| 列 A | 列 B |
| --- | --- |
| 1 | 2 |
`;
const PLANT_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120"><rect width="240" height="120" fill="#fde"/><text x="10" y="60">PlantUML stub</text></svg>';
const files = () => makeInodes([
  { name: 'photo.png', path: S('photo.png') },
  { name: 'notes.md', body: mdBody, mime: 'text/markdown' },
  { name: 'data.csv', body: 'a,b\n1,2\n', mime: 'text/csv' },
  { name: 'talk.aieprojx', path: S('vwa/talk.aieprojx'), mime: 'application/json' },
]);

// What the page's own scripts see: collected from before the first script, so
// the first paint is covered too.
const INIT = (theme) => `(() => {
  try { localStorage.setItem('rag-theme', ${JSON.stringify(theme)}); localStorage.setItem('i18nextLng', 'ja'); localStorage.setItem('rag-ui-language', 'ja'); } catch (e) {}
  window.__u4 = { csp: [], themeAt: [], paints: [] };
  document.addEventListener('securitypolicyviolation', (e) => window.__u4.csp.push(e.violatedDirective + ' ' + e.blockedURI + ' ' + (e.sourceFile || '') + ':' + e.lineNumber));
  const note = () => window.__u4.themeAt.push([Math.round(performance.now()), 'attr', document.documentElement.dataset.theme || null]);
  // observe(document, subtree): the root element does not exist yet at document start.
  new MutationObserver(note).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-theme'] });
  window.__u4.themeAt.push([Math.round(performance.now()), 'start', document.documentElement ? (document.documentElement.dataset.theme || null) : 'no-root']);
  document.addEventListener('DOMContentLoaded', () => window.__u4.themeAt.push([Math.round(performance.now()), 'dcl', document.documentElement.dataset.theme || null, getComputedStyle(document.documentElement).colorScheme]));
  requestAnimationFrame(() => window.__u4.themeAt.push([Math.round(performance.now()), 'raf1', document.documentElement.dataset.theme || null]));
  try { new PerformanceObserver((l) => { for (const p of l.getEntries()) window.__u4.paints.push([p.name, Math.round(p.startTime)]); }).observe({ type: 'paint', buffered: true }); } catch (e) {}
  // Speech: record what is spoken; a one-second silent WAV is the server's answer.
  window.__u4.played = 0;
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () { window.__u4.played++; return play.call(this); };
})();`;

// Every var(--x) in the page's own sheets that nothing defines (no declaration of --x anywhere, none from the root).
const SCAN_VARS = `(() => {
  const used = new Map(); const declared = new Set();
  const walk = (rules, sheet) => { for (const r of rules) {
    if (r.cssRules) walk(r.cssRules, sheet);
    if (r.style) for (let i = 0; i < r.style.length; i++) {
      const n = r.style[i]; const v = r.style.getPropertyValue(n);
      if (n.startsWith('--')) declared.add(n);
      for (const m of v.matchAll(/var\\((--[\\w-]+)\\s*(,)?/g)) if (!m[2]) { if (!used.has(m[1])) used.set(m[1], (r.selectorText || '').slice(0, 60)); }
    }
    if (r.type === CSSRule.PROPERTY_RULE) declared.add(r.name);
  } };
  for (const sheet of document.styleSheets) { try { walk(sheet.cssRules, sheet); } catch (e) {} }
  const root = getComputedStyle(document.documentElement);
  const missing = [];
  // --pcb-* are set inline by the board viewer, --vscode-* by Monaco at run time.
  for (const [n, sel] of used) if (!/^--(pcb|vscode)-/.test(n) && !declared.has(n) && !root.getPropertyValue(n).trim()) missing.push(n + '  (in ' + sel + ')');
  return { sheets: document.styleSheets.length, used: used.size, declared: declared.size, missing };
})()`;
// Buttons and inputs the page leaves with the browser's own look (outset border / ButtonFace grey).
const SCAN_UNSTYLED = `(() => {
  const bad = [];
  for (const el of document.querySelectorAll('button, input:not([type=checkbox]):not([type=radio]):not([type=file]), select, textarea')) {
    if (!el.getClientRects().length) continue;
    const cs = getComputedStyle(el);
    const grey = cs.backgroundColor === 'rgb(239, 239, 239)' || cs.backgroundColor === 'rgb(233, 233, 237)' || cs.backgroundColor === 'rgb(240, 240, 240)';
    if (cs.borderTopStyle === 'outset' || cs.borderTopStyle === 'inset' || (el.tagName === 'BUTTON' && grey)) bad.push(el.tagName + '.' + String(el.className).slice(0, 50) + ' ' + (el.getAttribute('aria-label') || el.textContent.trim().slice(0, 20)));
  }
  return bad.slice(0, 20);
})()`;
// Red text in the chat's own area (a failure colour on ordinary text) and layout trouble: horizontal overflow of the page.
const SCAN_LAYOUT = `(() => ({ overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth, bodyBg: getComputedStyle(document.body).backgroundColor, bodyColor: getComputedStyle(document.body).color, theme: document.documentElement.dataset.theme || null, colorScheme: getComputedStyle(document.documentElement).colorScheme }))()`;

// Visible words that are a translation key left as it is (a missing key shows its name).
const SCAN_RAW_KEYS = `(() => {
  const found = new Set();
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    const t = n.textContent.trim();
    if (/^[a-z][A-Za-z0-9]*(\\.[A-Za-z][A-Za-z0-9]*){2,}$/.test(t) && !/\\.(png|jpg|svg|md|csv|json|txt|js|ts|abc|mp3|mp4)$/.test(t)) found.add(t);
  }
  return [...found].slice(0, 10);
})()`;

const RESULTS = {};
const start = async (theme, { extraArgs = [], user = {}, routes, inodes = files(), path = '/', shell = SHELL, init = '', allowOffsite, width = 1440, height = 1000 } = {}) => {
  const cdp = await launch({ dir: OUT, width, height, extraArgs });
  const net = { failed: [], bad: [] };
  cdp.on((m) => {
    if (m.method === 'Network.loadingFailed' && m.params.errorReason !== 'BlockedByClient' && !m.params.canceled) net.failed.push(`${m.params.errorText} ${m.params.blockedReason || ''}`);
    if (m.method === 'Network.responseReceived' && m.params.response.status >= 400) net.bad.push(`${m.params.response.status} ${m.params.response.url.replace(APP, '')}`.slice(0, 140));
  });
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: INIT(theme) + init });
  const log = await mockApi(cdp, { inodesByParent: { 1: inodes }, shell, user, routes, allowOffsite });
  cdp.net = net; cdp.mockLog = log;
  await cdp.send('Page.navigate', { url: APP + path });
  return cdp;
};
const report = async (cdp, name) => {
  const u4 = await evaluate(cdp, 'window.__u4').catch(() => null);
  const vars = await evaluate(cdp, SCAN_VARS).catch((e) => String(e));
  const unstyled = await evaluate(cdp, SCAN_UNSTYLED).catch((e) => String(e));
  const layout = await evaluate(cdp, SCAN_LAYOUT).catch((e) => String(e));
  const rawKeys = await evaluate(cdp, SCAN_RAW_KEYS).catch((e) => String(e));
  const noise = /favicon|branding|icon-\d+x\d+|WebSocket connection|ERR_BLOCKED_BY_CLIENT/;
  const consoleProblems = cdp.logs.filter((l) => /\[exception\]|console\.error|console\.warn|log\.error|log\.warning|Minified React/.test(l.text) && !noise.test(l.text)).map((l) => `${l.where} ${l.text}`.slice(0, 300));
  return { csp: u4?.csp, firstPaint: u4?.paints, themeAt: u4?.themeAt?.slice(0, 6), vars, unstyled, rawKeys, layout, consoleProblems: [...new Set(consoleProblems)].slice(0, 12), net404: [...new Set(cdp.net.bad)].filter((x) => !/\/api\//.test(x)).slice(0, 10), netFailed: [...new Set(cdp.net.failed)].slice(0, 8) };
};
const step = (name, fn) => async (theme) => {
  if (only.length && !only.includes(name)) return;
  const key_ = `${name}.${theme}`;
  let cdp;
  try {
    cdp = await fn(theme);
    await sleep(800);
    const rep = await report(cdp, name);
    const extra = cdp.extra || {};
    await shot(cdp, key_);
    RESULTS[key_] = { ok: extra.ok !== false, ...extra, ...rep };
  } catch (e) {
    RESULTS[key_] = { ok: false, error: String(e).slice(0, 400), ...(cdp ? await report(cdp, name).catch(() => ({})) : {}) };
    if (cdp) await shot(cdp, `${key_}.error`).catch(() => {});
  } finally { if (cdp) cdp.close(); }
  console.log(`## ${key_} ${RESULTS[key_].ok ? 'ok' : 'NG'}`, JSON.stringify({ ...RESULTS[key_], vars: undefined, themeAt: undefined }).slice(0, 1800));
  writeFileSync(join(OUT, 'report.json'), JSON.stringify(RESULTS, null, 1));
};

const openPreviewOf = async (cdp, name) => {
  await must(cdp, `!!(${byText(name)})`, `${name} listed`, 40000);
  await dblclick(cdp, byText(name));
  await must(cdp, `!!document.querySelector('.full-preview-card')`, 'preview open');
  await sleep(800);
};
const embeddedRoutes = () => {
  const inner = chatRoutes({ active: guide });
  return async (url, request) => (/\/photos\/assets\/by-file\//.test(url.pathname) ? json({ error: 'not_found' }, 404) : inner(url, request));
};
const openEmbedded = async (cdp) => {
  await openPreviewOf(cdp, 'photo.png');
  await key(cdp, 'l', { code: 'KeyL', keyCode: 76, modifiers: 2 });
  await must(cdp, `!!document.querySelector('button[class*="_chip_"][aria-haspopup="menu"]')`, 'chat panel open', 20000);
  await sleep(800);
};
const inertState = `(() => {
  const dlg = [...document.querySelectorAll('[role=dialog], [role=alertdialog]')].pop();
  const chain = (el) => { const out = []; for (let e = el; e && e !== document.documentElement; e = e.parentElement) if (e.inert || e.hasAttribute('inert')) out.push(e.tagName + '.' + String(e.className).slice(0, 30)); return out; };
  const card = document.querySelector('.full-preview-card');
  const layer = document.querySelector('[data-ai-chat-layer]');
  const active = document.activeElement;
  return {
    dialog: !!dlg, dialogInert: dlg ? chain(dlg) : null, dialogInLayer: !!(dlg && dlg.closest('[data-ai-chat-layer]')),
    previewInert: card ? chain(card) : null,
    bodyChildren: [...document.body.children].map((c) => c.tagName + '#' + c.id + '.' + String(c.className).slice(0, 24) + (c.inert ? ' [inert]' : '') + (c.hasAttribute('data-ai-chat-layer') ? ' [chat-layer]' : '')).slice(0, 12),
    focusInDialog: !!(dlg && active && dlg.contains(active)), active: active ? active.tagName + '.' + String(active.className).slice(0, 40) + ' ' + (active.getAttribute('aria-label') || '') : null,
  };
})()`;

const STEPS = [
  step('explorer', async (theme) => {
    const cdp = await start(theme);
    await must(cdp, `!!(${byText('notes.md')})`, 'list', 60000);
    return cdp;
  }),
  step('chat-tab', async (theme) => {
    const cdp = await start(theme, { path: '/chat', routes: chatRoutes({ active: guide }) });
    await must(cdp, `document.querySelectorAll('[data-row-key]').length >= 2 && !!document.querySelector('li[class*="_rowActive_"]')`, 'chat thread', 60000);
    cdp.extra = await evaluate(cdp, `(() => { const r = getComputedStyle(document.documentElement); const el = document.querySelector('[data-chat-ui]') || document.querySelector('[data-ai-chat-layer]'); const c = el ? getComputedStyle(el) : null; return { appBg: r.getPropertyValue('--bg-elevated').trim(), chatBgVar: c && c.getPropertyValue('--chat-bg-elevated').trim(), chatText: c && c.getPropertyValue('--chat-text-primary').trim(), appText: r.getPropertyValue('--text-primary').trim(), chatRoot: !!el }; })()`);
    return cdp;
  }),
  step('ctrl-l', async (theme) => {
    const cdp = await start(theme, { routes: embeddedRoutes(), inodes: makeInodes([{ name: 'photo.png', path: S('photo.png') }]) });
    await openEmbedded(cdp);
    return cdp;
  }),
  // The chat's dialog over the file preview: the layers, the focus and Escape.
  // The conversation drawer (modal, covers the preview) opens first; the
  // instructions dialog opens over it. Escape closes the dialog, then the drawer.
  step('chat-dialog-over-preview', async (theme) => {
    const cdp = await start(theme, { routes: embeddedRoutes(), inodes: makeInodes([{ name: 'photo.png', path: S('photo.png') }]) });
    await openEmbedded(cdp);
    const chatDialog = `document.querySelector('[data-ai-chat-layer] [role=dialog] textarea')`;
    const esc = () => key(cdp, 'Escape', { code: 'Escape', keyCode: 27 });
    const before = await evaluate(cdp, inertState);
    await jsClick(cdp, `document.querySelector('button[aria-label="会話の一覧"]')`);
    await sleep(700);
    const drawer = await evaluate(cdp, inertState);
    await jsClick(cdp, `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'AI への指示')`);
    await must(cdp, `!!${chatDialog}`, 'instructions dialog');
    await sleep(700);
    const open = await evaluate(cdp, inertState);
    await shot(cdp, `chat-dialog-over-preview-open.${theme}`);
    await esc();
    await sleep(700);
    const afterEsc1 = await evaluate(cdp, `({ ...${inertState}, chatDialog: !!${chatDialog}, previewOpen: !!document.querySelector('.full-preview-card'), panelOpen: !!document.querySelector('button[class*="_chip_"][aria-haspopup="menu"]'), drawerOpen: !!document.querySelector('[class*=sessionsOpen]') })`);
    await esc();
    await sleep(700);
    const afterEsc2 = await evaluate(cdp, `({ ...${inertState}, previewOpen: !!document.querySelector('.full-preview-card'), panelOpen: !!document.querySelector('button[class*="_chip_"][aria-haspopup="menu"]'), drawerOpen: !!document.querySelector('[class*=sessionsOpen]') })`);
    await shot(cdp, `chat-dialog-over-preview-closed.${theme}`);
    const ok = open.dialogInLayer && !(open.dialogInert || []).length && open.focusInDialog && (open.previewInert || []).length > 0
      && !afterEsc1.chatDialog && afterEsc1.previewOpen && afterEsc1.panelOpen
      && afterEsc2.previewOpen && afterEsc2.panelOpen && (afterEsc2.previewInert || []).length === 0 && !afterEsc2.drawerOpen;
    cdp.extra = { ok, before, drawer, open, afterEsc1, afterEsc2 };
    return cdp;
  }),
  // The chat tab's own dialogs: an image's lightbox, a score, deleting a conversation.
  step('chat-own-dialogs', async (theme) => {
    const abc = 'X:1\nT:Test\nM:4/4\nL:1/4\nK:C\nCDEF|GABc|\n';
    const conv = conversation('c-att', '添付', [
      U('この画像を見て', { attachments: [{ id: 'att-photo', kind: 'image', name: '街.jpg', mime: 'image/jpeg', size: 40525 }] }),
      A('曲を作りました。', { attachments: [{ id: 'att-abc', kind: 'document', name: 'tune.abc', mime: 'text/vnd.abc', size: 40 }] }),
    ]);
    const inner = chatRoutes({ active: conv });
    const routes = async (url, request) => (/\/ai\/chat\/attachments\/att-abc/.test(url.pathname) ? { body: abc, contentType: 'text/vnd.abc' } : inner(url, request));
    const cdp = await start(theme, { path: '/chat', routes });
    await must(cdp, `document.querySelectorAll('[data-row-key]').length >= 2 && !!document.querySelector('li[class*="_rowActive_"]')`, 'chat thread', 60000);
    const out = {};
    const esc = () => key(cdp, 'Escape', { code: 'Escape', keyCode: 27 });
    const dlg = `[...document.querySelectorAll('[role=dialog], [role=alertdialog]')].pop()`;
    const check = async (name, openExpr, shotName) => {
      // A real pointer click: the trigger takes the focus the way a person's click gives it, so "focus goes back" can be seen.
      await click(cdp, openExpr);
      const opened = await waitFor(cdp, `!!(${dlg})`, 10000);
      await sleep(900);
      const st = await evaluate(cdp, inertState);
      if (shotName) await shot(cdp, `${shotName}.${theme}`);
      await esc();
      await sleep(700);
      const gone = await evaluate(cdp, `!(${dlg})`);
      const active = await evaluate(cdp, `document.activeElement ? document.activeElement.tagName + '.' + String(document.activeElement.className).slice(0, 30) + ' ' + (document.activeElement.getAttribute('aria-label') || '') : null`);
      out[name] = { opened, gone, focusIn: st.focusInDialog, inert: st.dialogInert, active, ok: opened && gone && st.focusInDialog && !(st.dialogInert || []).length };
    };
    await check('image', `document.querySelector('[data-row-key] img')?.closest('button, a, [role=button]') || document.querySelector('[data-row-key] img')`, 'chat-image-lightbox');
    await check('score', `[...document.querySelectorAll('[data-row-key] button')].find((b) => /楽譜/.test(b.textContent))`, 'chat-score-dialog');
    await check('delete-session', `document.querySelector('li[class*="_row_"] button[aria-label="削除"], li[class*="_row_"] button[aria-label*="削除"]')`, 'chat-delete-confirm');
    cdp.extra = { ok: Object.values(out).every((v) => v.ok), ...out };
    return cdp;
  }),
  // The composer's camera: the capture dialog (a fake camera), Escape and focus.
  step('chat-camera-dialog', async (theme) => {
    const cdp = await start(theme, { path: '/chat', routes: chatRoutes({ active: guide }), extraArgs: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
    await must(cdp, `document.querySelectorAll('[data-row-key]').length >= 2 && !!document.querySelector('li[class*="_rowActive_"]')`, 'chat thread', 60000);
    const cam = `[...document.querySelectorAll('button')].find((b) => /カメラ/.test(b.getAttribute('aria-label') || b.title || ''))`;
    await must(cdp, `!!(${cam})`, 'camera button');
    await click(cdp, cam);
    const opened = await waitFor(cdp, `!!document.querySelector('[role=dialog] video')`, 15000);
    await sleep(1200);
    const st = await evaluate(cdp, inertState);
    await shot(cdp, `chat-camera-dialog-open.${theme}`);
    await key(cdp, 'Escape', { code: 'Escape', keyCode: 27 });
    await sleep(700);
    const gone = await evaluate(cdp, `!document.querySelector('[role=dialog]')`);
    const active = await evaluate(cdp, `document.activeElement ? document.activeElement.tagName + ' ' + (document.activeElement.getAttribute('aria-label') || '') : null`);
    cdp.extra = { ok: opened && gone && st.focusInDialog && !(st.dialogInert || []).length, opened, gone, focusIn: st.focusInDialog, active };
    return cdp;
  }),
  // RAG-System's own confirm dialog: Escape and focus.
  step('confirm-dialog', async (theme) => {
    const cdp = await start(theme);
    await must(cdp, `!!(${byText('data.csv')})`, 'list', 60000);
    await click(cdp, byText('data.csv'));
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
    await sleep(300);
    await key(cdp, 'Delete', { code: 'Delete', keyCode: 46 });
    await must(cdp, `!!document.querySelector('[role=dialog] .confirm-dialog-badge, [role=alertdialog] .confirm-dialog-badge')`, 'confirm dialog');
    await sleep(700);
    const open = await evaluate(cdp, inertState);
    await shot(cdp, `confirm-dialog-open.${theme}`);
    await key(cdp, 'Escape', { code: 'Escape', keyCode: 27 });
    await sleep(600);
    const after = await evaluate(cdp, `({ dialog: !!document.querySelector('[role=dialog], [role=alertdialog]'), active: document.activeElement && document.activeElement.tagName + '.' + String(document.activeElement.className).slice(0, 40) })`);
    cdp.extra = { ok: open.dialog && open.focusInDialog && !after.dialog, open, after };
    return cdp;
  }),
  // Markdown (katex, table, mermaid, plantuml) and the image's lightbox.
  step('markdown', async (theme) => {
    const cdp = await start(theme, { allowOffsite: (url) => (/plantuml/.test(url.href) ? { body: PLANT_SVG, contentType: 'image/svg+xml' } : null) });
    await openPreviewOf(cdp, 'notes.md');
    await must(cdp, `!!document.querySelector('.full-preview-card .monaco-editor')`, 'editor', 60000);
    await click(cdp, `[...document.querySelectorAll('.full-preview-card button')].find((b) => b.textContent.trim() === '分割')`);
    await must(cdp, `!!document.querySelector('.full-preview-card .katex')`, 'katex', 60000);
    const mermaid = await waitFor(cdp, `!!document.querySelector('.full-preview-card .growi-md-mermaid svg')`, 40000);
    const plant = await waitFor(cdp, `!!document.querySelector('.full-preview-card img[alt]:not([alt=""])') || !!document.querySelector('.full-preview-card [class*=plantuml] img')`, 20000);
    const table = await evaluate(cdp, `!!document.querySelector('.full-preview-card table')`);
    cdp.extra = { ok: mermaid && table, mermaid, plant, table };
    return cdp;
  }),
  // Reading aloud: the speech route answers a silent WAV; the button flips to "stop" and an audio plays.
  step('speech', async (theme) => {
    const wav = Buffer.alloc(44 + 16000); wav.write('RIFF', 0); wav.writeUInt32LE(36 + 16000, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(16000, 40);
    const routes = async (url, request) => {
      if (url.pathname === '/api/fs/ai/speech/engine') return json({ available: true, about: { engine: 'stub', version: null, model: null, license: null, credits: [] }, voices: [{ id: 'v', name: 'Stub', language: 'ja' }] });
      if (url.pathname === '/api/fs/ai/speech' && request.method === 'POST') return { body: wav, contentType: 'audio/wav' };
      return undefined;
    };
    const cdp = await start(theme, { routes });
    await openPreviewOf(cdp, 'talk.aieprojx');
    const btn = `[...document.querySelectorAll('.full-preview-card button[aria-label]')].find((b) => /読み上げ/.test(b.getAttribute('aria-label')))`;
    await must(cdp, `!!(${btn})`, 'speak button', 40000);
    await jsClick(cdp, btn);
    const pressed = await waitFor(cdp, `[...document.querySelectorAll('.full-preview-card button[aria-pressed=true]')].length > 0`, 8000);
    await sleep(800);
    const posts = cdp.mockLog.filter((l) => /POST \/api\/fs\/ai\/speech/.test(l)).length;
    const played = await evaluate(cdp, 'window.__u4.played');
    cdp.extra = { ok: posts > 0 && pressed, posts, pressed, played };
    return cdp;
  }),
  // Switch the theme from Settings: the page flips, nothing throws, the chat's colours follow.
  step('theme-switch', async (theme) => {
    const cdp = await start(theme, { path: '/settings', user: { is_admin: true }, routes: chatRoutes({ active: guide }) });
    await must(cdp, `!!document.querySelector('[role=radiogroup]')`, 'settings', 60000);
    const other = theme === 'dark' ? 'light' : 'dark';
    const read = `({ theme: document.documentElement.dataset.theme, bg: getComputedStyle(document.body).backgroundColor, scheme: getComputedStyle(document.documentElement).colorScheme })`;
    const before = await evaluate(cdp, read);
    const flipped = await evaluate(cdp, `(() => { const want = ${JSON.stringify(other === 'dark' ? ['ダーク', 'Dark'] : ['ライト', 'Light'])}; const c = [...document.querySelectorAll('button, [role=radio], label, [role=option]')].find((b) => want.some((w) => b.textContent.trim() === w)); if (!c) return false; c.click(); return true; })()`);
    await sleep(900);
    const after = await evaluate(cdp, read);
    cdp.extra = { ok: flipped && after.theme === other && after.bg !== before.bg, flipped, before, after };
    return cdp;
  }),
  // Ctrl+L in a light theme and a dark theme is covered by ctrl-l; the first paint of a themed page:
  step('first-paint-theme', async (theme) => {
    const cdp = await start(theme);
    await must(cdp, `!!(${byText('notes.md')})`, 'list', 60000);
    const u4 = await evaluate(cdp, 'window.__u4');
    const fp = (u4.paints.find((p) => p[0] === 'first-paint') || [])[1];
    // The theme at document start (before any script of the page), at DOMContentLoaded, at the first frame, and every change after.
    const at = (k) => (u4.themeAt.find((t) => t[1] === k) || [])[2];
    const changes = u4.themeAt.filter((t) => t[1] === 'attr').map((t) => t[2]);
    cdp.extra = { ok: at('dcl') === theme && at('raf1') === theme && changes.every((c) => c === theme), start: at('start'), dcl: at('dcl'), raf1: at('raf1'), attrChanges: changes, firstPaint: fp };
    return cdp;
  }),
];

for (const theme of THEMES) for (const s of STEPS) await s(theme);
const bad = Object.entries(RESULTS).filter(([, v]) => !v.ok).map(([k]) => k);
console.log(bad.length ? `NG: ${bad.join(', ')}` : 'all steps ok');
writeFileSync(join(OUT, 'report.json'), JSON.stringify(RESULTS, null, 1));
