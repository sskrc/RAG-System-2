// node e2e/checks/preview.mjs <label> [test ...]
// Behaviour checks for the full-screen file preview on the mocked API.
import { launch, mockApi, makeInodes, evaluate, waitFor, sleep, click, dblclick, byText, join, writeFileSync, mkdirSync } from '../lib.mjs';

const HERE = new URL('..', import.meta.url).pathname;
const S = (f) => join(HERE, 'samples', f);
const [, , label = 'preview', ...only] = process.argv;
const OUT = join(HERE, 'out', label);
mkdirSync(OUT, { recursive: true });
const APP = process.env.APP || 'http://127.0.0.1:28899';

const files = makeInodes([
  { name: 'a-first.jpg', path: S('photo-c.jpg'), mime: 'image/jpeg' },
  { name: 'b-second.jpg', path: S('photo-c.jpg'), mime: 'image/jpeg' },
  { name: 'c-third.png', path: S('photo-a.png'), mime: 'image/png' },
  { name: 'notes.md', body: '# Title\n\nbody\n', mime: 'text/markdown' },
]);

const mediaFiles = makeInodes([
  { name: 'clip.mp4', path: S('video-a.mp4'), mime: 'video/mp4' },
  { name: 'song.mid', path: join(HERE, 'samples', 'vwa', 'song.mid'), mime: 'audio/midi' },
]);

const key = async (cdp, k, code, vk, text) => {
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk });
  if (text) await cdp.send('Input.dispatchKeyEvent', { type: 'char', text, key: k, code });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk });
};
const ESC = (cdp) => key(cdp, 'Escape', 'Escape', 27);
const RIGHT = (cdp) => key(cdp, 'ArrowRight', 'ArrowRight', 39);
const I = (cdp) => key(cdp, 'i', 'KeyI', 73, 'i');
const R = (cdp) => key(cdp, 'r', 'KeyR', 82, 'r');
const K = (cdp) => key(cdp, 'k', 'KeyK', 75, 'k');
const SPACE = (cdp) => key(cdp, ' ', 'Space', 32, ' ');
/** Smooth scrolling advances with frames; headless Chrome makes them when asked. */
const settleFrames = async (cdp, ms = 1500) => { const end = Date.now() + ms; while (Date.now() < end) { await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 10 }); await sleep(100); } };
const cardTitle = `[...document.querySelectorAll('.full-preview-card .full-preview-title')].map((e) => e.textContent).pop()`;
const topCard = `[...document.querySelectorAll('.full-preview-card')].pop()`;

const harness = () => {
  const counts = {};
  const routes = async (u, request) => {
    const k = `${request.method} ${u.pathname.replace(/[0-9a-f-]{36}/, ':uuid')}`;
    counts[k] = (counts[k] || 0) + 1;
    if (/\/rotate$/.test(u.pathname) && request.method === 'POST') return { status: 200, body: '{}' };
    if (/\/photos\/assets\/by-file\//.test(u.pathname)) return { status: 404, body: '{"error":"not_found"}' };
    if (/\/metadata\/ocr$/.test(u.pathname)) return { status: 204, body: '' };
    return undefined;
  };
  return { routes, counts };
};

const open = async (h, { mobile = false, list = files } = {}) => {
  const cdp = await launch({ dir: OUT, mobile, width: 1440, height: 1000 });
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('rag-theme', 'dark'); localStorage.setItem('i18nextLng', 'ja'); localStorage.setItem('rag-ui-language', 'ja'); } catch (e) {}` });
  await mockApi(cdp, { inodesByParent: { 1: list }, routes: h.routes });
  await cdp.send('Page.navigate', { url: APP + '/' });
  await sleep(2000);
  if (!(await waitFor(cdp, `!!(${byText(list[0].name)})`, 30000))) throw new Error('list not ready');
  return cdp;
};
const openFile = async (cdp, name) => {
  await dblclick(cdp, byText(name));
  if (!(await waitFor(cdp, `!!document.querySelector('.full-preview-card')`, 15000))) throw new Error('preview did not open');
  await sleep(1200);
};

const TESTS = {
  // After stepping to the next photo (and the slide finishing), `i` still scrolls the page to the info.
  'info-after-step': async () => {
    const h = harness();
    const cdp = await open(h);
    try {
      await openFile(cdp, 'a-first.jpg');
      const first = await evaluate(cdp, cardTitle);
      await RIGHT(cdp);
      await sleep(2000);
      const second = await evaluate(cdp, cardTitle);
      const cards = await evaluate(cdp, `document.querySelectorAll('.full-preview-card').length`);
      await I(cdp);
      await settleFrames(cdp);
      const scrolled = await evaluate(cdp, `(${topCard})?.querySelector('.full-preview-scroll-page')?.scrollTop ?? -1`);
      const toggled = await evaluate(cdp, `(${topCard})?.querySelector('.full-preview-header button[aria-label="画像に戻る"], .full-preview-header button[title="画像に戻る"]') ? true : (${topCard})?.querySelector('.full-preview-header')?.innerHTML.includes('lucide-image')`);
      await I(cdp);
      await settleFrames(cdp);
      const back = await evaluate(cdp, `(${topCard})?.querySelector('.full-preview-scroll-page')?.scrollTop ?? -1`);
      return { ok: first === 'a-first.jpg' && second === 'b-second.jpg' && cards === 1 && scrolled > 100 && back < 20, detail: { first, second, cards, scrolled, toggled, back } };
    } finally { cdp.close(); }
  },

  // r turns the picture, once per press, and tells the server.
  'rotate': async () => {
    const h = harness();
    const cdp = await open(h);
    try {
      await openFile(cdp, 'a-first.jpg');
      const turned = (deg) => `[...(${topCard}).querySelectorAll('*')].some((e) => e.style && e.style.transform && e.style.transform.includes('rotate(${deg}deg)'))`;
      await R(cdp);
      const once = await waitFor(cdp, turned(90), 5000);
      await sleep(600);
      await R(cdp);
      const twice = await waitFor(cdp, turned(180), 5000);
      await sleep(600);
      const posts = h.counts['POST /api/fs/files/:uuid/rotate'] || 0;
      // Another file starts unturned.
      await RIGHT(cdp);
      await sleep(2000);
      const nextTurned = await evaluate(cdp, `[...(${topCard}).querySelectorAll('*')].some((e) => e.style && e.style.transform && /rotate\\((90|180|270)deg\\)/.test(e.style.transform))`);
      return { ok: once && twice && posts === 2 && !nextTurned, detail: { once, twice, posts, nextTurned } };
    } finally { cdp.close(); }
  },

  // An unsaved edit: Escape asks; Escape again only closes the question; discard closes the preview.
  'dirty-close': async () => {
    const h = harness();
    const cdp = await open(h);
    try {
      await evaluate(cdp, `(() => { class WS { constructor(u) { this.url = u; this.readyState = 0; } send() {} close() {} addEventListener() {} removeEventListener() {} } WS.CONNECTING = 0; WS.OPEN = 1; WS.CLOSING = 2; WS.CLOSED = 3; window.WebSocket = WS; return true; })()`);
      await openFile(cdp, 'notes.md');
      if (!(await waitFor(cdp, `!!document.querySelector('.full-preview-card .monaco-editor .view-lines')`, 60000))) return { ok: false, detail: 'editor' };
      await sleep(800);
      const at = await evaluate(cdp, `(() => { const r = document.querySelector('.full-preview-card .monaco-editor .view-lines').getBoundingClientRect(); return { x: r.x + 40, y: r.y + 8 }; })()`);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: at.x, y: at.y, button: 'left', clickCount: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x, y: at.y, button: 'left', clickCount: 1 });
      await sleep(300);
      await cdp.send('Input.insertText', { text: 'edit ' });
      const dirty = await waitFor(cdp, `!!${byText('変更を保存', 'button')}`, 10000);
      // Escape from the editor would be the editor's; move the focus to the card first.
      await evaluate(cdp, `(() => { document.activeElement?.blur?.(); return 1; })()`);
      await ESC(cdp);
      const asked = await waitFor(cdp, `!!${byText('保存して閉じる', 'button')}`, 8000);
      await sleep(600);
      await ESC(cdp);
      const dismissed = await waitFor(cdp, `!${byText('保存して閉じる', 'button')}`, 5000);
      const stillOpen = await evaluate(cdp, `!!document.querySelector('.full-preview-card')`);
      await click(cdp, `document.querySelector('.full-preview-header button[aria-label="閉じる"]')`);
      await waitFor(cdp, `!!${byText('変更を破棄', 'button')}`, 8000);
      await sleep(600);
      await click(cdp, byText('変更を破棄', 'button'));
      const closed = await waitFor(cdp, `!document.querySelector('.full-preview-card')`, 8000);
      return { ok: dirty && asked && dismissed && stillOpen && closed, detail: { dirty, asked, dismissed, stillOpen, closed } };
    } finally { cdp.close(); }
  },

  // The player's keys are the player's (its own registry scope): k plays and
  // pauses the video the preview opened with focus in it, and Escape still
  // closes the preview. The MIDI player plays on Space.
  'player-keys': async () => {
    const h = harness();
    const cdp = await open(h, { list: mediaFiles });
    try {
      await openFile(cdp, 'clip.mp4');
      const video = `(${topCard})?.querySelector('video')`;
      if (!(await waitFor(cdp, `!!${video} && ${video}.readyState >= 1`, 20000))) return { ok: false, detail: 'video' };
      await sleep(800);
      const focused = await evaluate(cdp, `!!(${topCard})?.querySelector('[data-media-player]')?.contains(document.activeElement)`);
      const before = await evaluate(cdp, `${video}.paused`);
      await K(cdp);
      await sleep(700);
      const toggled = await evaluate(cdp, `${video}.paused`);
      await K(cdp);
      await sleep(700);
      const back = await evaluate(cdp, `${video}.paused`);
      await ESC(cdp);
      const closed = await waitFor(cdp, `!document.querySelector('.full-preview-card')`, 8000);
      await sleep(800);
      await openFile(cdp, 'song.mid');
      const playButton = (label) => `(${topCard})?.querySelector('button[aria-label="${label}"]')`;
      const midiReady = await waitFor(cdp, `!!${playButton('再生')}`, 30000);
      await sleep(800);
      await SPACE(cdp);
      const midiPlaying = await waitFor(cdp, `!!${playButton('一時停止')}`, 15000);
      await SPACE(cdp);
      const midiStopped = await waitFor(cdp, `!!${playButton('再生')}`, 10000);
      return {
        ok: focused && toggled !== before && back === before && closed && midiReady && midiPlaying && midiStopped,
        detail: { focused, before, toggled, back, closed, midiReady, midiPlaying, midiStopped },
      };
    } finally { cdp.close(); }
  },

  // A sideways swipe on a phone steps to the next file.
  'swipe': async () => {
    const h = harness();
    const cdp = await open(h, { mobile: true });
    try {
      await openFile(cdp, 'a-first.jpg');
      const shell = await evaluate(cdp, `(() => { const r = (${topCard}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 3 }; })()`);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: shell.x + 120, y: shell.y }] });
      for (let i = 1; i <= 6; i++) { await sleep(20); await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: shell.x + 120 - i * 40, y: shell.y + 2 }] }); }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(2000);
      const title = await evaluate(cdp, cardTitle);
      return { ok: title === 'b-second.jpg', detail: { title } };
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
writeFileSync(join(OUT, 'preview.json'), JSON.stringify(results, null, 1));
process.exit(Object.values(results).every((r) => r.ok) ? 0 : 1);
