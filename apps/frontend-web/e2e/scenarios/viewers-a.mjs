// Viewer scenarios (A): one file preview per scenario for the audio, video,
// image and common viewers under src/components/FileExplorer/Viewers/, put in
// a rendered, settled state so computed styles can be compared before and
// after a CSS refactor.
//
// Every scenario carries its own `inodesByParent` (run-vwa.mjs passes
// `sc.inodesByParent || { 1: rootFiles }` to mockApi) and lists only the file
// it opens. Fixed data only: the page's Date and Math.random are frozen by the
// runner. Players are captured paused (or stopped), never mid-playback.
//
// Samples live in samples/vwa/ (made once with small generators, ImageMagick
// and ffmpeg, and committed; nothing downloaded).
//
// Endpoints answered here besides lib.mjs's defaults (shapes from the viewers):
//   GET /api/fs/files/<uuid>/thumbnail            DdsPreview (server-drawn PNG), AudioAnalysisPlayer artwork,
//                                                 explorer row thumbnails (Object storage only)
//   GET /api/fs/files/<uuid>/transcript           TranscriptPanel ({ units: [{ unit_type: 'media_transcript',
//                                                 source_text, custom_fields: { transcription_chunks } }] })
//   GET /api/fs/photos/assets/by-file/<uuid>      FullPreviewOverlay photo detail -> VideoPlayer preview source
//   GET /api/fs/photos/assets/<id>/preview|thumbnail   the ready preview derivative / poster (Range-aware)
//   POST /api/fs/music/score/render               AbcScoreViewer: the backend's answer for samples/vwa/song.abc
//                                                 (song.abc.render.json, made by core's music_score from that file)
// Rich metadata (/files/<uuid>/metadata/rich) comes from each inode's `rich`.
//
// Not reachable: MediaInfoPanel's video fallback in FullPreviewOverlay: every video extension without a registry
// viewer (.avi, .wmv, ...) takes the inline media page (VideoPlayer) first, so
// the "cannot play" card with MediaInfoPanel is reached for audio only (.aiff).

import { click, waitFor, evaluate, byText, boxOf, sleep, openTouch, tap, tapAt, makeInodes, readFileSync, join, defaultExternalServices } from '../lib.mjs';

const HERE = new URL('..', import.meta.url).pathname;
const S = (f) => join(HERE, 'samples', f);
const V = (f) => join(HERE, 'samples', 'vwa', f);
const json = (o, status = 200) => ({ status, body: JSON.stringify(o) });
const idOfUuid = (u) => Number(String(u).slice(-12));
const OBJ = { storage_mode: 'Object' };
const CARD = '.full-preview-card';

// --- data -----------------------------------------------------------------

const videoRich = {
  format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '4.000000', bit_rate: '236000', tags: { title: 'テスト動画' } },
  streams: [
    { index: 0, codec_type: 'video', codec_name: 'h264', codec_long_name: 'H.264 / AVC / MPEG-4 AVC / MPEG-4 part 10', width: 320, height: 240, avg_frame_rate: '25/1', bit_rate: '200000', pix_fmt: 'yuv420p' },
    { index: 1, codec_type: 'audio', codec_name: 'aac', codec_long_name: 'AAC (Advanced Audio Coding)', sample_rate: '44100', channels: 1, bit_rate: '36000' },
  ],
};

const chunks = (lines) => lines.map(([text, start, end]) => ({ text, start, end }));
const transcriptReport = (uuid, lines) => ({
  file_uuid: uuid, filename: 'media', point_count: 1,
  units: [{
    unit_index: 0, unit_type: 'media_transcript', unit_type_label: '文字起こし', modality: 'audio', search_role: 'primary',
    source_text: lines.map((l) => l[0]).join(''),
    custom_fields: { transcription_chunks: chunks(lines) },
  }],
});
const audioLines = [['こんにちは。', 0, 0.9], ['これは試験用の音声です。', 1.2, 2.1], ['最後の一文です。', 2.3, 2.9]];
const videoLines = [['こんにちは、テスト動画です。', 0, 1.2], ['画面に四角が動いています。', 1.5, 2.6], ['これで終わりです。', 3.0, 3.9]];

const T0 = 1790000000;
const videoPhotoDetail = {
  asset: {
    size: 117862, mime: 'video/mp4', media_type: 'video', width: 320, height: 240, duration_ms: 4000, captured_at: '2026-09-21T08:42:10Z', modified_at: T0,
    photo_index_status: 'done', derivative_status: 'ready', face_count: 0, has_faces: false,
    preview_url: '/api/fs/photos/assets/9/preview?v=1', thumbnail_url: '/api/fs/photos/assets/9/thumbnail?v=1', high_quality_url: null,
  },
  faces: [],
};

// --- routes ---------------------------------------------------------------

/** Bytes with Range support (a <video> element asks for ranges). */
const ranged = (request, bytes, contentType) => {
  const range = request.headers.Range || request.headers.range;
  if (range) {
    const [, s, e] = /bytes=(\d+)-(\d*)/.exec(range) || [];
    const start = Number(s); const end = e ? Math.min(Number(e), bytes.length - 1) : bytes.length - 1;
    return { status: 206, body: bytes.subarray(start, end + 1), contentType, headers: [{ name: 'Content-Range', value: `bytes ${start}-${end}/${bytes.length}` }, { name: 'Accept-Ranges', value: 'bytes' }] };
  }
  return { status: 200, body: bytes, contentType, headers: [{ name: 'Accept-Ranges', value: 'bytes' }] };
};

/**
 * opts:
 *   thumbs:     { [id]: sample path }   /files/<uuid>/thumbnail (PNG)
 *   transcript: { [id]: lines }          /files/<uuid>/transcript
 *   photo:      { [id]: detail }         /photos/assets/by-file/<uuid>
 */
const vwaRoutes = (opts = {}) => async (url, request) => {
  const p = url.pathname; let m;
  if ((m = p.match(/^\/api\/fs\/files\/([^/]+)\/thumbnail$/))) {
    const f = (opts.thumbs || {})[idOfUuid(m[1])];
    return f ? { body: readFileSync(f), contentType: 'image/png' } : json({ error: 'not_found' }, 404);
  }
  // The seek bar's storyboard (VideoSeekBar): 404 until made, as the server answers.
  if ((m = p.match(/^\/api\/fs\/files\/([^/]+)\/storyboard(\/image)?$/))) {
    const board = (opts.storyboard || {})[idOfUuid(decodeURIComponent(m[1]))];
    if (!board) return { status: 404, body: '' };
    return m[2] ? { body: readFileSync(board.image), contentType: 'image/jpeg' } : json(board.layout);
  }
  if ((m = p.match(/^\/api\/fs\/files\/([^/]+)\/transcript$/))) {
    const lines = (opts.transcript || {})[idOfUuid(decodeURIComponent(m[1]))];
    return lines ? json(transcriptReport(m[1], lines)) : json({ units: [] });
  }
  // Whether the user may correct the transcript, and did (`api/word_corrections.rs`).
  if (/^\/api\/fs\/files\/[^/]+\/corrections$/.test(p)) return json(opts.corrections || { state: 'none', reusable: false, editable: true });
  // A score's drawing (`api/music_score.rs`): the answer the backend gives
  // for song.abc, the one score these scenarios open.
  if (p === '/api/fs/music/score/render' && request.method === 'POST') {
    return { body: readFileSync(V('song.abc.render.json')), contentType: 'application/json' };
  }
  // What the server can do now (`api/jobs.rs`): the subtitles translate,
  // and no dub (the speech and the separation are not set up).
  if (p === '/api/fs/jobs/capabilities') {
    return json({ conversion: null, upscale: null, separation: null, dubbing: false, subtitle_translation: true });
  }
  // The subtitles in another language: the whole batch at once, the lines
  // of the server's stream (`services::subtitle_translate`), as `EN: <source>`.
  if ((m = p.match(/^\/api\/fs\/files\/([^/]+)\/subtitle-translate$/)) && request.method === 'POST') {
    const lines = (opts.transcript || {})[idOfUuid(decodeURIComponent(m[1]))] || [];
    const cues = lines.map(([text, start, end], index) => ({ index, last: index, start, end, text: `EN: ${text}`, fallback: false }));
    const stream = [{ total: cues.length, from: 0, cues }, { done: true, total: cues.length }].map((line) => JSON.stringify(line)).join('\n');
    return { body: `${stream}\n`, contentType: 'application/x-ndjson' };
  }
  if ((m = p.match(/^\/api\/fs\/photos\/assets\/by-file\/([^/]+)$/))) {
    const d = (opts.photo || {})[idOfUuid(decodeURIComponent(m[1]))];
    return d ? json(d) : json({ error: 'not_found' }, 404);
  }
  if (/^\/api\/fs\/photos\/assets\/\d+\/preview$/.test(p)) return ranged(request, readFileSync(S('video-b.mp4')), 'video/mp4');
  if (/^\/api\/fs\/photos\/assets\/\d+\/thumbnail$/.test(p)) return { body: readFileSync(S('art.png')), contentType: 'image/png' };
  if (p === '/api/fs/photos/events' || p === '/api/fs/photos/assets/events') return 'hold';
  if (/^\/api\/fs\/files\/[^/]+\/summary\/events$/.test(p)) return 'hold';
  return undefined;
};

// --- page helpers ---------------------------------------------------------

const must = async (cdp, expr, what, timeout = 30000) => { if (!(await waitFor(cdp, expr, timeout))) throw new Error(`not reached: ${what}`); };
const inCard = (sel) => `document.querySelector(${JSON.stringify(`${CARD} ${sel}`)})`;
const cardText = (text) => `!!document.querySelector(${JSON.stringify(CARD)}) && document.querySelector(${JSON.stringify(CARD)}).textContent.includes(${JSON.stringify(text)})`;
const cardButton = (pred) => `[...document.querySelectorAll(${JSON.stringify(`${CARD} button`)})].filter((b) => b.getClientRects().length).find((b) => ${pred})`;
const buttonText = (text) => cardButton(`b.textContent.trim() === ${JSON.stringify(text)}`);
const buttonLabel = (label) => cardButton(`(b.getAttribute('aria-label') || b.getAttribute('title') || '') === ${JSON.stringify(label)}`);
const buttonIcon = (icon) => `document.querySelector(${JSON.stringify(`${CARD} svg.lucide-${icon}`)})?.closest('button')`;
const imagesLoaded = `[...document.images].every((i) => i.complete)`;
/** Mouse to the page corner, outside the preview card: no hover, and no stray mousemove over a player. */
const park = (cdp) => cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 });

/** The row's name in the file list (not the copy the details sidebar shows after a stray single click). */
const rowOf = (name) => `[...document.querySelectorAll('*')].filter((e) => e.getClientRects().length && !e.closest('.sidebar-info')).find((e) => e.children.length === 0 && e.textContent.trim() === ${JSON.stringify(name)})`;
const cardOpen = `!!document.querySelector(${JSON.stringify(CARD)})`;
// A chunk that failed to load (the shared static server under load) lands in the
// viewer's error boundary; fail at once so withReload starts over sooner.
const broken = `!!document.querySelector(${JSON.stringify(CARD)}) && /このファイルは表示できませんでした|Failed to fetch dynamically imported module/.test(document.querySelector(${JSON.stringify(CARD)}).innerText)`;
const waitReady = async (cdp, ready, what, timeout) => {
  if (!(await waitFor(cdp, `(${ready}) || (${broken})`, timeout))) throw new Error(`not reached: ${what}`);
  if (await evaluate(cdp, broken)) throw new Error(`viewer error boundary: ${what}`);
};
/**
 * A double click whose five input events are sent in one go. Sent one round
 * trip at a time (lib.mjs dblclick), the gap between the two clicks on a loaded
 * machine can outlast the explorer's 300 ms single-click timer
 * (SINGLE_CLICK_ACTIVATION_DELAY_MS), which then opens the details sidebar
 * and starts its requests under the preview.
 */
const dblclickNow = async (cdp, elExpr) => {
  const b = await boxOf(cdp, elExpr); if (!b) throw new Error('no element: ' + elExpr.slice(0, 120));
  const ev = (type, clickCount) => cdp.send('Input.dispatchMouseEvent', { type, x: b.x, y: b.y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount });
  await Promise.all([ev('mouseMoved', 0), ev('mousePressed', 1), ev('mouseReleased', 1), ev('mousePressed', 2), ev('mouseReleased', 2)]);
};
/**
 * Under load, a request the page has just sent is sometimes dropped by the
 * browser before the mock sees it (Network.loadingFailed "net::ERR_ABORTED",
 * canceled, ~1 ms after it went out): the file a player streams, a transcript,
 * the rich metadata. The viewer then sits in a state no real run shows (an
 * audio player at "0:00 / 0:00"). Every ready expression below pins what the
 * viewer fetched, so such a run is caught; the page is then loaded again (the
 * mock and the frozen clock stay installed) and the file opened again.
 *
 * Navigated to `path`, not reloaded: the open preview has put
 * `?file=<uuid>&preview=1` in the URL, and a reload restores the preview from
 * it — without the double click, so the file list never takes focus and its
 * :focus-visible state (outline-offset) differs from a first run.
 */
const withReload = async (cdp, name, path, attempt, { tries = 4 } = {}) => {
  for (let i = 1; ; i++) {
    // VWA_FORCE_RETRY=1 fails every first attempt after it ran, to check that a retried capture matches a first one.
    try { const r = await attempt(); if (i === 1 && process.env.VWA_FORCE_RETRY) throw new Error('forced retry'); return r; } catch (e) {
      if (i >= tries) throw e;
      if (process.env.VWA_TRACE) console.log(`    [${name}] attempt ${i} failed (${String(e).slice(0, 80)}); loading ${path} again`);
      const origin = await evaluate(cdp, 'location.origin');
      await cdp.send('Page.navigate', { url: origin + path });
      await sleep(2500);
    }
  }
};
/**
 * Double-click the row, park the mouse right away (the player must not see a
 * mousemove), wait for the card, then for the viewer's ready expression.
 */
const openPreview = async (cdp, name, ready, { timeout = 45000 } = {}) => {
  await must(cdp, `!!(${rowOf(name)}) && ${imagesLoaded}`, `row ${name}`);
  const t0 = Date.now(); const trace = (m) => { if (process.env.VWA_TRACE) console.log(`    [${name}] +${Date.now() - t0}ms ${m}`); };
  // Only while the row itself is what a click at its centre would hit: a retry
  // must never land on a card that opened in the meantime.
  const rowOnTop = `(() => { const e = (${rowOf(name)}); if (!e) return false; const r = e.getBoundingClientRect(); const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return !!hit && (hit === e || e.contains(hit) || hit.contains(e)); })()`;
  for (let i = 0; i < 3 && !(await evaluate(cdp, cardOpen)); i++) {
    if (!(await evaluate(cdp, rowOnTop))) { trace('row covered, waiting'); await waitFor(cdp, cardOpen, 10000); continue; }
    trace(`dblclick ${i + 1}`);
    try { await dblclickNow(cdp, rowOf(name)); } catch { /* the list went away: the card is on its way */ }
    await park(cdp);
    await waitFor(cdp, cardOpen, 10000);
  }
  await must(cdp, cardOpen, 'preview open', 5000);
  trace('card open');
  if (ready) await waitReady(cdp, ready, `${name} ready`, timeout);
  trace('ready');
  await sleep(900); // the card springs in
};
const openPreviewTouch = async (cdp, name, ready, { timeout = 45000 } = {}) => {
  await must(cdp, `!!(${rowOf(name)}) && ${imagesLoaded}`, `row ${name}`);
  if (!(await openTouch(cdp, name))) throw new Error('preview did not open (touch)');
  if (ready) await waitReady(cdp, ready, `${name} ready`, timeout);
  await sleep(900);
};
/** Click (mouse) and park again. */
const press = async (cdp, elExpr) => { await click(cdp, elExpr); await park(cdp); };

/** One file at the root; the whole act is retried after a reload (withReload). */
const single = (entry, extra = {}) => ({
  path: '/', inodesByParent: { 1: makeInodes([{ id: 100, ...entry }]) }, routes: vwaRoutes(extra.routeOpts), ...extra,
  act: extra.act && ((cdp) => withReload(cdp, entry.name, '/', () => extra.act(cdp))),
});

// ready expressions (structural: no CSS-module class names, which are hashed)
const midiReady = `!!${inCard('.vw-bar')} && !${inCard('.status-pane--overlay')} && [...document.querySelectorAll('${CARD} [aria-label]')].some((e) => /^トラック 1:/.test(e.getAttribute('aria-label')))`;
const audioReady = (dur) => `!!${inCard('canvas')} && ${cardText(`0:00 / ${dur}`)}`;
const videoReady = (sel = 'video') => `(() => { const v = ${inCard(sel)}; return !!v && v.readyState >= 1 && Number.isFinite(v.duration); })()`;
// The rich metadata fills the info page under the video; a request that failed
// under load would leave it empty and still look "ready".
const videoPageReady = `${videoReady()} && ${cardText('ピクセル形式')}`;
/**
 * VideoPlayer resets its duration to 0 whenever its source effect re-runs
 * (VideoPlayer.tsx, the effect that calls setDuration(0)), and only a later
 * 'durationchange' sets it again. When the file's metadata lands before the
 * photo-detail / rich-metadata answers re-run that effect, the readout stays
 * "0:00 / 0:00" — which run it is depends on timing. Re-announce the duration
 * the element already has so every run shows "0:00 / 0:04".
 */
const announceDuration = async (cdp, text = '0:00 / 0:04') => {
  for (let i = 0; i < 10; i++) {
    await evaluate(cdp, `document.querySelectorAll('${CARD} video').forEach((v) => v.dispatchEvent(new Event('durationchange')))`);
    if (await waitFor(cdp, cardText(text), 1000)) return;
  }
  throw new Error('not reached: duration readout');
};
const openVideo = async (cdp, name, extraReady = 'true') => {
  await openPreview(cdp, name, `${videoPageReady} && ${extraReady}`);
  await announceDuration(cdp);
};
const layeredReady = `!!${inCard('canvas')} && !!${inCard('.vw-plate')} && !${inCard('.status-pane')}`;

// --- scenarios ------------------------------------------------------------

export const viewerScenariosA = {
  // MidiDAWPlayer (full). The default soundfont host is offsite and every
  // request to it is failed at once, so all tracks fall back to the synth
  // voices and the Lite panel shows.
  'vwa-midi': single({ name: 'song.mid', path: V('song.mid'), mime: 'audio/midi' }, {
    act: (cdp) => openPreview(cdp, 'song.mid', midiReady) }),
  // ... external services switched off: the "soundfont unavailable" notice.
  'vwa-midi-offline': single({ name: 'song.mid', path: V('song.mid'), mime: 'audio/midi' }, {
    shell: { external_services: { ...defaultExternalServices, enabled: false } },
    act: async (cdp) => {
      await openPreview(cdp, 'song.mid', midiReady);
      await must(cdp, `!!${inCard('.midi-daw-soundfont-missing')}`, 'soundfont notice');
    } }),
  // ... with the oscillator selector popover open.
  'vwa-midi-wave': single({ name: 'song.mid', path: V('song.mid'), mime: 'audio/midi' }, {
    act: async (cdp) => {
      await openPreview(cdp, 'song.mid', midiReady);
      await press(cdp, cardButton(`b.textContent.trim().startsWith('波形')`));
      await must(cdp, `!!${buttonText('PULSE')}`, 'wave selector');
    } }),
  // ... with the tempo popover open (BPM badge clicked).
  'vwa-midi-bpm': single({ name: 'song.mid', path: V('song.mid'), mime: 'audio/midi' }, {
    act: async (cdp) => {
      await openPreview(cdp, 'song.mid', midiReady);
      await press(cdp, `[...document.querySelectorAll('${CARD} span')].find((s) => s.textContent.trim() === 'BPM')?.parentElement`);
      await must(cdp, cardText('テンポを設定'), 'tempo popover');
    } }),
  // MusicXmlViewer: DAW tab (MidiDAWPlayer fed from the MusicXML text).
  'vwa-musicxml-daw': single({ name: 'score.musicxml', path: S('score.musicxml'), mime: 'application/vnd.recordare.musicxml+xml' }, {
    act: async (cdp) => {
      await openPreview(cdp, 'score.musicxml', `!!${inCard('svg')}`);
      await press(cdp, buttonText('DAW'));
      await must(cdp, `!!${inCard('.vw-bar.vw-bar--wrap')} && !${inCard('.status-pane--overlay')} && [...document.querySelectorAll('${CARD} [aria-label]')].some((e) => /^トラック 1:/.test(e.getAttribute('aria-label')))`, 'daw ready', 60000);
    } }),

  // AbcScoreViewer: a YuE2 score drawn from the backend's MusicXML (both
  // voices, the chord symbols, the sections), with its summary line.
  'vwa-abc-score': single({ name: 'song.abc', path: V('song.abc'), mime: 'text/vnd.abc' }, {
    act: async (cdp) => {
      await openPreview(cdp, 'song.abc', `!!${inCard('svg')} && ${cardText('10 小節')} && ${cardText('和音 C')}`, { timeout: 60000 });
    } }),
  // ... its DAW tab, fed the same MusicXML.
  'vwa-abc-score-daw': single({ name: 'song.abc', path: V('song.abc'), mime: 'text/vnd.abc' }, {
    act: async (cdp) => {
      await openPreview(cdp, 'song.abc', `!!${inCard('svg')}`, { timeout: 60000 });
      await press(cdp, buttonText('DAW'));
      await must(cdp, `!!${inCard('.vw-bar.vw-bar--wrap')} && !${inCard('.status-pane--overlay')} && [...document.querySelectorAll('${CARD} [aria-label]')].some((e) => /^トラック 1:/.test(e.getAttribute('aria-label')))`, 'daw ready', 60000);
    } }),

  // AudioAnalysisPlayer: .wav, spectrum view, paused at 0.
  'vwa-audio-wav': single({ name: 'tone.wav', path: V('tone.wav'), mime: 'audio/wav' }, {
    act: (cdp) => openPreview(cdp, 'tone.wav', audioReady('0:03')) }),
  // ... embedded artwork (Object storage, so the thumbnail is asked for and shown).
  'vwa-audio-artwork': single({ name: 'tone.mp3', path: S('tone-a.mp3'), extra: OBJ }, {
    routeOpts: { thumbs: { 100: S('art.png') } },
    ready: `!!(${byText('tone.mp3')}) && ${imagesLoaded}`,
    act: (cdp) => openPreview(cdp, 'tone.mp3', `${audioReady('0:06')} && [...document.querySelectorAll('${CARD} img')].some((i) => i.complete && i.naturalWidth > 0 && getComputedStyle(i).display !== 'none' && i.getAttribute('alt'))`) }),
  // ... the equaliser panel open.
  'vwa-audio-eq': single({ name: 'tone.wav', path: V('tone.wav'), mime: 'audio/wav' }, {
    act: async (cdp) => {
      await openPreview(cdp, 'tone.wav', audioReady('0:03'));
      await press(cdp, cardButton(`b.textContent.trim() === 'EQ'`));
      await must(cdp, `!!${buttonText('リセット')}`, 'eq panel');
      await sleep(600);
    } }),
  // ... TranscriptPanel (audio variant, docked at the bottom) with three lines.
  'vwa-audio-transcript': single({ name: 'tone.wav', path: V('tone.wav'), mime: 'audio/wav' }, {
    routeOpts: { transcript: { 100: audioLines } },
    act: async (cdp) => {
      await openPreview(cdp, 'tone.wav', audioReady('0:03'));
      await press(cdp, buttonLabel('文字起こしを表示'));
      await must(cdp, cardText('最後の一文です。'), 'transcript lines');
      await sleep(600);
    } }),
  // ... a line of it being corrected, others corrected before.
  'vwa-audio-transcript-correct': single({ name: 'tone.wav', path: V('tone.wav'), mime: 'audio/wav' }, {
    routeOpts: { transcript: { 100: audioLines }, corrections: { state: 'in_use', reusable: false, editable: true } },
    act: async (cdp) => {
      await openPreview(cdp, 'tone.wav', audioReady('0:03'));
      await press(cdp, buttonLabel('文字起こしを表示'));
      await must(cdp, cardText('最後の一文です。'), 'transcript lines');
      await press(cdp, buttonLabel('文字起こしを直す'));
      await press(cdp, cardButton(`b.textContent.includes('これは試験用')`));
      await must(cdp, `!!document.querySelector('${CARD} textarea')`, 'the field');
      await sleep(600);
    } }),
  // ... corrected before the file changed.
  'vwa-audio-transcript-outdated': single({ name: 'tone.wav', path: V('tone.wav'), mime: 'audio/wav' }, {
    routeOpts: { transcript: { 100: audioLines }, corrections: { state: 'outdated', reusable: true, editable: true } },
    act: async (cdp) => {
      await openPreview(cdp, 'tone.wav', audioReady('0:03'));
      await press(cdp, buttonLabel('文字起こしを表示'));
      await must(cdp, cardText('前の内容を使う'), 'the notice');
      await sleep(600);
    } }),
  // VideoPlayer on a phone: the double-tap skip bubble. The timer that clears it
  // (SKIP_FEEDBACK_MS = 650) is dropped first, so the bubble is still there to capture.
  'vwa-video-skip': single({ name: 'clip.mp4', path: S('video-a.mp4'), mime: 'video/mp4', rich: videoRich }, {
    mobile: true,
    act: async (cdp) => {
      await openPreviewTouch(cdp, 'clip.mp4', videoReady());
      await evaluate(cdp, `(() => { const st = window.setTimeout; window.setTimeout = (fn, ms, ...a) => (ms === 650 ? 0 : st(fn, ms, ...a)); })()`);
      const b = await boxOf(cdp, inCard('video'));
      const x = b.x + b.w * 0.3;
      await tapAt(cdp, x, b.y); await sleep(90); await tapAt(cdp, x, b.y);
      await must(cdp, cardText('+10s'), 'skip feedback');
    } }),
  // ... on a phone: the slim transport.
  'vwa-audio-mobile': single({ name: 'tone.wav', path: V('tone.wav'), mime: 'audio/wav' }, {
    mobile: true,
    act: (cdp) => openPreviewTouch(cdp, 'tone.wav', `!!${inCard('canvas')} && !!${inCard('.ui-playback-toggle')}`) }),

  // TrackerPlayer: .mod. libopenmpt reports the metadata only once playing,
  // so: play, wait for it, pause (the worklet stops posting positions), let
  // the positions already in flight land, then stop — which clears the
  // position and the order/pattern/row readout. The stopped state keeps the
  // title, type and song message. (Stopping while playing left a late
  // position message behind: "Row N" varied run to run.)
  // Over plain HTTP (dev): no AudioWorklet, so the player says why instead of failing.
  // serve.mjs is on 127.0.0.1, which the browser counts as secure, so the page is told otherwise.
  'vwa-tracker-insecure': single({ name: 'chip.mod', path: V('chip.mod'), mime: 'audio/x-mod' }, {
    init: `Object.defineProperty(window, 'isSecureContext', { get: () => false });`,
    act: async (cdp) => { await openPreview(cdp, 'chip.mod', `!!${inCard('.status-pane')}`); } }),
  'vwa-tracker': single({ name: 'chip.mod', path: V('chip.mod'), mime: 'audio/x-mod' }, {
    act: async (cdp) => {
      await openPreview(cdp, 'chip.mod', `!!${inCard('.ui-playback-toggle')}`);
      await press(cdp, inCard('.ui-playback-toggle'));
      await must(cdp, cardText('ソングメッセージ'), 'tracker metadata');
      await press(cdp, inCard('.ui-playback-toggle'));
      await must(cdp, `!!${inCard('.ui-playback-toggle svg.lucide-play')}`, 'tracker paused');
      await sleep(1500);
      await press(cdp, buttonIcon('square'));
      await must(cdp, `(() => { const b = ${buttonIcon('square')}; return !!b && b.disabled; })() && !(${cardText('Order ')})`, 'tracker stopped');
      await sleep(1500);
      await must(cdp, `!(${cardText('Order ')})`, 'no position after stop', 2000);
    } }),

  // VoiceProjectPreview: an A.I.VOICE 2 project (talk.aieprojx), the sentences
  // and their characters in a table.
  'vwa-voice-project': single({ name: 'talk.aieprojx', path: V('talk.aieprojx'), mime: 'application/json' }, {
    act: (cdp) => openPreview(cdp, 'talk.aieprojx', `${cardText('今日はいい天気ですね。')} && ${cardText('ナレーション')} && ${cardText('3 文')}`) }),

  // VocaloidPreview: UTAU .ust (Shift_JIS), synthesis voice /voice/rei.
  'vwa-vocaloid': single({ name: 'song.ust', path: V('song.ust'), mime: 'text/plain' }, {
    act: async (cdp) => {
      await openPreview(cdp, 'song.ust', `!!${inCard('.vw-shell .vw-bar')} && ${cardText('トラック')}`, { timeout: 120000 });
      await sleep(4000); // the synthesis loop draws note states on canvases only; let it run out
    } }),

  // VideoPlayer (inline media page): paused at 0, controls showing (the mouse
  // never moves over the player, so the hide timer is never armed).
  'vwa-video': single({ name: 'clip.mp4', path: S('video-a.mp4'), mime: 'video/mp4', rich: videoRich }, {
    act: (cdp) => openVideo(cdp, 'clip.mp4') }),
  // ... the pointer over the seek bar at 2.5 s: the storyboard's third frame
  // and the time above the bar (VideoSeekBar / SeekPreview).
  'vwa-video-seek-preview': single({ name: 'clip.mp4', path: S('video-a.mp4'), mime: 'video/mp4', rich: videoRich }, {
    routeOpts: { storyboard: { 100: {
      image: V('clip-storyboard.jpg'),
      layout: { content_version: 0, interval_ms: 1000, count: 4, columns: 4, frame_width: 160, frame_height: 120 },
    } } },
    act: async (cdp) => {
      await openVideo(cdp, 'clip.mp4');
      const bar = await boxOf(cdp, inCard('input[type=range]'));
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: bar.x - bar.w / 2 + bar.w * 0.625, y: bar.y });
      await must(cdp, `[...document.querySelectorAll('${CARD} [aria-hidden=true]')].some((e) => e.textContent.includes('0:02') && [...e.querySelectorAll('div')].some((d) => d.style.backgroundImage.includes('storyboard/image') && d.style.backgroundPosition === '-320px 0px'))`, 'storyboard frame at 2.5 s');
      // The controls fade 2 s after the last mouse move: move again, so the capture is inside it.
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: bar.x - bar.w / 2 + bar.w * 0.625 + 1, y: bar.y });
    } }),
  // ... the playback-speed menu open.
  'vwa-video-speed': single({ name: 'clip.mp4', path: S('video-a.mp4'), mime: 'video/mp4', rich: videoRich }, {
    act: async (cdp) => {
      await openVideo(cdp, 'clip.mp4');
      await press(cdp, buttonLabel('再生速度'));
      await must(cdp, `!!document.querySelector('${CARD} [role=menu], ${CARD} [aria-label="再生速度"]:not(button)')`, 'speed menu');
      await sleep(600);
    } }),
  // ... TranscriptPanel (video variant, docked right) with the caption overlay on.
  'vwa-video-transcript': single({ name: 'clip.mp4', path: S('video-a.mp4'), mime: 'video/mp4', rich: videoRich }, {
    routeOpts: { transcript: { 100: videoLines } },
    act: async (cdp) => {
      await openVideo(cdp, 'clip.mp4');
      await press(cdp, buttonLabel('文字起こしを表示'));
      await must(cdp, cardText('これで終わりです。'), 'transcript lines');
      await press(cdp, buttonLabel('字幕を表示'));
      await must(cdp, `!!document.querySelector('${CARD} [aria-live=polite]') && [...document.querySelectorAll('${CARD} [aria-live=polite]')].some((e) => e.innerText.includes('こんにちは、テスト動画です。'))`, 'caption overlay');
      await sleep(600);
    } }),
  // ... the transcript panel with the subtitle language set to English: the
  // caption over the frame and the transcript list are the translated lines.
  'vwa-video-subtitle-translate': single({ name: 'clip.mp4', path: S('video-a.mp4'), mime: 'video/mp4', rich: videoRich }, {
    routeOpts: { transcript: { 100: videoLines } },
    act: async (cdp) => {
      await openVideo(cdp, 'clip.mp4');
      await press(cdp, buttonLabel('文字起こしを表示'));
      await must(cdp, cardText('これで終わりです。'), 'transcript lines');
      await press(cdp, buttonLabel('字幕を表示'));
      await press(cdp, buttonLabel('字幕の言語'));
      await must(cdp, `!!${cardButton(`b.getAttribute('role') === 'option' && b.textContent.includes('English')`)}`, 'language list');
      await press(cdp, cardButton(`b.getAttribute('role') === 'option' && b.textContent.includes('English')`));
      await must(cdp, `[...document.querySelectorAll('${CARD} [aria-live=polite]')].some((e) => e.innerText.includes('EN: こんにちは、テスト動画です。'))`, 'translated caption');
      // ... and the transcript list says the text in that language too (the whole of it: the last line is far from the playhead).
      await must(cdp, cardText('EN: これで終わりです。'), 'translated transcript list');
      await sleep(600);
    } }),
  // ... a ready preview derivative: the "プレビュー" badge (PreviewSourceMenu), opened.
  'vwa-video-preview-source': single({ name: 'clip.mp4', path: S('video-a.mp4'), mime: 'video/mp4', rich: videoRich }, {
    routeOpts: { photo: { 100: videoPhotoDetail } },
    act: async (cdp) => {
      await openVideo(cdp, 'clip.mp4', `!!${buttonText('プレビュー')}`);
      await press(cdp, buttonText('プレビュー'));
      await must(cdp, `!!document.querySelector('${CARD} [role=menu] .vw-media-menu-row')`, 'source menu');
      // Reaching the badge moved the mouse over the player, which arms its
      // 2 s hide timer and this menu does not hold the controls open: wait
      // for them to go. Read through the computed opacity (not the element's
      // inline style, which a CSS refactor may move into a class); it reads
      // 0 only once the fade has finished.
      await must(cdp, `(() => { const e = document.querySelector('${CARD} .vw-media-scrim'); return !!e && getComputedStyle(e).opacity === '0'; })()`, 'controls hidden', 10000);
      await sleep(1200);
    } }),
  // MpegtsPlayer: .flv (H.264/AAC). Reaches only its error pane in this build:
  // mpegts.js loads in a blob: worker (enableWorker) and is handed the relative
  // `/api/fs/files/<uuid>`, which a blob-URL worker cannot resolve ("Failed to
  // parse URL"), so every file ends in "NetworkError: Exception" + download link.
  'vwa-mpegts': single({ name: 'clip.flv', path: V('clip.flv'), mime: 'video/x-flv' }, {
    // Since c19315aa the clip plays: wait for its metadata rather than the old NetworkError.
    act: (cdp) => openPreview(cdp, 'clip.flv', `(() => { const v = document.querySelector('.full-preview-card video'); return !!v && v.readyState >= 1; })()`) }),

  // PsdPreview + LayeredImageShell + LayerTree: groups (one collapsed),
  // PSDTool "!" / "*" names, a clipping layer with no base ("(clipping)").
  'vwa-psd': single({ name: 'layers.psd', path: V('layers.psd'), mime: 'image/vnd.adobe.photoshop' }, {
    act: (cdp) => openPreview(cdp, 'layers.psd', `${layeredReady} && ${cardText('Smile')}`) }),
  // ... the PSDTool explanation pinned open (tap target, not hover).
  'vwa-psd-info': single({ name: 'layers.psd', path: V('layers.psd'), mime: 'image/vnd.adobe.photoshop' }, {
    act: async (cdp) => {
      await openPreview(cdp, 'layers.psd', `${layeredReady} && ${cardText('Smile')}`);
      await press(cdp, `${buttonLabel('PSDTool互換動作')}`);
      await must(cdp, `!!document.querySelector('${CARD} [role=note]')`, 'psdtool note');
      await sleep(700);
    } }),
  // ... on a phone: the panel folded away, opened from the pill as a sheet.
  'vwa-psd-mobile': single({ name: 'layers.psd', path: V('layers.psd'), mime: 'image/vnd.adobe.photoshop' }, {
    mobile: true,
    act: async (cdp) => {
      await openPreviewTouch(cdp, 'layers.psd', `!!${inCard('canvas')} && !!${buttonLabel('レイヤー')}`);
      await tap(cdp, buttonLabel('レイヤー'));
      await must(cdp, cardText('Smile'), 'layer sheet');
      await sleep(700);
    } }),
  // XcfPreview: a group with two layers, a hidden layer, background.
  'vwa-xcf': single({ name: 'layers.xcf', path: V('layers.xcf'), mime: 'image/x-xcf' }, {
    act: (cdp) => openPreview(cdp, 'layers.xcf', `${layeredReady} && ${cardText('Face')}`) }),

  // TgaPreview (decoded in the page).
  'vwa-tga': single({ name: 'texture.tga', path: V('tex.tga'), mime: 'image/x-tga' }, {
    // Decoded in the page onto the shared image stage (a canvas); the server's
    // thumbnail is only the fallback.
    act: (cdp) => openPreview(cdp, 'texture.tga', `(() => { const c = ${inCard('canvas')}; return !!c && c.width > 0 && !${inCard('.status-pane')}; })()`) }),
  // AniPreview: three CUR frames shown by a `seq ` of four steps, decoded in
  // the page (busy.ani). Paused and stepped to the second step so the capture
  // does not depend on the timer.
  'vwa-ani': single({ name: 'busy.ani', path: V('busy.ani'), mime: 'application/x-navi-animation' }, {
    act: async (cdp) => {
      await openPreview(cdp, 'busy.ani', `(() => { const c = ${inCard('canvas')}; return !!c && c.width === 32 && ${cardText('コマ')}; })()`);
      await press(cdp, buttonLabel('一時停止'));
      // Where the pause landed depends on the timer: step on to the second step.
      for (let i = 0; i < 4 && !(await evaluate(cdp, cardText('コマ 2 / 4'))); i++) await press(cdp, buttonLabel('次のコマ'));
      await must(cdp, cardText('コマ 2 / 4') + ' && ' + cardText('フレーム 2 / 3'), 'second step');
    } }),
  // A DDS texture: the browser cannot draw it, so the preview shows the server's thumbnail (Object storage).
  'vwa-dds': single({ name: 'texture.dds', path: V('tex.dds'), mime: 'image/vnd-ms.dds', extra: OBJ }, {
    routeOpts: { thumbs: { 100: S('art.png') } },
    ready: `!!(${byText('texture.dds')}) && ${imagesLoaded}`,
    act: (cdp) => openPreview(cdp, 'texture.dds', `[...document.querySelectorAll('${CARD} img')].some((i) => /\\/thumbnail/.test(i.src) && i.complete && i.naturalWidth > 0)`) }),
  // XbmPreview.
  'vwa-xbm': single({ name: 'icon.xbm', path: V('icon.xbm'), mime: 'image/x-xbitmap' }, {
    act: (cdp) => openPreview(cdp, 'icon.xbm', `!!${inCard('canvas')} && !${inCard('.status-pane')}`) }),
  // XpmPreview.
  'vwa-xpm': single({ name: 'icon.xpm', path: V('icon.xpm'), mime: 'image/x-xpixmap' }, {
    act: (cdp) => openPreview(cdp, 'icon.xpm', `!!${inCard('canvas')} && !${inCard('.status-pane')}`) }),
  // NetpbmPreview (P6).
  'vwa-netpbm': single({ name: 'gradient.ppm', path: V('gradient.ppm'), mime: 'image/x-portable-pixmap' }, {
    act: (cdp) => openPreview(cdp, 'gradient.ppm', `!!${inCard('canvas')} && ${cardText('P6')}`) }),
  // EmbeddedImagePreview: Clip Studio .clip with a PNG inside its body.
  'vwa-embedded': single({ name: 'painting.clip', path: V('painting.clip'), mime: 'application/octet-stream' }, {
    act: (cdp) => openPreview(cdp, 'painting.clip', `${cardText('統合プレビュー')} && [...document.querySelectorAll('${CARD} img')].some((i) => i.src.startsWith('blob:') && i.complete && i.naturalWidth > 0)`) }),

  // MediaInfoPanel: audio the browser cannot play (.aiff) -> fallback card.
  'vwa-mediainfo-audio': single({ name: 'tone.aiff', path: V('tone.aiff'), mime: 'audio/aiff' }, {
    act: (cdp) => openPreview(cdp, 'tone.aiff', `${cardText('メディア情報')} && ${cardText('Audio')}`) }),
  // EmulatorFrame: a .nes ROM (the iframe's own page is not captured).
  'vwa-emulator': single({ name: 'game.nes', path: V('game.nes'), mime: 'application/x-nes-rom' }, {
    act: (cdp) => openPreview(cdp, 'game.nes', `!!document.querySelector('${CARD} iframe[src^="/emulator.html"]')`) }),
};
