// node e2e/checks/preview.mjs <label> [test ...]
// Behaviour checks for the full-screen file preview on the mocked API.
import { launch, mockApi, makeInodes, evaluate, waitFor, sleep, click, clickAt, dblclick, byText, key as pressKey, shot, openTouch, tapAt, join, readFileSync, writeFileSync, mkdirSync } from '../lib.mjs';

import { execFileSync } from 'node:child_process';
import { chatRoutes, conversation, U, A } from '../scenarios/chat.mjs';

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

// SysDynLab's sample model (its packages/mdl/samples/population.mdl).
const vensimFiles = makeInodes([{ name: 'population.mdl', path: S('population.mdl'), mime: 'text/plain' }]);

const m3u = '#EXTM3U\n#EXTINF:3,Tone A\ntone-a.mp3\n#EXTINF:3,Tone B\ntone-b.mp3\n';
const m3u8 = '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:1\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:1.0,\nseg0.ts\n#EXTINF:1.0,\nseg1.ts\n#EXT-X-ENDLIST\n';
const attachedFiles = makeInodes([
  { name: 'clip.flv', path: join(HERE, 'samples', 'vwa', 'clip.flv'), mime: 'video/x-flv' },
  { name: 'mix.m3u', body: m3u, mime: 'audio/x-mpegurl' },
  { name: 'seg0.ts', path: join(HERE, 'samples', 'vwb', 'seg0.ts'), mime: 'video/mp2t' },
  { name: 'seg1.ts', path: join(HERE, 'samples', 'vwb', 'seg1.ts'), mime: 'video/mp2t' },
  { name: 'stream.m3u8', body: m3u8, mime: 'application/vnd.apple.mpegurl' },
  { name: 'tone-a.mp3', path: S('tone-a.mp3') },
  { name: 'tone-b.mp3', path: S('tone-b.mp3') },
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

/** The point of `sel` inside the preview's frame, in the page's coordinates. */
const inFrame = (cdp, sel) => evaluate(cdp, `(() => { const f = (${topCard})?.querySelector('iframe'); const e = f?.contentDocument?.querySelector(${JSON.stringify(sel)}); if (!e) return null; const a = f.getBoundingClientRect(), b = e.getBoundingClientRect(); return { x: a.x + b.x + b.width / 2, y: a.y + b.y + b.height / 2 }; })()`);

/**
 * The preview the server makes (VP9/Opus, smaller) and its original, 24 s of a
 * moving test picture and a tone, made here with ffmpeg; and what the page shows of them.
 */
const madePreview = () => {
  const [original, preview] = [join(OUT, 'handoff.mp4'), join(OUT, 'handoff.webm')];
  const run = (args) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', ...args]);
  run(['-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=24', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=24',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '60', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', original]);
  run(['-i', original, '-vf', 'scale=320:-2', '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-crf', '45', '-b:v', '0', '-c:a', 'libopus', '-b:a', '64k', preview]);
  return { original, preview };
};
/** In the page: each frame the videos present, and at each paint which one is on top and what covers it. */
const watchVideos = `(() => {
  const card = ${topCard}; const log = window.__shown = []; const latest = new WeakMap();
  const follow = (v) => { if (latest.has(v)) return; latest.set(v, null); const next = (now, meta) => { latest.set(v, { media: meta.mediaTime, at: meta.expectedDisplayTime }); v.requestVideoFrameCallback(next); }; v.requestVideoFrameCallback(next); };
  const paint = () => {
    const videos = [...card.querySelectorAll('video')]; videos.forEach(follow);
    const seen = videos.map((v, i) => { const c = getComputedStyle(v); return { v, i, opacity: Number(c.opacity), z: Number(c.zIndex) || 0 }; }).filter((x) => x.opacity > 0);
    const top = [...seen].sort((a, b) => a.z - b.z || a.i - b.i).pop();
    const frame = top && latest.get(top.v);
    log.push({ t: performance.now(), src: top ? (top.v.src.includes('/preview') ? 'preview' : 'original') : null, faded: !top || top.opacity < 1, frame, time: top?.v.currentTime, paused: top?.v.paused,
      sound: videos.filter((v) => !v.muted && !v.paused).reduce((sum, v) => sum + v.volume, 0),
      covered: [...card.querySelectorAll('*')].some((e) => { const c = getComputedStyle(e); return c.backdropFilter.includes('blur') && e.getBoundingClientRect().width > 600 && e.querySelector('svg') && e.closest('[data-media-player]'); }) });
    requestAnimationFrame(paint);
  };
  requestAnimationFrame(paint); })()`;

const TESTS = {
  // "Load the original" on a slow connection: the picture plays on, uncovered,
  // and at the swap neither goes back nor skips, also when the viewer seeks meanwhile;
  // paused, it stays on its frame.
  'video-original': async () => {
    const { original, preview } = madePreview();
    const list = makeInodes([{ name: 'trip.mp4', path: original, mime: 'video/mp4' }]);
    const bytes = { original: list[0].__bytes, preview: readFileSync(preview) };
    const uuid = list[0].file_uuid;
    const serve = (b, request, contentType) => {
      const [, from, to] = /bytes=(\d+)-(\d*)/.exec(request.headers.Range || request.headers.range || '') || [];
      // In pieces, so that a seek costs a round trip.
      const start = Number(from || 0); const end = Math.min(b.length - 1, to ? Number(to) : Infinity, start + 1024 * 1024);
      return { status: 206, body: b.subarray(start, end + 1), contentType, headers: [{ name: 'Accept-Ranges', value: 'bytes' }, { name: 'Content-Range', value: `bytes ${start}-${end}/${b.length}` }] };
    };
    const routes = async (u, request) => {
      if (/\/photos\/assets\/by-file\//.test(u.pathname)) return { status: 200, body: JSON.stringify({ asset: { id: 9, file_uuid: uuid, filename: 'trip.mp4', media_type: 'video', mime: 'video/mp4', extension: 'mp4', derivative_status: 'ready', preview_url: '/api/fs/photos/assets/9/preview', thumbnail_url: null }, faces: [] }) };
      if (/\/assets\/9\/preview$/.test(u.pathname)) return serve(bytes.preview, request, 'video/webm');
      if (u.pathname === `/api/fs/files/${uuid}`) { await sleep(400); return serve(bytes.original, request, 'video/mp4'); }
      return undefined;
    };
    const run = async (name, { playing, seek }) => {
      const cdp = await open({ routes }, { list });
      try {
        await openFile(cdp, 'trip.mp4');
        const video = `(${topCard}).querySelector('video')`;
        if (!(await waitFor(cdp, `${video}?.src.includes('/preview') && ${video}.readyState >= 2`, 15000))) return { ok: false, why: 'no preview' };
        await evaluate(cdp, `${video}.currentTime = 5`);
        if (playing) await K(cdp);
        await sleep(1200);
        await evaluate(cdp, watchVideos);
        await click(cdp, `(${topCard}).querySelector('button[aria-haspopup="menu"]')`);
        await sleep(200);
        await click(cdp, `(${topCard}).querySelector('[role="menuitem"]')`);
        if (seek) await evaluate(cdp, `${video}.currentTime = ${seek}`);
        const swapped = await waitFor(cdp, `window.__shown.at(-1).src === 'original'`, 12000);
        await sleep(1000);
        const keys = await evaluate(cdp, `!!document.activeElement?.closest('[data-media-player]')`);
        await shot(cdp, `video-original-${name}`);
        const log = await evaluate(cdp, 'window.__shown');
        const at = log.findIndex((x) => x.src === 'original');
        const near = log.slice(Math.max(1, at - 30), at + 30);
        const median = (xs) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];
        const across = (of, xs = near) => { const [b, a] = ['preview', 'original'].map((src) => xs.filter((x) => x.src === src).map(of)); return a.length && b.length ? Math.round(median(a) - median(b)) : null; };
        // How far the film's clock moved at the swap against the wall's (ms), and
        // the same of the frames presented (rough: software drawing drops frames).
        const jump = across((x) => x.time * 1000 - (playing ? x.t : 0));
        const frames = playing ? across((x) => x.frame.media * 1000 - x.frame.at, near.filter((x) => x.frame)) : null;
        const stills = near.filter((x) => x.frame).map((x) => x.frame.media * 1000);
        const back = Math.round(Math.min(0, ...stills.slice(1).map((m, i) => m - stills[i])));
        const quiet = playing ? Math.min(...near.map((x) => x.sound)) : null;
        const detail = { swapped, at: at > 0 ? Number(log[at].time.toFixed(2)) : null, paints: near.length, jump, frames, back, quiet: quiet === null ? null : Number(quiet.toFixed(2)), faded: near.filter((x) => x.faded).length, covered: log.filter((x) => x.covered).length, stopped: near.filter((x) => x.paused === playing).length, keys, errors: cdp.errors() };
        return { ok: swapped && jump !== null && Math.abs(jump) <= 40 && back >= -50 && (quiet === null || quiet >= 0.7) && !detail.faded && !detail.covered && !detail.stopped && keys && !detail.errors.length, ...detail };
      } finally { cdp.close(); }
    };
    const [playing, paused, moved] = await Promise.all([run('playing', { playing: true }), run('paused', { playing: false }), run('moved', { playing: true, seek: 14 })]);
    return { ok: playing.ok && paused.ok && moved.ok && moved.at >= 14, detail: { playing, paused, moved } };
  },


  // Two quick taps on the right half skip 10 s ahead and do not play.
  'video-double-tap': async () => {
    const h = harness();
    const cdp = await open(h, { mobile: true, list: makeInodes([{ name: 'trip.mp4', path: madePreview().original, mime: 'video/mp4' }]) });
    try {
      await openTouch(cdp, 'trip.mp4');
      const video = `(${topCard})?.querySelector('video')`;
      if (!(await waitFor(cdp, `${video}?.readyState >= 1`, 15000))) return { ok: false, detail: 'video' };
      await sleep(1000);
      const at = await evaluate(cdp, `(() => { const r = ${video}.getBoundingClientRect(); return { x: r.x + r.width * 0.75, y: r.y + r.height / 2 }; })()`);
      for (let i = 0; i < 2; i++) await tapAt(cdp, at.x, at.y);
      await sleep(700);
      const [time, paused] = await evaluate(cdp, `[${video}.currentTime, ${video}.paused]`);
      return { ok: Math.abs(time - 10) < 0.1 && paused, detail: { time, paused } };
    } finally { cdp.close(); }
  },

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

  // A stream a library feeds (FLV through mpegts.js, HLS through hls.js)
  // plays in the app's player with its keys; a playlist's tracks play from
  // the app's transport bar and Space. None of them is the browser's
  // <video controls> / <audio controls> any more.
  'attached-sources': async () => {
    const h = harness();
    const cdp = await open(h, { list: attachedFiles });
    try {
      const video = `(${topCard})?.querySelector('video')`;
      const bare = `!!(${topCard})?.querySelector('video[controls], audio[controls]')`;
      await openFile(cdp, 'clip.flv');
      const flvReady = await waitFor(cdp, `!!${video} && ${video}.readyState >= 1`, 20000);
      const flvBare = await evaluate(cdp, bare);
      const before = await evaluate(cdp, `${video}.paused`);
      await K(cdp);
      const flvToggled = await waitFor(cdp, `${video}.paused !== ${before}`, 5000);
      await ESC(cdp);
      await waitFor(cdp, `!document.querySelector('.full-preview-card')`, 8000);
      await sleep(800);

      await openFile(cdp, 'stream.m3u8');
      const hlsReady = await waitFor(cdp, `!!${video} && ${video}.readyState >= 1`, 20000);
      const hlsBare = await evaluate(cdp, bare);
      const hlsTransport = await evaluate(cdp, `!!(${topCard})?.querySelector('[data-media-player] button[aria-label="再生"], [data-media-player] button[aria-label="一時停止"]')`);
      await ESC(cdp);
      await waitFor(cdp, `!document.querySelector('.full-preview-card')`, 8000);
      await sleep(800);

      await openFile(cdp, 'mix.m3u');
      const audio = `(${topCard})?.querySelector('audio')`;
      const bar = `(${topCard})?.querySelector('.vw-bar--bottom button[aria-label="再生"], .vw-bar--bottom button[aria-label="一時停止"]')`;
      const listReady = await waitFor(cdp, `!!${bar} && !${bar}.disabled`, 20000);
      const m3uBare = await evaluate(cdp, bare);
      await click(cdp, bar);
      const playing = await waitFor(cdp, `!!${audio} && !${audio}.paused`, 10000);
      await evaluate(cdp, `(document.activeElement?.blur?.(), true)`);
      await SPACE(cdp);
      const pausedBySpace = await waitFor(cdp, `${audio}.paused`, 5000);
      return {
        ok: flvReady && !flvBare && flvToggled && hlsReady && !hlsBare && hlsTransport && listReady && !m3uBare && playing && pausedBySpace,
        detail: { flvReady, flvBare, flvToggled, hlsReady, hlsBare, hlsTransport, listReady, m3uBare, playing, pausedBySpace },
      };
    } finally { cdp.close(); }
  },

  // A Vensim model opens in SysDynLab's editor (public/libs/sysdynlab) and runs; an
  // edit makes the file unsaved (the header's save button), and saving writes the
  // .mdl the editor gives back (webvensim-integration-2026-10-28.md).
  'vensim': async () => {
    const h = harness();
    const puts = [];
    const routes = async (u, request, body) => {
      if (request.method === 'PUT' && /\/api\/fs\/files\/[^/]+$/.test(u.pathname)) {
        puts.push(body || '');
        return { status: 204, body: '' };
      }
      return h.routes(u, request);
    };
    const cdp = await open({ ...h, routes }, { list: vensimFiles });
    try {
      await openFile(cdp, 'population.mdl');
      const opened = await waitFor(cdp, `!!(${topCard})?.querySelector('iframe')?.contentDocument?.querySelector('[data-name="Population"]')`, 30000);
      // Live Tuning is on: the model compiled and ran in the editor's worker
      const ran = await waitFor(cdp, `((${topCard})?.querySelector('iframe')?.contentDocument?.body?.innerText || '').includes('モデル OK')`, 15000);
      await shot(cdp, 'vensim-desktop');
      const at = await inFrame(cdp, '[data-name="birth rate normal"]');
      if (!at) return { ok: false, detail: { opened, ran, step: 'variable' } };
      await clickAt(cdp, at.x, at.y);
      await sleep(500);
      const cm = await inFrame(cdp, '.cm-content');
      if (!cm) return { ok: false, detail: { opened, ran, step: 'equation editor' } };
      await clickAt(cdp, cm.x, cm.y);
      await pressKey(cdp, 'a', { modifiers: 2 });
      await cdp.send('Input.insertText', { text: '0.05' });
      await pressKey(cdp, 'Enter', { modifiers: 2 });
      const unsaved = await waitFor(cdp, `!!${byText('変更を保存', 'button')}`, 10000);
      if (!unsaved) return { ok: false, detail: { opened, ran, unsaved } };
      await click(cdp, byText('変更を保存', 'button'));
      for (let i = 0; i < 50 && !puts.length; i++) await sleep(100);
      const wrote = puts.length;
      const savedState = await waitFor(cdp, `!${byText('変更を保存', 'button')} && ((${topCard})?.innerText || '').includes('保存しました')`, 10000);
      const body = puts[0] || '';
      return {
        ok: opened && ran && unsaved && wrote === 1 && savedState && body.startsWith('{UTF-8}') && /birth rate normal\s*=\s*0\.05/.test(body),
        detail: { opened, ran, unsaved, puts: puts.length, savedState, head: body.slice(0, 40) },
      };
    } finally { cdp.close(); }
  },

  // The same editor on a phone: the frame has the preview's own size (it is not
  // scaled), and the editor lays itself out for a phone, its tools in a row
  // (webvensim-phone-ui-2026-10-29.md).
  'vensim-mobile': async () => {
    const h = harness();
    const cdp = await open(h, { mobile: true, list: vensimFiles });
    try {
      if (!(await openTouch(cdp, 'population.mdl'))) return { ok: false, detail: 'preview did not open' };
      const opened = await waitFor(cdp, `!!(${topCard})?.querySelector('iframe')?.contentDocument?.querySelector('[data-name="Population"]')`, 30000);
      await sleep(1500);
      await shot(cdp, 'vensim-mobile');
      const layout = await evaluate(cdp, `(() => {
        const f = (${topCard}).querySelector('iframe'); const r = f.getBoundingClientRect();
        const w = f.contentWindow; const tools = f.contentDocument.querySelector('[role="toolbar"][aria-label="ツール"]')?.getBoundingClientRect();
        return { box: [Math.round(r.width), Math.round(r.height)], window: [w.innerWidth, w.innerHeight], fits: r.right <= innerWidth + 1,
          toolsInRow: !!tools && tools.width > tools.height, overflow: f.contentDocument.documentElement.scrollWidth > w.innerWidth };
      })()`);
      const unscaled = Math.abs(layout.box[0] - layout.window[0]) <= 1 && Math.abs(layout.box[1] - layout.window[1]) <= 1;
      return { ok: opened && layout.fits && unscaled && layout.toolsInRow && !layout.overflow, detail: { opened, unscaled, ...layout } };
    } finally { cdp.close(); }
  },

  // A text file opened from the chat saves like one opened from the explorer:
  // the preview writes the file itself (AR-81), whoever opened it.
  'text-saves-from-chat': async () => {
    const notes = files[3];
    const conv = conversation('c-save', 'メモを見せる', [
      U('メモを見せて'),
      A('これです。', { presented_files: [{ id: String(notes.id), name: 'notes.md', place: '/docs', path: '/docs/notes.md', uuid: notes.file_uuid, content_version: 1, size: notes.size }] }),
    ]);
    const puts = [];
    const base = chatRoutes({ active: conv });
    const routes = async (u, request, body) => {
      if (request.method === 'PUT' && /\/api\/fs\/files\/[^/]+$/.test(u.pathname)) { puts.push(body || ''); return { status: 204, body: '' }; }
      if (/\/photos\/assets\/by-file\//.test(u.pathname)) return { status: 404, body: '{"error":"not_found"}' };
      return base(u, request);
    };
    const cdp = await launch({ dir: OUT, width: 1440, height: 1000 });
    try {
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('rag-theme', 'dark'); localStorage.setItem('i18nextLng', 'ja'); localStorage.setItem('rag-ui-language', 'ja'); } catch (e) {}` });
      await mockApi(cdp, { inodesByParent: { 1: files }, shell: { ai_processing_enabled: true }, routes });
      await cdp.send('Page.navigate', { url: APP + '/chat' });
      const row = `[...document.querySelectorAll('li[class*="_row_"]')].find((r) => r.textContent.includes('メモを見せる'))?.querySelector('button')`;
      if (!(await waitFor(cdp, `!!(${row})`, 40000))) return { ok: false, detail: 'session list' };
      await evaluate(cdp, `(${row}).click()`);
      const tile = `[...document.querySelectorAll('[data-row-key] button')].find((b) => b.textContent.includes('notes.md') && !b.getAttribute('aria-label'))`;
      if (!(await waitFor(cdp, `!!(${tile})`, 40000))) return { ok: false, detail: 'tile' };
      await evaluate(cdp, `(${tile}).click()`);
      if (!(await waitFor(cdp, `!!document.querySelector('.full-preview-card .monaco-editor .view-lines')`, 60000))) return { ok: false, detail: 'editor' };
      // The text itself is on screen: the model is loaded and takes the typing.
      if (!(await waitFor(cdp, `(document.querySelector('.full-preview-card .monaco-editor .view-lines')?.textContent || '').includes('Title')`, 30000))) return { ok: false, detail: 'text' };
      await sleep(800);
      const at = await evaluate(cdp, `(() => { const r = document.querySelector('.full-preview-card .monaco-editor .view-lines').getBoundingClientRect(); return { x: r.x + 40, y: r.y + 8 }; })()`);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: at.x, y: at.y, button: 'left', clickCount: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x, y: at.y, button: 'left', clickCount: 1 });
      await sleep(300);
      await cdp.send('Input.insertText', { text: 'edit ' });
      const dirty = await waitFor(cdp, `!!${byText('変更を保存', 'button')}`, 10000);
      if (!dirty) return { ok: false, detail: { dirty } };
      await click(cdp, byText('変更を保存', 'button'));
      for (let i = 0; i < 50 && !puts.length; i++) await sleep(100);
      const saved = await waitFor(cdp, `!${byText('変更を保存', 'button')}`, 10000);
      return { ok: dirty && puts.length === 1 && puts[0].includes('edit ') && saved, detail: { dirty, puts: puts.length, body: (puts[0] || '').slice(0, 40), saved } };
    } finally { cdp.close(); }
  },

  // A file opened from the chat takes a history entry (ChatHost.BackLayer):
  // Back closes the preview and the chat stays; closing it by hand takes the
  // entry away again, so the next Back does not land on a dead one.
  'chat-preview-back': async () => {
    const notes = files[3];
    const conv = conversation('c-back', 'メモを見せる', [
      U('メモを見せて'),
      A('これです。', { presented_files: [{ id: String(notes.id), name: 'notes.md', place: '/docs', path: '/docs/notes.md', uuid: notes.file_uuid, content_version: 1, size: notes.size }] }),
    ]);
    const base = chatRoutes({ active: conv });
    const routes = async (u, request) => {
      if (/\/photos\/assets\/by-file\//.test(u.pathname)) return { status: 404, body: '{"error":"not_found"}' };
      return base(u, request);
    };
    const cdp = await launch({ dir: OUT, width: 1440, height: 1000 });
    try {
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('rag-theme', 'dark'); localStorage.setItem('i18nextLng', 'ja'); localStorage.setItem('rag-ui-language', 'ja'); } catch (e) {}` });
      await mockApi(cdp, { inodesByParent: { 1: files }, shell: { ai_processing_enabled: true }, routes });
      await cdp.send('Page.navigate', { url: APP + '/chat' });
      const row = `[...document.querySelectorAll('li[class*="_row_"]')].find((r) => r.textContent.includes('メモを見せる'))?.querySelector('button')`;
      if (!(await waitFor(cdp, `!!(${row})`, 40000))) return { ok: false, detail: 'session list' };
      await evaluate(cdp, `(${row}).click()`);
      const tile = `[...document.querySelectorAll('[data-row-key] button')].find((b) => b.textContent.includes('notes.md') && !b.getAttribute('aria-label'))`;
      if (!(await waitFor(cdp, `!!(${tile})`, 40000))) return { ok: false, detail: 'tile' };
      const open = async () => {
        await evaluate(cdp, `(${tile}).click()`);
        return waitFor(cdp, `!!document.querySelector('.full-preview-card')`, 30000);
      };
      const state = () => evaluate(cdp, `({ path: location.pathname, preview: !!document.querySelector('.full-preview-card'), chat: !!document.querySelector('[data-row-key]') })`);
      const opened = await open();
      await sleep(500);
      const length = await evaluate(cdp, `history.length`);
      await evaluate(cdp, `history.back()`);
      const closedByBack = await waitFor(cdp, `!document.querySelector('.full-preview-card')`, 10000);
      const afterBack = await state();
      const reopened = await open();
      await sleep(500);
      await pressKey(cdp, 'Escape');
      const closedByHand = await waitFor(cdp, `!document.querySelector('.full-preview-card')`, 10000);
      await sleep(500);
      const afterHand = await state();
      const ok = opened && closedByBack && afterBack.path === '/chat/c-back' && afterBack.chat && reopened && closedByHand && afterHand.path === '/chat/c-back' && afterHand.chat;
      return { ok, detail: { opened, length, closedByBack, afterBack, reopened, closedByHand, afterHand } };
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
