// Viewer scenarios (batch B): one file preview per scenario, opened from the
// explorer list and left in its rendered state, so computed styles can be
// compared before and after a CSS refactor.
//
// Covers src/components/FileExplorer/Viewers/: ArchiveViewer, the non-Monaco
// panes of Code/TextEditor (CSV table, structure tree, diff, subtitles, JSONL,
// Graphviz, LaTeX, Mermaid, HTML), the editor's language picker and shortcut
// help, the collaborative editor's offline notice, DatabasePreview,
// BinaryPreview (hex, disassembly), HarPreview, IpynbPreview, ParquetPreview,
// PlistPreview, and from Specialized/: Email (.eml, .mbox list and message),
// Msg, CalendarContact (.ics, .vcf), Certificate, Epub, Mhtml, Ebook (.fb2),
// Playlist (.m3u, HLS), Url, Torrent (service on / off), Gzip (image, binary,
// text), Font (.ttf, .woff), Pdf, AiPdf (PDF-compatible, legacy), Djvu and the
// Office frame (DocumentPreview, with Collabora's page stubbed blank).
//
// Each scenario carries its own `inodesByParent` (screens.mjs passes
// `sc.inodesByParent || { 1: rootFiles }` to mockApi, plus `sc.archives` and
// `sc.appRoutes`). Text samples are inline below; binary ones were made once
// into samples/vwb/ and committed. Fixed data only:
// the page's Date and Math.random are frozen by the runner.
//
// Endpoints answered here besides the generic ones in lib.mjs:
//   GET /api/fs/files/<uuid>/sqlite/tables                 DatabasePreview ({ tables })
//   GET /api/fs/files/<uuid>/sqlite/tables/<t>/content     DatabasePreview ({ columns, rows })
//   GET /api/fs/files/<uuid>/archive/contents              ArchiveViewer (vwb-archive-folder: dirs + an encrypted entry)
//   GET /api/fs/wopi/token/<uuid>                          DocumentPreview ({ access_token })
//   GET /browser/dist/cool.html (appRoutes)                Collabora's page, a blank stand-in

import { appendFileSync } from 'node:fs';
import { click, dblclick, waitFor, evaluate, key, byText, sleep, makeInodes, readFileSync, join, defaultExternalServices } from '../lib.mjs';

const HERE = new URL('..', import.meta.url).pathname;
const S = (f) => join(HERE, 'samples', f);
const V = (f) => join(HERE, 'samples', 'vwb', f);
const json = (o, status = 200) => ({ status, body: JSON.stringify(o) });
const uuidOf = (id) => `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`;
const FIRST = uuidOf(100); // makeInodes numbers files from 100: the opened file is always first

// --- helpers --------------------------------------------------------------

const must = async (cdp, expr, what, timeout = 60000) => {
  if (!(await waitFor(cdp, expr, timeout))) throw new Error(`not reached: ${what}`);
};
const CARD = '.full-preview-card';
/** The preview card's rendered text contains `t`. */
const cardText = (t) => `(document.querySelector('${CARD}')?.innerText || '').includes(${JSON.stringify(t)})`;
const has = (sel) => `!!document.querySelector(${JSON.stringify(`${CARD} ${sel}`)})`;
const noOverlay = `!document.querySelector('${CARD} .status-pane')`;
const imagesLoaded = `[...document.querySelectorAll('${CARD} img')].every((i) => i.complete && i.naturalWidth > 0)`;
const button = (label) => `[...document.querySelectorAll('${CARD} button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
/**
 * Leave nothing in a state that depends on timing: move the pointer off whatever it last
 * clicked (no row keeps a :hover), and blur a focus left behind the preview. The file list's
 * navigator (tabindex=0) takes focus on mousedown, and whether it then matches :focus-visible
 * (index.css gives it outline-offset: 2px) varied run to run. Focus inside the preview card or
 * a dialog (the language picker's filter) is kept.
 */
const park = async (cdp) => {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 880 });
  await evaluate(cdp, `(() => { const a = document.activeElement; if (a && a !== document.body && !a.closest('${CARD}, .modal-sheet, [role=dialog]')) a.blur(); return true; })()`);
};

/** WebSocket that never connects: the collaborative editor stays on "接続中…" instead of cycling reconnects. */
const stubWebSocket = (cdp) => evaluate(cdp, `(() => { class WS { constructor(u) { this.url = u; this.readyState = 0; } send() {} close() {} addEventListener() {} removeEventListener() {} }
  WS.CONNECTING = 0; WS.OPEN = 1; WS.CLOSING = 2; WS.CLOSED = 3; window.WebSocket = WS; return true; })()`);

// VWB_DEBUG: network failures of /api/fs/files requests, to diagnose a preview that never loads.
const netTrace = (cdp) => {
  const seen = [];
  if (process.env.VWB_DEBUG) cdp.on((m) => {
    if (m.method === 'Network.requestWillBeSent' && m.params.request.url.includes('/api/fs/files/')) seen.push(`send ${m.params.requestId} ${m.params.request.url.slice(-60)}`);
    if (m.method === 'Target.attachedToTarget') seen.push(`attach ${m.params.targetInfo.type} ${m.params.targetInfo.url.slice(0, 70)}`);
    if (m.method === 'Target.detachedFromTarget') seen.push(`detach ${m.params.sessionId}`);
    if (m.method === 'Network.loadingFinished') seen.push(`done ${m.params.requestId}`);
    if (m.method === 'Network.responseReceived' && m.params.response.url.includes('/api/fs/files/')) seen.push(`resp ${m.params.requestId} ${m.params.response.status}`);
    if (m.method === 'Network.loadingFailed') seen.push(`fail ${m.params.requestId} ${m.params.errorText} ${m.params.blockedReason || ''} ${m.params.canceled ? 'canceled' : ''}`);
    if (m.method === 'Fetch.requestPaused' && m.params.request.url.includes('/api/fs/files/')) seen.push(`paused ${m.params.networkId} ${m.sessionId || 'page'}`);
  });
  return seen;
};
const openPreview = async (cdp, name, ready) => {
  const trace = netTrace(cdp); cdp.__trace = trace;
  try { await openPreviewInner(cdp, name, ready); } catch (e) {
    if (trace.length) appendFileSync(join(HERE, 'out', 'vwb-net.log'), `${new Date().toISOString()} ${name}: ${e.message}\n  ${trace.join('\n  ')}\n`);
    throw e;
  }
};
const openPreviewInner = async (cdp, name, ready) => {
  await must(cdp, `!!(${byText(name)})`, `row ${name}`, 30000);
  // Now and then the file's own requests are cancelled (net::ERR_ABORTED) before the mock
  // sees them, and the viewer shows "Failed to fetch" or never leaves its loading state.
  // Close the preview and open it again once before giving up.
  for (let attempt = 0; ; attempt++) {
    if (cdp.__trace) cdp.__trace.push(`--- open attempt ${attempt}`);
    // A double click that lands while the list is still settling is sometimes lost: try again.
    for (let i = 0; ; i++) {
      await dblclick(cdp, byText(name));
      if (await waitFor(cdp, `!!document.querySelector('${CARD}')`, 7000)) break;
      if (i === 2) throw new Error('not reached: preview open');
    }
    if (!ready) break;
    await waitFor(cdp, `(${ready}) || ${cardText('Failed to fetch')}`, 60000);
    if (await evaluate(cdp, `!!(${ready})`).catch(() => false)) break;
    if (attempt === 1) throw new Error(`not reached: ${name} ready`);
    await click(cdp, `document.querySelector('.full-preview-header button[aria-label="閉じる"]')`);
    await must(cdp, `!document.querySelector('${CARD}')`, 'preview closed', 10000);
    await sleep(800);
  }
  await park(cdp);
};

/** A scenario that lists `files` at the root (the first is the one opened) and runs `act`. */
const scenario = (files, act, extra = {}) => ({ path: '/', inodesByParent: { 1: makeInodes(files) }, act, ...extra });
/** Open one file and wait for `ready`. */
const view = (file, ready, extra = {}) => scenario([file], (cdp) => openPreview(cdp, file.name, ready), extra);
/** A text file in the editor, switched to its own preview pane ("プレート"). */
const plate = (file, ready, after) => scenario([file], async (cdp) => {
  await stubWebSocket(cdp);
  // The source editor must show the file's text: an empty editor means its load was lost.
  await openPreview(cdp, file.name, `${has('.text-editor-layout-toolbar')} && (document.querySelector('${CARD} .monaco-editor .view-lines')?.textContent || '').trim().length > 0`);
  await click(cdp, button('プレート'));
  await must(cdp, has('.text-editor-pane--preview'), 'preview pane');
  if (ready) await must(cdp, ready, `${file.name} pane ready`);
  if (after) await after(cdp);
  await park(cdp);
});

// --- text samples -----------------------------------------------------------

const csv = 'id,name,department,joined,salary\n1,佐藤 花子,Engineering,2021-04-01,620000\n2,Suzuki Taro,Design,2019-10-15,540000\n3,"Tanaka, Ken",Sales,2022-01-10,480000\n4,Ito Mai,Engineering,2020-07-01,700000\n5,Kobayashi Yu,Support,2023-03-20,410000\n6,Watanabe Ren,Finance,2018-11-05,650000\n';
const configJson = JSON.stringify({ name: 'rag-system', version: '2.4.0', private: true, server: { host: '0.0.0.0', port: 8080, tls: { enabled: false, cert: null } }, features: ['search', 'photos', 'chat'], limits: { uploadMb: 512, workers: 4 } }, null, 2) + '\n';
const diff = `diff --git a/src/main.rs b/src/main.rs
index 3b18e51..a9c4f2d 100644
--- a/src/main.rs
+++ b/src/main.rs
@@ -1,7 +1,8 @@
 use std::io;
-fn main() {
-    println!("hello");
+fn main() -> io::Result<()> {
+    println!("hello, world");
+    Ok(())
 }

 // end
@@ -20,3 +21,3 @@ fn helper() {
-    let x = 1;
+    let x = 2;
     x
`;
const srt = '1\n00:00:01,000 --> 00:00:03,500\nこんにちは、世界。\n\n2\n00:00:04,000 --> 00:00:06,200\n<i>Second</i> line\nwith a break\n\n3\n00:01:10,000 --> 00:01:12,000\nThird cue\n';
const vtt = 'WEBVTT\n\nNOTE sample\n\n00:00.500 --> 00:02.000\nHello there\n\nintro\n00:02.500 --> 00:05.000 align:start\n<v Roger>How are you?</v>\n\n00:05.500 --> 00:09.000\nFine, thanks.\n';
const ass = '[Script Info]\nTitle: Sample\nScriptType: v4.00+\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize\nStyle: Default,Arial,20\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:03.00,Default,Alice,0,0,0,,{\\i1}Hello{\\i0}, Bob.\nDialogue: 0,0:00:03.50,0:00:05.00,Default,Bob,0,0,0,,Hi Alice!\\NHow are you?\nDialogue: 0,0:00:06.00,0:00:08.00,Default,,0,0,0,,(door closes)\n';
const jsonl = [
  { ts: '2026-10-01T09:00:00Z', level: 'info', msg: 'server started', port: 8080 },
  { ts: '2026-10-01T09:00:05Z', level: 'warn', msg: 'slow request', path: '/api/search', ms: 1840 },
  { ts: '2026-10-01T09:01:00Z', level: 'error', msg: 'db timeout', retry: { attempt: 2, max: 5 } },
].map((o) => JSON.stringify(o)).join('\n') + '\nnot json at all\n42\n';
const dot = 'digraph G {\n  rankdir=LR;\n  node [shape=box, style=rounded];\n  upload -> index -> search;\n  upload -> thumbnail;\n  index -> embeddings [label="CLIP"];\n  search -> results;\n}\n';
const tex = `\\documentclass{article}
\\title{Sample Paper}
\\author{Hanako Sato}
\\begin{document}
\\maketitle
\\section{Introduction}
This is \\textbf{bold} and \\emph{emphasis}. Inline math $a^2 + b^2 = c^2$.
\\begin{equation}
\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}
\\end{equation}
\\subsection{List}
\\begin{itemize}
\\item First item
\\item Second item
\\end{itemize}
\\end{document}
`;
const mmd = 'flowchart LR\n  A[Upload] --> B{Image?}\n  B -- yes --> C[Thumbnail]\n  B -- no --> D[Index]\n  C --> D\n';
const html = '<!doctype html>\n<html><head><meta charset="utf-8"><title>Demo</title><style>body{font-family:sans-serif}</style></head>\n<body><h1>Demo page</h1><p>Hello <b>world</b>.</p><script>document.title = "x";</script></body></html>\n';
const py = 'import math\n\n\ndef area(r: float) -> float:\n    """Area of a circle."""\n    return math.pi * r ** 2\n\n\nprint(area(2))\n';
const har = JSON.stringify({ log: { version: '1.2', creator: { name: 'gen', version: '1' }, entries: [
  ['GET', 'https://example.test/index.html', 200, 'text/html', 5120, 120, 0],
  ['GET', 'https://example.test/static/app.js?v=3', 200, 'application/javascript', 84000, 340, 130],
  ['GET', 'https://example.test/static/app.css', 304, 'text/css', 0, 40, 135],
  ['GET', 'https://cdn.example.test/img/logo.png', 200, 'image/png', 12000, 90, 480],
  ['POST', 'https://example.test/api/search', 500, 'application/json', 230, 910, 600],
  ['GET', 'https://example.test/missing', 404, 'text/html', 512, 60, 1600],
  ['GET', 'https://example.test/fonts/inter.woff2', 200, 'font/woff2', 30000, 70, 520],
].map(([method, url, status, mimeType, size, time, at]) => ({
  startedDateTime: new Date(Date.UTC(2026, 9, 1, 0, 0, 0) + at).toISOString(), time,
  request: { method, url, headers: [{ name: 'Accept', value: '*/*' }, { name: 'User-Agent', value: 'Mozilla/5.0 (X11; Linux x86_64)' }] },
  response: { status, statusText: '', content: { size, mimeType }, headers: [{ name: 'Content-Type', value: mimeType }, { name: 'Cache-Control', value: 'max-age=3600' }] },
})) } }, null, 1);
const png64 = readFileSync(S('face1.png')).toString('base64');
const ipynb = JSON.stringify({ nbformat: 4, nbformat_minor: 5, metadata: { kernelspec: { name: 'python3', display_name: 'Python 3' } }, cells: [
  { cell_type: 'markdown', source: ['# 解析ノート\n', '\n', 'Inline `code`, **bold** and a list:\n', '\n', '- one\n', '- two\n'] },
  { cell_type: 'code', execution_count: 1, source: ['x = [1, 2, 3]\n', 'sum(x)'], outputs: [{ output_type: 'execute_result', execution_count: 1, data: { 'text/plain': ['6'] }, metadata: {} }] },
  { cell_type: 'code', execution_count: 2, source: ['for i in range(3):\n', '    print(i)'], outputs: [{ output_type: 'stream', name: 'stdout', text: ['0\n', '1\n', '2\n'] }] },
  { cell_type: 'code', execution_count: 3, source: ['show_image()'], outputs: [{ output_type: 'display_data', data: { 'image/png': png64, 'text/plain': ['<Figure>'] }, metadata: {} }] },
  { cell_type: 'code', execution_count: 4, source: ['df.head()'], outputs: [{ output_type: 'execute_result', execution_count: 4, data: { 'text/html': ['<table><tr><th>a</th><th>b</th></tr><tr><td>1</td><td>2</td></tr></table>'], 'text/plain': ['   a  b'] }, metadata: {} }] },
  { cell_type: 'code', execution_count: 5, source: ['1 / 0'], outputs: [{ output_type: 'error', ename: 'ZeroDivisionError', evalue: 'division by zero', traceback: ['Traceback (most recent call last):', '  Cell In[5], line 1', '    1 / 0', 'ZeroDivisionError: division by zero'] }] },
  { cell_type: 'raw', source: ['raw cell'] },
] });
const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Example</string>
  <key>CFBundleVersion</key><string>1.4.2</string>
  <key>LSRequiresIPhoneOS</key><true/>
  <key>MinimumOSVersion</key><real>15.0</real>
  <key>BuildNumber</key><integer>42</integer>
  <key>CreatedAt</key><date>2026-10-01T09:00:00Z</date>
  <key>IconData</key><data>iVBORw0KGgo=</data>
  <key>UISupportedInterfaceOrientations</key>
  <array><string>UIInterfaceOrientationPortrait</string><string>UIInterfaceOrientationLandscapeLeft</string></array>
  <key>NSAppTransportSecurity</key>
  <dict><key>NSAllowsArbitraryLoads</key><false/><key>NSExceptionDomains</key><dict><key>example.test</key><dict><key>NSIncludesSubdomains</key><true/></dict></dict></dict>
</dict>
</plist>
`;
const b64 = (s) => Buffer.from(s).toString('base64');
const eml = `From: Sato Hanako <hanako@example.test>
To: Suzuki Taro <taro@example.test>, team@example.test
Cc: Tanaka Ken <ken@example.test>
Subject: =?UTF-8?B?${b64('来週の打ち合わせについて')}?=
Date: Wed, 30 Sep 2026 10:30:00 +0900
Message-ID: <abc123@example.test>
MIME-Version: 1.0
Content-Type: multipart/mixed; boundary="mix"

--mix
Content-Type: multipart/alternative; boundary="alt"

--alt
Content-Type: text/plain; charset=utf-8

Agenda: budget, roadmap.
--alt
Content-Type: text/html; charset=utf-8

<html><body><h2>Agenda</h2><ul><li>Budget</li><li>Roadmap</li></ul><p style="color:#c00">Please reply by Friday.</p></body></html>
--alt--
--mix
Content-Type: text/plain; name="notes.txt"
Content-Disposition: attachment; filename="notes.txt"
Content-Transfer-Encoding: base64

${b64('Meeting notes\n')}
--mix
Content-Type: image/png; name="face.png"
Content-Disposition: attachment; filename="face.png"
Content-Transfer-Encoding: base64

${png64}
--mix--
`;
const mboxMsg = (from, subject, date, body) => `From ${from.replace(/.*<|>.*/g, '')} ${date}\nFrom: ${from}\nTo: list@example.test\nSubject: ${subject}\nDate: ${date}\nContent-Type: text/plain; charset=utf-8\n\n${body}\n`;
const mbox = [
  mboxMsg('Sato Hanako <hanako@example.test>', 'Release 2.4 notes', 'Mon, 28 Sep 2026 09:15:00 +0900', 'The release is out.\n>From the changelog: faster search.'),
  mboxMsg('Suzuki Taro <taro@example.test>', 'Re: Release 2.4 notes', 'Mon, 28 Sep 2026 11:02:00 +0900', 'Thanks!'),
  mboxMsg('ops@example.test', 'Maintenance window', 'Tue, 29 Sep 2026 18:00:00 +0900', 'Servers restart at 23:00 JST.'),
].join('\n');
const ics = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//gen//vwb//EN
BEGIN:VEVENT
UID:1@example.test
DTSTAMP:20260901T000000Z
DTSTART:20261015T010000Z
DTEND:20261015T023000Z
SUMMARY:Design review
LOCATION:Room 4B
DESCRIPTION:Walk through the new viewer styles.
ORGANIZER:mailto:hanako@example.test
END:VEVENT
BEGIN:VEVENT
UID:2@example.test
DTSTAMP:20260901T000000Z
DTSTART;VALUE=DATE:20261103
DTEND;VALUE=DATE:20261104
SUMMARY:Culture Day (holiday)
END:VEVENT
BEGIN:VEVENT
UID:3@example.test
DTSTAMP:20260901T000000Z
DTSTART:20261005T000000Z
DTEND:20261005T003000Z
RRULE:FREQ=WEEKLY;BYDAY=MO
SUMMARY:Weekly standup
END:VEVENT
BEGIN:VEVENT
UID:4@example.test
DTSTAMP:20260901T000000Z
DTSTART:20261020T080000Z
DTEND:20261021T020000Z
SUMMARY:Overnight batch
END:VEVENT
END:VCALENDAR
`.replace(/\n/g, '\r\n');
const vcf = `BEGIN:VCARD
VERSION:3.0
FN:佐藤 花子
N:佐藤;花子;;;
ORG:Example Corp;Engineering
TITLE:Lead Engineer
TEL;TYPE=CELL:+81-90-1234-5678
TEL;TYPE=WORK:+81-3-1234-5678
EMAIL:hanako@example.test
ADR;TYPE=WORK:;;1-2-3 Chiyoda;Tokyo;;100-0001;Japan
URL:https://example.test/~hanako
BDAY:1990-04-01
NOTE:Prefers email.\\nAvailable on weekdays.
END:VCARD
BEGIN:VCARD
VERSION:3.0
N:Suzuki;Taro;;;
EMAIL:taro@example.test
END:VCARD
`;
const mhtml = `From: <Saved by Blink>
Snapshot-Content-Location: https://example.test/article
Subject: Example article
Date: Wed, 30 Sep 2026 10:30:00 +0900
MIME-Version: 1.0
Content-Type: multipart/related;
\ttype="text/html";
\tboundary="----MultipartBoundary--abc"

------MultipartBoundary--abc
Content-Type: text/html
Content-ID: <frame-1@mhtml.blink>
Content-Transfer-Encoding: quoted-printable
Content-Location: https://example.test/article

<html><head><link rel=3D"stylesheet" href=3D"https://example.test/style.css"></=
head><body><h1>Article</h1><img src=3D"https://example.test/pic.png"><p>Body te=
xt.</p></body></html>
------MultipartBoundary--abc
Content-Type: text/css
Content-Transfer-Encoding: quoted-printable
Content-Location: https://example.test/style.css

body { color: #222; font-family: serif; }
------MultipartBoundary--abc
Content-Type: image/png
Content-Transfer-Encoding: base64
Content-Location: https://example.test/pic.png

${png64}
------MultipartBoundary--abc--
`.replace(/\n/g, '\r\n');
const fb2 = `<?xml version="1.0" encoding="UTF-8"?>
<FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0" xmlns:l="http://www.w3.org/1999/xlink">
<description><title-info><genre>prose</genre><author><first-name>Anton</first-name><last-name>Chekhov</last-name></author><book-title>The Lady with the Dog</book-title><lang>en</lang></title-info><document-info><id>vwb-1</id><version>1.0</version></document-info></description>
<body><title><p>The Lady with the Dog</p></title>
<section><title><p>I</p></title><p>It was said that a new person had appeared on the sea-front: a lady with a little dog.</p><p>Dmitri Dmitritch Gurov, who had by then been a fortnight at Yalta, and so was fairly at home there, had begun to take an interest in new arrivals.</p></section>
<section><title><p>II</p></title><p>A week had passed since they had become acquainted.</p></section>
</body>
</FictionBook>
`;
const m3u = '#EXTM3U\n#EXTINF:3,Tone A\ntone-a.mp3\n#EXTINF:3,Tone B\nmusic/tone-b.mp3\n#EXTINF:-1,Internet radio\nhttps://radio.example.test/stream\nmissing.flac\n';
const m3u8 = '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:1\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:1.0,\nseg0.ts\n#EXTINF:1.0,\nseg1.ts\n#EXT-X-ENDLIST\n';
const urlFile = '[InternetShortcut]\r\nURL=https://www.example.test/docs/getting-started\r\nIconIndex=0\r\n';

// --- route helpers ----------------------------------------------------------

const sqlite = JSON.parse(readFileSync(V('library.sqlite.json'), 'utf8'));
const sqliteRoutes = async (url) => {
  const p = url.pathname; let m;
  if (p === `/api/fs/files/${FIRST}/sqlite/tables`) return json({ tables: sqlite.tables });
  if ((m = p.match(/^\/api\/fs\/files\/[^/]+\/sqlite\/tables\/([^/]+)\/content$/))) return json(sqlite.content[decodeURIComponent(m[1])] || { columns: [], rows: [] });
  return undefined;
};
const sqliteTable = (name) => scenario([{ name: 'library.sqlite', path: V('library.sqlite'), mime: 'application/vnd.sqlite3' }], async (cdp) => {
  await openPreview(cdp, 'library.sqlite', has('.vw-table td'));
  await click(cdp, `[...document.querySelectorAll('${CARD} button.vw-row')].find((b) => b.textContent.trim() === ${JSON.stringify(name)})`);
  await must(cdp, `${has('.vw-row.is-active')} && document.querySelector('${CARD} .vw-row.is-active').textContent.trim() === ${JSON.stringify(name)} && !document.querySelector('${CARD} .status-pane--overlay')`, `table ${name}`);
  await park(cdp);
}, { routes: sqliteRoutes });

const archiveFiles = { 'README.md': '# Project\n', 'src/main.rs': 'fn main() {}\n', 'src/lib/util.rs': 'pub fn x() {}\n', 'assets/logo.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>\n', 'Cargo.toml': '[package]\nname = "demo"\n' };
const archiveRow = (name) => `[...document.querySelectorAll('${CARD} tr')].find((r) => r.cells[0] && r.cells[0].textContent.trim() === ${JSON.stringify(name)})`;

// --- scenarios ----------------------------------------------------------------

export const viewerScenariosB = {
  // ArchiveViewer: root listing (folders first, sizes, dates) from the mocked archive/contents.
  'vwb-archive': view({ name: 'project.zip', path: V('project.zip'), mime: 'application/zip' }, `!!(${archiveRow('Cargo.toml')}) && !!(${archiveRow('assets')})`,
    { archives: { [FIRST]: archiveFiles } }),
  // ArchiveViewer inside a folder: breadcrumbs, the ".." row, an encrypted entry with its lock.
  'vwb-archive-folder': scenario([{ name: 'project.zip', path: V('project.zip'), mime: 'application/zip' }], async (cdp) => {
    await openPreview(cdp, 'project.zip', `!!(${archiveRow('src')})`);
    await click(cdp, archiveRow('src'));
    await must(cdp, `!!(${archiveRow('main.rs')}) && !!(${archiveRow('..')})`, 'inside src');
    await park(cdp);
  }, { routes: async (url) => (url.pathname === `/api/fs/files/${FIRST}/archive/contents` ? json({ truncated: false, entries: [
    { name: 'src/', is_dir: true, size: 0, last_modified: '2026-10-01 09:00' },
    { name: 'src/lib/', is_dir: true, size: 0, last_modified: '2026-10-01 09:00' },
    { name: 'src/main.rs', is_dir: false, size: 13, last_modified: '2026-10-01 09:00' },
    { name: 'src/lib/util.rs', is_dir: false, size: 14, last_modified: '2026-10-01 09:00' },
    { name: 'src/secret.key', is_dir: false, size: 2048, last_modified: '2026-10-01 09:00', encrypted: true },
    { name: 'README.md', is_dir: false, size: 10, last_modified: '2026-10-01 09:00' },
  ] }) : undefined) }),

  // TextEditor panes (each switched to "プレート"). The source editor stays mounted, hidden.
  // `.csv` itself belongs to the Office viewer; the table is TextEditor's content sniff on plain text.
  'vwb-csv': plate({ name: 'staff.txt', body: csv, mime: 'text/plain' }, has('.vw-table--grid td')),
  'vwb-json-tree': plate({ name: 'config.json', body: configJson, mime: 'application/json' }, has('.vw-code .vw-syn-key'), async (cdp) => {
    for (const k of ['server:', 'features:', 'limits:']) {
      await click(cdp, `[...document.querySelectorAll('${CARD} .vw-syn-keyword')].find((r) => r.querySelector('.vw-syn-key')?.textContent === ${JSON.stringify(k)})`);
      await sleep(150);
    }
    await click(cdp, `[...document.querySelectorAll('${CARD} .vw-syn-keyword')].find((r) => r.querySelector('.vw-syn-key')?.textContent === 'tls:')`);
    await must(cdp, cardText('enabled:'), 'tls expanded');
  }),
  'vwb-diff': plate({ name: 'changes.diff', body: diff, mime: 'text/x-diff' }, has('.vw-diff-line--add')),
  'vwb-subtitle-srt': plate({ name: 'captions.srt', body: srt, mime: 'application/x-subrip' }, cardText('Third cue')),
  'vwb-subtitle-vtt': plate({ name: 'captions.vtt', body: vtt, mime: 'text/vtt' }, cardText('Fine, thanks.')),
  'vwb-subtitle-ass': plate({ name: 'dialogue.ass', body: ass, mime: 'text/plain' }, cardText('Alice:')),
  'vwb-jsonl': plate({ name: 'events.jsonl', body: jsonl, mime: 'application/x-ndjson' }, has('.vw-table td')),
  'vwb-graphviz': plate({ name: 'pipeline.dot', body: dot, mime: 'text/vnd.graphviz' }, `${has('svg')} && !document.querySelector('${CARD} .status-pane--overlay')`),
  'vwb-latex': plate({ name: 'paper.tex', body: tex, mime: 'application/x-tex' }, has('.katex')),
  'vwb-mermaid': plate({ name: 'flow.mmd', body: mmd, mime: 'text/plain' }, has('.growi-md-mermaid svg')),
  'vwb-html': plate({ name: 'page.html', body: html, mime: 'text/html' }, `${has('.vw-html-preview iframe')} && ${has('.vw-html-preview__notice')}`),

  // CollaborativeMonacoEditor with no server: the "接続中…" notice over the editor.
  'vwb-collab-editor': scenario([{ name: 'area.py', body: py, mime: 'text/x-python' }], async (cdp) => {
    await stubWebSocket(cdp);
    await openPreview(cdp, 'area.py', `${has('.monaco-editor .view-lines')} && ${cardText('接続中…')}`);
  }),
  // EditorLanguagePicker (Ctrl+K M in the editor) and EditorShortcutHelp (Ctrl+K Ctrl+S).
  'vwb-lang-picker': scenario([{ name: 'area.py', body: py, mime: 'text/x-python' }], async (cdp) => {
    await stubWebSocket(cdp);
    await openPreview(cdp, 'area.py', has('.monaco-editor .view-lines'));
    await click(cdp, `document.querySelector('${CARD} .monaco-editor .view-line')`);
    await key(cdp, 'k', { modifiers: 2 }); await key(cdp, 'm');
    await must(cdp, `document.querySelectorAll('li button, li[role=option], ul li').length > 5 && !!document.querySelector('.modal-sheet input')`, 'language picker');
    await park(cdp);
  }),
  'vwb-shortcut-help': scenario([{ name: 'area.py', body: py, mime: 'text/x-python' }], async (cdp) => {
    await stubWebSocket(cdp);
    await openPreview(cdp, 'area.py', has('.monaco-editor .view-lines'));
    await click(cdp, `document.querySelector('${CARD} .monaco-editor .view-line')`);
    await key(cdp, 'k', { modifiers: 2 }); await key(cdp, 's', { modifiers: 2 });
    await must(cdp, `!!document.querySelector('.modal-sheet') && !document.querySelector('.modal-sheet input')`, 'shortcut help');
    await park(cdp);
  }),

  // DatabasePreview: first table (auto-selected), the 100-row table with its cap note, an empty table.
  'vwb-sqlite': view({ name: 'library.sqlite', path: V('library.sqlite'), mime: 'application/vnd.sqlite3' }, `${has('.vw-row.is-active')} && ${has('.vw-table td')} && !document.querySelector('${CARD} .status-pane--overlay')`, { routes: sqliteRoutes }),
  'vwb-sqlite-capped': sqliteTable('books'),
  'vwb-sqlite-empty': sqliteTable('loans'),

  // BinaryPreview: hex dump of a blob; disassembly of x86-64 code.
  'vwb-binary-hex': view({ name: 'firmware.bin', path: V('firmware.bin'), mime: 'application/octet-stream' }, has('.vw-code .vw-syn-key')),
  'vwb-binary-disasm': scenario([{ name: 'tool.exe', path: V('tool.exe'), mime: 'application/x-msdownload' }], async (cdp) => {
    await openPreview(cdp, 'tool.exe', has('.vw-code .vw-syn-key'));
    await click(cdp, button('逆アセンブル'));
    await must(cdp, `[...document.querySelectorAll('${CARD} .vw-code')].some((e) => /push|mov/.test(e.textContent))`, 'disassembly');
    await park(cdp);
  }),

  // HarPreview with the first entry expanded (request/response headers).
  'vwb-har': scenario([{ name: 'session.har', body: har, mime: 'application/json' }], async (cdp) => {
    await openPreview(cdp, 'session.har', has('.vw-table tbody tr'));
    await click(cdp, `document.querySelector('${CARD} .vw-table tbody tr')`);
    await must(cdp, cardText('User-Agent'), 'headers');
    await park(cdp);
  }),
  // IpynbPreview: markdown, code + result, stream, image, HTML table frame, error.
  'vwb-ipynb': view({ name: 'analysis.ipynb', body: ipynb, mime: 'application/x-ipynb+json' },
    `document.querySelectorAll('${CARD} .monaco-editor .view-lines').length >= 5 && ${imagesLoaded} && ${cardText('ZeroDivisionError: division by zero')}`),
  'vwb-parquet': view({ name: 'rows.parquet', path: V('rows.parquet'), mime: 'application/vnd.apache.parquet' }, `${has('.vw-table tbody td')} && ${noOverlay}`),
  // PlistPreview (XML) with nested dicts and the array expanded.
  'vwb-plist': scenario([{ name: 'Info.plist', body: plist, mime: 'application/x-plist' }], async (cdp) => {
    await openPreview(cdp, 'Info.plist', has('.vw-code .vw-syn-key'));
    for (const k of ['UISupportedInterfaceOrientations:', 'NSAppTransportSecurity:', 'NSExceptionDomains:', 'example.test:']) {
      await click(cdp, `[...document.querySelectorAll('${CARD} .vw-syn-key')].find((e) => e.textContent === ${JSON.stringify(k)})`);
      await sleep(150);
    }
    await must(cdp, cardText('NSIncludesSubdomains:'), 'plist expanded');
    await park(cdp);
  }),

  // EmailPreview: .eml with HTML body and attachments; .mbox list; a message opened from it.
  'vwb-eml': view({ name: 'meeting.eml', body: eml, mime: 'message/rfc822' }, `${has('iframe')} && ${cardText('notes.txt')}`),
  'vwb-mbox': view({ name: 'list.mbox', body: mbox, mime: 'application/mbox' }, cardText('Maintenance window')),
  'vwb-mbox-message': scenario([{ name: 'list.mbox', body: mbox, mime: 'application/mbox' }], async (cdp) => {
    await openPreview(cdp, 'list.mbox', cardText('Maintenance window'));
    await click(cdp, `[...document.querySelectorAll('${CARD} *')].find((e) => e.children.length === 0 && e.textContent.trim() === 'Release 2.4 notes')`);
    await must(cdp, `[...document.querySelectorAll('${CARD} pre')].some((e) => e.textContent.includes('The release is out.'))`, 'message open');
    await park(cdp);
  }),
  // MsgPreview (.msg built with msgreader's own CFB burner): To/Cc, date, HTML body, attachment.
  'vwb-msg': view({ name: 'review.msg', path: V('mail.msg'), mime: 'application/vnd.ms-outlook' }, `${has('iframe')} && ${cardText('slides.txt')}`),
  // CalendarContactPreview: events (timed, all-day, recurring, multi-day); contacts.
  'vwb-ics': view({ name: 'team.ics', body: ics, mime: 'text/calendar' }, cardText('Weekly standup')),
  'vwb-vcf': view({ name: 'contacts.vcf', body: vcf, mime: 'text/vcard' }, cardText('Lead Engineer')),
  // CertificatePreview: CA (valid), leaf (expired), CSR, private key block.
  'vwb-cert': view({ name: 'bundle.pem', path: V('bundle.pem'), mime: 'application/x-pem-file' }, `document.querySelectorAll('${CARD} .vw-card').length >= 4`),
  // EpubPreview: contents panel and the first chapter.
  'vwb-epub': view({ name: 'neko.epub', path: V('book.epub'), mime: 'application/epub+zip' }, `${has('iframe')} && ${cardText('一の二')} && ${noOverlay}`),
  'vwb-mhtml': view({ name: 'article.mhtml', body: mhtml, mime: 'multipart/related' }, has('iframe')),
  // EbookPreview (foliate-js) on an .fb2.
  'vwb-fb2': view({ name: 'lady.fb2', body: fb2, mime: 'application/x-fictionbook+xml' }, `${has('foliate-view')} && ${noOverlay}`),
  // PlaylistPreview: an .m3u (local, nested, external, missing); an HLS stream on two real TS segments.
  // The HLS one ends on its error card ("networkError: fragLoadError"): resolveLocation hands hls.js
  // root-relative /api/fs/... URLs inside a blob: manifest, which url-toolkit resolves to
  // `blob:http:/api/fs/...`, and withLocalOnlyLoader then blocks that as off-origin.
  'vwb-m3u': {
    path: '/',
    inodesByParent: {
      1: makeInodes([{ name: 'mix.m3u', body: m3u, mime: 'audio/x-mpegurl' }, { name: 'tone-a.mp3', path: S('tone-a.mp3') }, { name: 'music', kind: 'Directory', mime: 'inode/directory', id: 300 }]),
      300: makeInodes([{ name: 'tone-b.mp3', path: S('tone-b.mp3') }], { startId: 301, parent: 300 }),
    },
    act: (cdp) => openPreview(cdp, 'mix.m3u', cardText('Internet radio')),
  },
  'vwb-hls': scenario([
    { name: 'stream.m3u8', body: m3u8, mime: 'application/vnd.apple.mpegurl' },
    { name: 'seg0.ts', path: V('seg0.ts'), mime: 'video/mp2t' },
    { name: 'seg1.ts', path: V('seg1.ts'), mime: 'video/mp2t' },
  // Since 35e795ef the local segments load: wait for the metadata rather than the old fragLoadError.
  ], (cdp) => openPreview(cdp, 'stream.m3u8', `(() => { const v = document.querySelector('.full-preview-card video'); return !!v && v.readyState >= 1; })()`)),
  'vwb-url': view({ name: 'docs.url', body: urlFile, mime: 'text/plain' }, cardText('https://www.example.test/docs/getting-started')),
  // TorrentPreview: trackers listed (service on, the default); the "service off" notice.
  'vwb-torrent': view({ name: 'dataset.torrent', path: V('dataset.torrent'), mime: 'application/x-bittorrent' }, cardText('README.txt')),
  'vwb-torrent-off': view({ name: 'dataset.torrent', path: V('dataset.torrent'), mime: 'application/x-bittorrent' }, cardText('README.txt'),
    { shell: { external_services: { ...defaultExternalServices, services: { ...defaultExternalServices.services, torrent: false } } } }),
  // GzipPreview: an image inside, an opaque binary inside, CSV text (read-only plain Monaco).
  'vwb-gzip-image': view({ name: 'photo.png.gz', path: V('photo.png.gz'), mime: 'application/gzip' }, `${has('.vw-stage img')} && ${imagesLoaded}`),
  // (the header's own download link is an a[download] too, so the check is on the pane's text)
  'vwb-gzip-binary': view({ name: 'payload.dat.gz', path: V('payload.dat.gz'), mime: 'application/gzip' }, cardText('解凍済みファイルをダウンロード')),
  'vwb-gzip-text': view({ name: 'table.csv.gz', path: V('table.csv.gz'), mime: 'application/gzip' }, has('.monaco-editor .view-lines')),
  // FontPreview: specimen sheet once the face has loaded.
  'vwb-font-ttf': view({ name: 'Caladea.ttf', path: V('caladea.ttf'), mime: 'font/ttf' }, `[...document.fonts].some((f) => f.family.includes('font-preview') && f.status === 'loaded')`),
  'vwb-font-woff': view({ name: 'Lato.woff', path: V('lato.woff'), mime: 'font/woff' }, `[...document.fonts].some((f) => f.family.includes('font-preview') && f.status === 'loaded')`),
  // PdfPreview (headless Chrome has a PDF viewer, so the frame); AiPdfPreview both ways.
  'vwb-pdf': view({ name: 'report.pdf', path: V('report.pdf'), mime: 'application/pdf' }, has('iframe')),
  'vwb-ai-pdf': view({ name: 'artwork.ai', path: V('artwork.ai'), mime: 'application/postscript' }, has('iframe')),
  'vwb-ai-legacy': view({ name: 'legacy.ai', path: V('legacy.ai'), mime: 'application/postscript' }, cardText('PDF 互換データ')),
  // DjvuPreview (DjVu.js from /libs/djvu) on a one-page document with only its INFO chunk.
  'vwb-djvu': view({ name: 'scan.djvu', path: V('scan.djvu'), mime: 'image/vnd.djvu' }, `${has('canvas, img')} && ${noOverlay}`),
  // DocumentPreview: the Office island and its frame (Collabora's page answered blank).
  // The office server is down: words and a way to try again, not its answer in the frame.
  'vwb-office-down': view({ name: 'report.docx', body: 'PK\u0003\u0004', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }, cardText('再試行'), {
    routes: async (url) => (url.pathname === `/api/fs/wopi/token/${FIRST}` ? json({ access_token: 'tok', access_token_ttl: 0 }) : undefined),
    appRoutes: async (url) => (url.pathname === '/browser/dist/cool.html' ? { status: 502, body: '{"error":"office_unavailable"}', contentType: 'application/json' } : undefined),
  }),
  'vwb-office': view({ name: 'report.docx', body: 'PK\u0003\u0004', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }, has('iframe'), {
    routes: async (url) => (url.pathname === `/api/fs/wopi/token/${FIRST}` ? json({ access_token: 'tok', access_token_ttl: 0 }) : undefined),
    appRoutes: async (url) => (url.pathname === '/browser/dist/cool.html' ? { body: '<!doctype html><html><body></body></html>', contentType: 'text/html' } : undefined),
  }),
};
