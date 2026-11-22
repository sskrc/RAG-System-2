// node e2e/checks/chatShare.mjs <label> [test ...]
// The AI chat's address (/chat/<id>) and its share link (/share/<token>), on
// the mocked API (APP serves a build). chat-share-link-2026-11-22.md.
import { launch, mockApi, evaluate, waitFor, sleep, wheel, join, writeFileSync, mkdirSync } from '../lib.mjs';
import { chatRoutes, filesConversation, opsConversation } from '../scenarios/chat.mjs';

const HERE = new URL('..', import.meta.url).pathname;
const [, , label = 'chatShare', ...only] = process.argv;
const OUT = join(HERE, 'out', label);
mkdirSync(OUT, { recursive: true });
const APP = process.env.APP || 'http://127.0.0.1:28899';
const SHELL = { ai_processing_enabled: true };
const TOKEN = 'tok-chat';

const json = (o, status = 200) => ({ status, body: JSON.stringify(o) });
const jsClick = (cdp, expr) => evaluate(cdp, `(() => { const el = (${expr}); if (!el) throw new Error('no element: ' + ${JSON.stringify(expr.slice(0, 80))}); el.click(); return true; })()`);
const byButtonText = (text) => `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)})`;
const byLabel = (label) => `document.querySelector('[aria-label=${JSON.stringify(label)}]')`;
const bodyHas = (text) => `document.body.innerText.includes(${JSON.stringify(text)})`;
const SHOT = async (cdp, name) => {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(OUT, `${name}.png`), Buffer.from(data, 'base64'));
};

const summaryWith = (conv, extra) => ({ ...conv.summary, ...extra });
const NEW_SESSION = { ...filesConversation.summary, id: 'c-new', title: '', message_count: 0, preview: null };

/** The owner's chat: c-files and c-ops listed (with their messages), a new one made on POST, the links of c-files. */
const ownerRoutes = (shares) => {
  const base = chatRoutes({ active: filesConversation });
  const convs = [filesConversation, opsConversation];
  return async (url, request) => {
    const p = url.pathname; let m;
    if (p === '/api/fs/ai/chat/sessions' && request.method === 'GET') return json({ sessions: convs.map((c) => summaryWith(c, {})) });
    if (p === '/api/fs/ai/chat/sessions' && request.method === 'POST') return json(NEW_SESSION, 201);
    if ((m = p.match(/^\/api\/fs\/ai\/chat\/sessions\/([^/]+)\/shares$/))) {
      if (request.method === 'POST') {
        shares.push({ token: 'tok-new', handle: 'h-new', has_password: false, expires_at: null, created_at: 1, created_by: 1000, allow_write: false, allow_photo_mode: false, kind: 'chat', session_id: decodeURIComponent(m[1]), title: '写真と資料を探す' });
        return json({ token: 'tok-new', expires_at: null, is_chat: true }, 201);
      }
      return json(shares);
    }
    if ((m = p.match(/^\/api\/fs\/ai\/chat\/sessions\/([^/]+)$/)) && request.method === 'GET') {
      const id = decodeURIComponent(m[1]);
      if (id === 'c-new') return json({ ...NEW_SESSION, messages: [], has_more: false });
      const hit = convs.find((c) => c.summary.id === id);
      return hit ? json(hit.detail) : json({ error: 'Chat session not found' }, 404);
    }
    return base(url, request);
  };
};

const openOwner = async (path, routes) => {
  const cdp = await launch({ dir: OUT, width: 1440, height: 1000 });
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('rag-theme', '${process.env.THEME || 'dark'}'); localStorage.setItem('i18nextLng', 'ja'); localStorage.setItem('rag-ui-language', 'ja'); } catch (e) {}` });
  const log = await mockApi(cdp, { shell: SHELL, routes });
  await cdp.send('Page.navigate', { url: APP + path });
  return { cdp, log };
};

/** The conversation the link opens: the files' answers, then the cards still waiting. */
const SHARED_DETAIL = {
  ...filesConversation.summary,
  messages: [...filesConversation.detail.messages, ...opsConversation.detail.messages],
  has_more: false,
};

const sharedRoutes = ({ password = false } = {}) => {
  let unlocked = !password;
  return async (url, request) => {
    const p = url.pathname;
    const root = `/api/v1/public/shares/${TOKEN}`;
    if (p === `${root}/info`) {
      return json({ name: unlocked ? '写真と資料を探す' : '', is_dir: false, size: 0, mtime: 0, file_uuid: null, preview_url: null,
        has_password: password, expires_at: null, mime_type: null, allow_write: false, allow_photo_mode: false,
        is_photo_album: false, is_chat: true, password_verified: unlocked });
    }
    if (p === `${root}/verify` && request.method === 'POST') {
      unlocked = JSON.parse(request.postData || '{}').password === 'pw';
      return unlocked ? json({ ok: true }) : json({ error: 'Invalid password' }, 401);
    }
    if (!unlocked && p.startsWith(root)) return json({ error: 'Password verification required' }, 401);
    if (p === `${root}/chat`) return json(SHARED_DETAIL);
    if (p.startsWith(`${root}/files/`) && p.endsWith('/thumbnail')) return json({ error: 'not_found' }, 404);
    return undefined;
  };
};

const openShared = async (routes) => {
  const cdp = await launch({ dir: OUT, width: 1440, height: 1000 });
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('rag-theme', '${process.env.THEME || 'dark'}'); localStorage.setItem('i18nextLng', 'ja'); localStorage.setItem('rag-ui-language', 'ja'); } catch (e) {}` });
  const log = await mockApi(cdp, { shell: SHELL, routes });
  await cdp.send('Page.navigate', { url: `${APP}/share/${TOKEN}` });
  return { cdp, log };
};

const threadShows = (text) => `[...document.querySelectorAll('[data-row-key]')].some((r) => r.textContent.includes(${JSON.stringify(text)}))`;

const TESTS = {
  // /chat/<id> opens that conversation (not a new one); picking another from
  // the list puts it in the address as a new entry, and Back returns.
  'address-opens-and-follows': async () => {
    const { cdp, log } = await openOwner('/chat/c-ops', ownerRoutes([]));
    try {
      const opened = await waitFor(cdp, threadShows('3 つの操作の確認をお願いします'), 40000);
      const kept = await evaluate(cdp, `location.pathname`);
      const noNew = !log.some((line) => line.startsWith('POST /api/fs/ai/chat/sessions'));
      const row = `[...document.querySelectorAll('li[class*="_row_"]')].find((r) => r.textContent.includes('写真と資料を探す'))?.querySelector('button')`;
      await jsClick(cdp, row);
      const moved = await waitFor(cdp, `location.pathname === '/chat/c-files' && ${threadShows('2026 フォルダの写真と動画です')}`, 15000);
      await evaluate(cdp, '(history.back(), true)');
      const back = await waitFor(cdp, `location.pathname === '/chat/c-ops' && ${threadShows('3 つの操作の確認をお願いします')}`, 15000);
      await SHOT(cdp, 'address-back');
      return { ok: opened && kept === '/chat/c-ops' && noNew && moved && back, detail: { opened, kept, noNew, moved, back } };
    } finally { cdp.close(); }
  },

  // An address the user may not open says so, and the chat opens as it
  // would without (a new conversation), with the address put to it.
  'address-not-found': async () => {
    const { cdp } = await openOwner('/chat/someone-elses', ownerRoutes([]));
    try {
      const said = await waitFor(cdp, bodyHas('この会話は見つからないか、開く権限がありません'), 40000);
      const replaced = await waitFor(cdp, `location.pathname === '/chat/c-new'`, 15000);
      const historyLength = await evaluate(cdp, 'history.length');
      return { ok: said && replaced, detail: { said, replaced, historyLength } };
    } finally { cdp.close(); }
  },

  // The header's share button opens the conversation's links; a new link is
  // made by POST and listed as /share/<token>.
  'share-dialog-makes-a-link': async () => {
    const shares = [];
    const { cdp, log } = await openOwner('/chat/c-files', ownerRoutes(shares));
    try {
      const ready = await waitFor(cdp, `${threadShows('2026 フォルダの写真と動画です')} && !!(${byLabel('この会話を共有')})`, 40000);
      await jsClick(cdp, byLabel('この会話を共有'));
      const dialog = await waitFor(cdp, `!!document.querySelector('[role=dialog][aria-label="会話を共有"]')`, 8000);
      const empty = await waitFor(cdp, bodyHas('共有リンクはまだありません'), 8000);
      await jsClick(cdp, byButtonText('リンクを作成'));
      await sleep(300);
      // The form's own button (the header's turned into "cancel").
      await jsClick(cdp, `[...document.querySelectorAll('[role=dialog] button')].filter((b) => b.textContent.trim() === 'リンクを作成').pop()`);
      const listed = await waitFor(cdp, bodyHas('/share/tok-new'), 8000);
      const posted = log.some((line) => line === 'POST /api/fs/ai/chat/sessions/c-files/shares');
      await SHOT(cdp, 'share-dialog');
      return { ok: ready && dialog && empty && listed && posted, detail: { ready, dialog, empty, listed, posted } };
    } finally { cdp.close(); }
  },

  // The link's page: the conversation read only (no list, no composer, no
  // edit, no card buttons), its title, and the app's files read through the share.
  'shared-page-reads-only': async () => {
    const { cdp, log } = await openShared(sharedRoutes());
    try {
      const shown = await waitFor(cdp, `${threadShows('2026 フォルダの写真と動画です')} && ${threadShows('3 つの操作の確認をお願いします')}`, 40000);
      const titled = await evaluate(cdp, `!!document.querySelector('h1')?.textContent.includes('写真と資料を探す')`);
      const noted = await evaluate(cdp, bodyHas('共有された会話です'));
      const noComposer = await evaluate(cdp, `!document.querySelector('[class*=composerInput]')`);
      const noList = await evaluate(cdp, `!document.querySelector('li[class*="_row_"]')`);
      const noEdit = await evaluate(cdp, `![...document.querySelectorAll('[data-row-key] button')].some((b) => b.getAttribute('aria-label') === '編集')`);
      const noCardButtons = await evaluate(cdp, `!${byButtonText('実行')} && !${byButtonText('却下')}`);
      // The tiles of the first answer are above the bottom, and their pictures load once in view.
      // As a reader does, by the wheel: the thread follows its bottom until someone scrolls up.
      for (let i = 0; i < 12; i += 1) {
        await wheel(cdp, 720, 500, -600);
        await sleep(120);
      }
      const seen = (test) => (async () => {
        for (let i = 0; i < 60; i += 1) {
          if (log.some(test)) return true;
          await sleep(250);
        }
        return false;
      })();
      const thumbsThroughShare = await seen((line) => line.startsWith(`GET /api/v1/public/shares/${TOKEN}/files/`) && line.includes('/thumbnail'));
      await SHOT(cdp, 'shared-page-top');
      // A tile opens the app's viewer, which reads the file through the share too.
      await jsClick(cdp, `document.querySelector('button[aria-label="海.png"]')`);
      const previewThroughShare = await seen((line) => line.includes(`/shares/${TOKEN}/files/00000000-0000-4000-8000-000000000701`) && !line.includes('/thumbnail'));
      const nothingSignedIn = !log.some((line) => /^(GET|POST|PATCH|DELETE) \/api\/fs\//.test(line));
      await SHOT(cdp, 'shared-page-preview');
      const ok = shown && titled && noted && noComposer && noList && noEdit && noCardButtons && thumbsThroughShare && previewThroughShare && nothingSignedIn;
      return { ok, detail: { shown, titled, noted, noComposer, noList, noEdit, noCardButtons, thumbsThroughShare, previewThroughShare, nothingSignedIn, fsCalls: log.filter((l) => l.includes('/api/fs/')).slice(0, 6) } };
    } finally { cdp.close(); }
  },

  // A link with a password asks for it first, then shows the conversation.
  'shared-page-password': async () => {
    const { cdp } = await openShared(sharedRoutes({ password: true }));
    try {
      const asked = await waitFor(cdp, `!!document.querySelector('input[type=password]')`, 40000);
      const hidden = await evaluate(cdp, `!${threadShows('2026 フォルダの写真と動画です')}`);
      await evaluate(cdp, `(() => { const i = document.querySelector('input[type=password]'); i.focus(); return true; })()`);
      await cdp.send('Input.insertText', { text: 'pw' });
      await jsClick(cdp, `document.querySelector('form button[type=submit]')`);
      const shown = await waitFor(cdp, threadShows('2026 フォルダの写真と動画です'), 20000);
      return { ok: asked && hidden && shown, detail: { asked, hidden, shown } };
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
writeFileSync(join(OUT, 'chatShare.json'), JSON.stringify(results, null, 1));
process.exit(Object.values(results).every((r) => r.ok) ? 0 : 1);
