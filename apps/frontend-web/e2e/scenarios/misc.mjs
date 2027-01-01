// Misc scenarios: the screens left after the explorer / photos / chat / admin /
// viewer sets — the public share page (pages/SharedView.tsx), the floating job
// widget (JobMonitoringWidget.tsx), the API-down screen (BackendOffline.tsx),
// the keyboard shortcut sheet (shortcuts/ShortcutHelp.tsx), the stop-and-ask
// dialog (common/ConfirmDialog.tsx) and the error boundary's fallback
// (common/ErrorBoundary.tsx) — put into fixed states so computed styles can be
// compared before and after a CSS refactor.
//
// Fixed data only: the page's Date and Math.random are frozen by screens.mjs.
// Selectors use global classes, data-* / aria-* attributes, roles and visible
// text, never inline styles (the refactor moves those into CSS modules).
//
// Endpoints answered here (shapes from the frontend readers):
//   GET  /api/v1/public/shares/<t>/info              SharedView fetchInfo (SharedItemInfo; held → loading screen)
//   POST /api/v1/public/shares/<t>/verify            SharedView handleVerify (401 → "パスワードが正しくありません")
//   GET  /api/v1/public/shares/<t>/children?uuid=    a folder's listing (array)
//   GET  /api/v1/public/shares/<t>/content?uuid=     a file's bytes
//   GET  /api/v1/public/shares/<t>/thumbnail|preview?uuid=   list thumbnails / the image viewer
//   POST /api/fs/fs/upload                           FileUploadProvider uploadNormal (500 → failed upload job)
//   DELETE /api/fs/fs/files/<ino>                    FileUploadProvider handleDelete (held → job in progress)
//   GET  /api/v1/public/config/shell, /api/fs/user/info   502 → BackendOffline
//   GET  /api/fs/ai/chat/sessions                    a session with `title: null` crashes ChatSessionList
//
// Not reached / not separate:
//   - `/pages/<slug>` renders the same SharedView (App.tsx), which reads the
//     last path segment as the share token; its screens are the `/share/` ones.
//   - The photo tab of a share (allow_photo_mode) is PhotoExplorer, covered by
//     the photo scenarios; the shares here leave it off.
//   - The share page's drag-to-upload overlay needs a native file drag.

import { evaluate, waitFor, sleep, boxOf, clickAt as rawClickAt, key, byText, makeInodes, readFileSync, join } from '../lib.mjs';

const HERE = new URL('..', import.meta.url).pathname;
const S = (f) => join(HERE, 'samples', f);
const json = (o, status = 200) => ({ status, body: JSON.stringify(o) });
const UUID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T0 = 1790000000; // 2026-09-21T13:33:20Z, fixed

// --- page helpers ---------------------------------------------------------

const must = async (cdp, expr, what, timeout = 20000) => { if (!(await waitFor(cdp, expr, timeout))) throw new Error(`not reached: ${what}`); };
/** Center of the element once it has stopped moving (modals scale in, pagers scroll). */
const stableBox = async (cdp, elExpr) => {
  let prev = null;
  for (let i = 0; i < 80; i++) {
    const b = await boxOf(cdp, elExpr);
    if (b && prev && b.x === prev.x && b.y === prev.y && b.w === prev.w && b.h === prev.h) return b;
    prev = b; await sleep(120);
  }
  if (!prev) throw new Error('no element: ' + elExpr.slice(0, 120));
  return prev;
};
const click = async (cdp, elExpr, opts) => { const b = await stableBox(cdp, elExpr); await rawClickAt(cdp, b.x, b.y, opts); return b; };
/** Two clicks back to back: the rows detect a double click by event time. */
const dblclick = async (cdp, elExpr) => {
  const { x, y } = await stableBox(cdp, elExpr);
  const ev = (type, clickCount) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await Promise.all([ev('mousePressed', 1), ev('mouseReleased', 1), ev('mousePressed', 2), ev('mouseReleased', 2)]);
};
/** Park the pointer where nothing hovers. */
const parkPointer = (cdp) => cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 });
const button = (text, scope = 'body') => `[...document.querySelectorAll(${JSON.stringify(`${scope} button`)})].filter((e) => e.getClientRects().length).find((b) => b.textContent.trim() === ${JSON.stringify(text)})`;
const bodyHas = (text) => `document.body.innerText.includes(${JSON.stringify(text)})`;
const imagesLoaded = `[...document.images].every((i) => i.complete)`;
const CTRL = 2;
const SHIFT = 8;

// --- the public share page ------------------------------------------------

const TOKEN = 'k7Qm2xR9vB4n';
const SHARE = `/api/v1/public/shares/${TOKEN}`;

// A folder share: one subfolder and five files. Pictures get thumbnails; the
// rest 404 there and fall back to their icon.
const FOLDER_UUID = UUID(900);
const SUB_UUID = UUID(901);
const folderItems = [
  { name: 'デザイン案', is_dir: true, size: 0, mtime: T0 - 86400, file_uuid: SUB_UUID },
  { name: '議事録-1013.md', is_dir: false, size: 2048, mtime: T0 - 3600, file_uuid: UUID(902), mime_type: 'text/markdown' },
  { name: '港の写真.jpg', is_dir: false, size: 40525, mtime: T0 - 7200, file_uuid: UUID(903), mime_type: 'image/jpeg' },
  { name: 'art.png', is_dir: false, size: 7313, mtime: T0 - 10800, file_uuid: UUID(904), mime_type: 'image/png' },
  { name: '予算案-2026.pdf', is_dir: false, size: 120000, mtime: T0 - 14400, file_uuid: UUID(905), mime_type: 'application/pdf' },
  { name: 'tone.mp3', is_dir: false, size: 96801, mtime: T0 - 18000, file_uuid: UUID(906), mime_type: 'audio/mpeg' },
];
const FILE_BYTES = {
  [UUID(902)]: [Buffer.from('# 定例 10/13\n\n- 予算は 10/20 に確定\n- 次回は 10/27\n'), 'text/markdown'],
  [UUID(903)]: ['photo-c.jpg', 'image/jpeg'],
  [UUID(904)]: ['art.png', 'image/png'],
  [UUID(906)]: ['tone-a.mp3', 'audio/mpeg'],
  [UUID(950)]: ['photo-c.jpg', 'image/jpeg'],
};
const PICTURES = new Set([UUID(903), UUID(904), UUID(950)]);
const bytesOf = (uuid) => {
  const hit = FILE_BYTES[uuid]; if (!hit) return null;
  return { body: Buffer.isBuffer(hit[0]) ? hit[0] : readFileSync(S(hit[0])), contentType: hit[1] };
};

const folderInfo = {
  name: 'プロジェクト資料', is_dir: true, size: 12582912, mtime: T0, file_uuid: FOLDER_UUID,
  has_password: true, password_verified: true, expires_at: T0 + 30 * 86400, allow_write: true, allow_photo_mode: false,
};
const fileInfo = {
  name: '港の写真.jpg', is_dir: false, size: 40525, mtime: T0, file_uuid: UUID(950), mime_type: 'image/jpeg',
  has_password: false, expires_at: T0 + 7 * 86400,
};
// What a locked share says before the password: name / size / uuid redacted.
const lockedInfo = { name: '', is_dir: false, size: 0, mtime: 0, file_uuid: null, has_password: true, password_verified: false };

/** `info`: the share's info, or 'hold' / { status, error }. */
const shareRoutes = ({ info }) => async (url, request) => {
  const p = url.pathname; const uuid = url.searchParams.get('uuid') || '';
  if (!p.startsWith(SHARE)) return undefined;
  const sub = p.slice(SHARE.length);
  if (sub === '/info') {
    if (info === 'hold') return 'hold';
    // The backend's error body: a code, and the sentence the page shows.
    if (info.status) return json({ error: 'share_unavailable', message: info.error }, info.status);
    return json(info);
  }
  if (sub === '/verify' && request.method === 'POST') return json({ error: 'invalid_password' }, 401);
  if (sub === '/children') {
    if (uuid === FOLDER_UUID) return json(folderItems);
    if (uuid === SUB_UUID) return json([]);
    return json({ error: 'not_found' }, 404);
  }
  if (sub === '/events') return 'hold';
  // A file's bytes and pictures are named in the path: files/<uuid>[/<what>].
  const file = sub.match(/^\/files\/([^/]+)(?:\/(thumbnail|preview))?$/);
  if (file && (!file[2] || PICTURES.has(file[1]))) return bytesOf(file[1]) || json({ error: 'not_found' }, 404);
  if (sub === '/content') {
    const b = bytesOf(uuid);
    return b || json({ error: 'not_found' }, 404);
  }
  if (sub === '/thumbnail' || sub === '/preview') {
    if (!PICTURES.has(uuid)) return json({ error: 'not_found' }, 404);
    return bytesOf(uuid);
  }
  return json({ error: 'not_found' }, 404);
};

const sharePath = `/share/${TOKEN}`;
const PAGER = '.shared-pager-scroll';
/** The pager has stopped scrolling on page `index` (its sections are one viewport wide). */
const pagerAt = (index) => `(() => { const c = document.querySelector('${PAGER}'); return !!c && Math.abs(c.scrollLeft - c.clientWidth * ${index}) < 1; })()`;
const tab = (label) => `[...document.querySelectorAll('[role=tab]')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
const toFilesTab = async (cdp) => {
  await click(cdp, tab('ファイル'));
  await must(cdp, `${tab('ファイル')}?.getAttribute('aria-selected') === 'true' && ${pagerAt(1)}`, 'files page');
  await sleep(600);
  await must(cdp, `!!(${byText('港の写真.jpg')})`, 'file rows');
  // The list's thumbnails load once they intersect the viewport, i.e. now.
  await must(cdp, `${imagesLoaded} && [...document.querySelectorAll('img.thumbnail-image')].every((i) => i.classList.contains('is-loaded'))`, 'thumbnails', 30000);
};
// The listing is fetched on load, for the (off-screen) files page too.
const folderReady = `!!(${tab('ダウンロード')}) && ${bodyHas('ZIPでダウンロード')} && ${bodyHas('プロジェクト資料')} && !!(${byText('議事録-1013.md')})`;

const shareScenarios = {
  // Loading: the info request never answers.
  // The session still on its way: the note is in the middle of the window.
  'misc-session-loading': { path: '/', routes: (url) => (url.pathname === '/api/fs/user/info' ? 'hold' : undefined), ready: bodyHas('セッションを読み込み中...') },

  'misc-share-loading': { path: sharePath, routes: shareRoutes({ info: 'hold' }), ready: bodyHas('共有を読み込み中...') },

  // Error card: the link is gone (404 with the backend's text under the subtitle).
  'misc-share-error': { path: sharePath, routes: shareRoutes({ info: { status: 404, error: 'この共有リンクは期限切れです' } }),
    ready: `${bodyHas('共有へのアクセスエラー')} && ${bodyHas('この共有リンクは期限切れです')}` },

  // A link that ran out (410).
  'misc-share-expired': { path: sharePath, routes: shareRoutes({ info: { status: 410, error: 'expired' } }), ready: bodyHas('共有リンクの有効期限が切れています') },
  'misc-share-expired-mobile': { path: sharePath, mobile: true, routes: shareRoutes({ info: { status: 410, error: 'expired' } }), ready: bodyHas('共有リンクの有効期限が切れています') },

  // Password gate after a wrong password (Enter in the field, so the field keeps focus).
  'misc-share-password': { path: sharePath, routes: shareRoutes({ info: lockedInfo }), ready: `!!document.querySelector('input[type=password]')`,
    act: async (cdp) => {
      await sleep(600); // the card fades in
      await evaluate(cdp, `document.querySelector('input[type=password]').focus()`);
      await cdp.send('Input.insertText', { text: 'wrong-pass' });
      await key(cdp, 'Enter', { text: '\r' });
      await must(cdp, bodyHas('パスワードが正しくありません'), 'invalid password message');
      await must(cdp, `!!(${button('解除')}) && !(${button('解除')}).disabled`, 'unlock button idle');
    } },

  // A shared file: its preview, which has no close button.
  'misc-share-file': { path: sharePath, routes: shareRoutes({ info: fileInfo }),
    ready: `!!document.querySelector('.full-preview-card img') && ${imagesLoaded}` },

  // A shared folder, download page: size / date / expiry badges, the ZIP button, two tabs.
  'misc-share-folder': { path: sharePath, routes: shareRoutes({ info: folderInfo }), ready: folderReady,
    act: async (cdp) => { await must(cdp, pagerAt(0), 'download page'); } },

  // The folder's file list with two files selected (download (2) and delete on, rename off).
  'misc-share-files': { path: sharePath, routes: shareRoutes({ info: folderInfo }), ready: folderReady,
    act: async (cdp) => {
      await toFilesTab(cdp);
      await click(cdp, byText('港の写真.jpg'));
      await click(cdp, byText('art.png'), { modifiers: CTRL });
      await must(cdp, `!!(${button('選択項目をダウンロード (2)')})`, 'two selected');
      await parkPointer(cdp);
    } },

  // A picture in the folder opened over the list (prev / next).
  'misc-share-files-preview': { path: sharePath, routes: shareRoutes({ info: folderInfo }), ready: folderReady,
    act: async (cdp) => {
      await toFilesTab(cdp);
      await dblclick(cdp, byText('港の写真.jpg'));
      await must(cdp, `!!document.querySelector('.full-preview-card img') && ${imagesLoaded}`, 'preview open', 30000);
      await sleep(800); // the card springs in
      await parkPointer(cdp);
    } },

  // Phone: the folder's file list (icon-only toolbar buttons), one file selected.
  'misc-share-files-mobile': { path: sharePath, mobile: true, routes: shareRoutes({ info: folderInfo }), ready: folderReady,
    act: async (cdp) => {
      await toFilesTab(cdp);
      await click(cdp, byText('港の写真.jpg'));
      await must(cdp, `[...document.querySelectorAll('button[title="名前変更"]')].some((b) => !b.disabled)`, 'one selected');
      await parkPointer(cdp);
    } },

  // Phone: the folder's download page.
  'misc-share-folder-mobile': { path: sharePath, mobile: true, routes: shareRoutes({ info: folderInfo }), ready: folderReady,
    act: async (cdp) => { await must(cdp, pagerAt(0), 'download page'); } },
};

// --- the private app: jobs, confirm, shortcuts, offline, error boundary ---

const rootFiles = makeInodes([
  { id: 100, name: 'Documents', kind: 'Directory', mime: 'inode/directory' },
  { id: 101, name: 'notes.md', body: '# 議事録\n\n- 決定事項\n', mime: 'text/markdown' },
  { id: 102, name: 'main.ts', body: 'export const x = 1;\n', mime: 'text/plain' },
  { id: 103, name: 'data.csv', body: 'name,value\nalpha,1\n', mime: 'text/csv' },
  { id: 104, name: 'report-old.txt', body: 'old\n', mime: 'text/plain' },
]);
const tree = { 1: rootFiles, 100: [] };
const rowsReady = `!!(${byText('report-old.txt')})`;

/** Explorer routes for the job widget: the upload is refused, the delete never answers. */
/** Whether the news of `misc-jobs-download`'s job has gone out. */
const lateJob = { told: false };

const jobRoutes = () => async (url, request) => {
  const p = url.pathname;
  if (p === '/api/fs/fs/upload' && request.method === 'POST') return json({ error: 'ディスクの空き容量が足りません' }, 507);
  if (/^\/api\/fs\/fs\/files\/\d+$/.test(p) && request.method === 'DELETE') return 'hold';
  return undefined;
};

/** Hand the explorer's (hidden, multiple) upload input a file, as the file picker would. */
const pickUpload = async (cdp, path) => {
  const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file][multiple]' });
  if (!nodeId) throw new Error('no upload input');
  await cdp.send('DOM.setFileInputFiles', { nodeId, files: [path] });
};

/** Select rows (first a plain click, then ctrl-clicks) and press Delete: the confirm dialog. */
const askDelete = async (cdp, names) => {
  await click(cdp, byText(names[0]));
  for (const n of names.slice(1)) { await click(cdp, byText(n), { modifiers: CTRL }); await sleep(150); }
  await parkPointer(cdp);
  await sleep(300);
  await key(cdp, 'Delete', { code: 'Delete', keyCode: 46 });
  await must(cdp, `!!document.querySelector('[role=dialog] .confirm-dialog-badge, [role=alertdialog] .confirm-dialog-badge')`, 'confirm dialog');
  await sleep(700); // the card scales in
};

const appScenarios = {
  // Explorer delete confirmation (ConfirmDialog via DeleteConfirmModal), two items.
  'misc-confirm-delete': { path: '/', inodesByParent: tree, ready: rowsReady,
    act: async (cdp) => {
      await askDelete(cdp, ['data.csv', 'report-old.txt']);
      await must(cdp, bodyHas('2 個の項目を削除しますか？'), 'two-item message');
    } },

  // Job widget, expanded: a refused upload (failed, with the reason) and a delete still running.
  'misc-jobs': { path: '/', inodesByParent: tree, ready: rowsReady, routes: jobRoutes(),
    act: async (cdp) => {
      await pickUpload(cdp, S('photo-c.jpg'));
      await must(cdp, `!!document.querySelector('.job-monitor-widget--failed')`, 'failed upload');
      await askDelete(cdp, ['report-old.txt']);
      await click(cdp, button('削除', ':is([role=dialog], [role=alertdialog])'));
      await must(cdp, `!document.querySelector('[role=dialog] .confirm-dialog-badge, [role=alertdialog] .confirm-dialog-badge') && ${bodyHas('1 件のタスクを処理中...')}`, 'delete running');
      await click(cdp, `document.querySelector('.job-monitor-header')`);
      await must(cdp, `document.querySelectorAll('.job-monitor-item').length === 2 && !!document.querySelector('.job-monitor-footer')`, 'widget expanded');
      await sleep(800); // the panel's height animation
      await parkPointer(cdp);
    } },

  // A job started on a page that is gone: its files wait in the widget (feature-gaps-2026-12-28.md 49).
  'misc-jobs-download': { path: '/', inodesByParent: tree, ready: rowsReady,
    // Running when the page opens, done when the news of it comes.
    routes: async (url) => {
      const job = { id: 'job-late', kind: 'conversion', error: null, progress: 60, stage: null, created_at: 1791900000, source_name: '定例会議の録画-2026-10-13-午後の部.mov', outputs: [], save_to_storage: false };
      if (url.pathname === '/api/fs/user/info') lateJob.told = false; // a page opens
      if (url.pathname === '/api/fs/jobs') {
        return json([!lateJob.told ? { ...job, state: 'running' }
          : { ...job, state: 'completed', progress: 100, outputs: [{ name: '定例会議の録画-2026-10-13-午後の部.mp4', uuid: null, ready: true }] }]);
      }
      if (url.pathname === '/api/fs/user/events') {
        await sleep(1000);
        lateJob.told = true;
        return { status: 200, contentType: 'text/event-stream', body: `data: ${JSON.stringify({ type: 'jobs' })}\n\n` };
      }
      return undefined;
    },
    act: async (cdp) => {
      await must(cdp, `!!document.querySelector('.job-monitor-header')`, 'the widget');
      await sleep(1500);
      await click(cdp, `document.querySelector('.job-monitor-header')`);
      await must(cdp, `!!document.querySelector('.job-monitor-item a[download]')`, 'the file offered');
      await sleep(800);
      await parkPointer(cdp);
    } },

  // The same, collapsed (header only: spinner, count, failed line, progress bar).
  'misc-jobs-collapsed': { path: '/', inodesByParent: tree, ready: rowsReady, routes: jobRoutes(),
    act: async (cdp) => {
      await pickUpload(cdp, S('photo-c.jpg'));
      await must(cdp, `!!document.querySelector('.job-monitor-widget--failed')`, 'failed upload');
      await askDelete(cdp, ['report-old.txt']);
      await click(cdp, button('削除', ':is([role=dialog], [role=alertdialog])'));
      await must(cdp, `!document.querySelector('[role=dialog] .confirm-dialog-badge, [role=alertdialog] .confirm-dialog-badge') && ${bodyHas('1 件のタスクを処理中...')}`, 'delete running');
      await sleep(800);
      await parkPointer(cdp);
    } },

  // The keyboard shortcut sheet ("?" over the explorer).
  'misc-shortcut-help': { path: '/', inodesByParent: tree, ready: rowsReady,
    act: async (cdp) => {
      await evaluate(cdp, `(document.activeElement && document.activeElement.blur && document.activeElement.blur(), true)`);
      await key(cdp, '?', { code: 'Slash', keyCode: 191, modifiers: SHIFT, text: '?' });
      await must(cdp, `!!document.querySelector('[role=dialog][aria-label="キーボードショートカット"]')`, 'shortcut sheet');
      await sleep(500);
    } },

  // API down: the shell config and the user info both answer 502.
  'misc-offline': { path: '/', routes: offlineRoutes(), ready: bodyHas('システムが一時的に利用できません') },

  // API down, "再試行" pressed and the retry still waiting (spinning icon, disabled "処理中...").
  'misc-offline-retrying': { path: '/', routes: offlineRoutes(), ready: `${bodyHas('システムが一時的に利用できません')} && !!(${button('再試行')})`,
    act: async (cdp) => {
      offline.holdRetry = true; // the retry's requests are left open
      try {
        await click(cdp, button('再試行'));
        await must(cdp, `!!document.querySelector('button.ui-primary-action:disabled') && !!document.querySelector('svg.animate-spin')`, 'retry in flight');
        await parkPointer(cdp);
      } finally { offline.holdRetry = false; }
    } },

  // Error boundary (the tab's): a stored chat whose title is null throws in
  // ChatSessionList (`session.title.trim()`); details opened.
  'misc-error-boundary': { path: '/chat', shell: { ai_processing_enabled: true }, routes: crashRoutes(),
    ready: `!!document.querySelector('[role=alert].status-pane')`,
    act: async (cdp) => {
      await click(cdp, button('詳細を表示', '[role=alert]'));
      await must(cdp, `!!document.querySelector('[role=alert] pre')`, 'details open');
      await parkPointer(cdp);
    } },
};

// Shared across runs, so only `act` flips it, and always back (try/finally).
const offline = { holdRetry: false };
function offlineRoutes() {
  return async (url) => {
    const p = url.pathname;
    if (p === '/api/v1/public/config/shell' || p === '/api/fs/user/info') {
      if (offline.holdRetry) return 'hold';
      return { status: 502, body: 'Bad Gateway', contentType: 'text/plain' };
    }
    return undefined;
  };
}

const T1 = 1760320000;
const nullTitleSession = { id: 's-null', title: null, title_overridden: false, model_id: null, pinned: false, last_prompt_tokens: null, last_context_length: null,
  created_at: T1, updated_at: T1 + 600, message_count: 0, preview: null, unread: false };
function crashRoutes() {
  return async (url, request) => {
    const p = url.pathname;
    if (p === '/api/fs/ai/chat/sessions' && request.method === 'GET') return json({ sessions: [nullTitleSession] });
    if (p === '/api/fs/ai/chat/sessions/s-null' && request.method === 'GET') return json({ ...nullTitleSession, messages: [] });
    if (/^\/api\/fs\/ai\/chat\/sessions\/[^/]+\/stream$/.test(p)) return { status: 204, body: '' };
    if (p === '/api/fs/ai/status') return json({ models: { chat: { provider: 'ollama', model: 'qwen3:14b', available: [
      { id: 'row-qwen14', label: 'Qwen3 14B', service: 'ollama', provider: 'ollama', model: 'qwen3:14b', group: 'ローカル', chat_default: true },
    ] } } });
    return undefined;
  };
}

export const miscScenarios = { ...shareScenarios, ...appScenarios };
