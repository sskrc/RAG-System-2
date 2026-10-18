#!/usr/bin/env node
/**
 * スマートフォン幅での一覧性を実測する。
 *
 * 「中身が始まる y」は実ブラウザの実レイアウトでしか測れない (合成ページでは
 * 親の高さが再現できない) ので、これは vitest ではなく手で走らせる計測。
 * 基準の数字は mobile-density-2026-09-23.md (調査) にある。
 *
 *   node scripts/mobile-density-measure.mjs --base=http://127.0.0.1:28080 --tag=before
 *   node scripts/mobile-density-measure.mjs --base=http://127.0.0.1:28080 --tag=after --shots
 *   node scripts/mobile-density-measure.mjs --diff=before,after
 *
 * デスクトップ幅の退行を見るときは --computed を付ける。全要素の
 * getComputedStyle を構造キーで保存し、--diff が突き合わせる。
 */
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const arg = (name, fallback) => {
    const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
    return hit ? hit.slice(name.length + 3) : fallback;
};
const flag = (name) => process.argv.includes(`--${name}`);

const BASE = arg('base', '');
if (!BASE && !arg('diff', '')) {
    console.error('--base=<アプリの URL> を渡してください (例: --base=http://127.0.0.1:28080)');
    process.exit(2);
}
const TAG = arg('tag', 'run');
const OUT = arg('out', '/tmp/mobile-density');
const TABS = arg('tabs', 'explorer,photos,chat').split(',');
const SIZES = arg('sizes', '390x844,360x800,844x390').split(',').map((s) => s.split('x').map(Number));
const THEMES = arg('themes', 'dark').split(',');
const PORT = Number(arg('port', 9444));
const SETTLE = Number(arg('settle', 6500));

/* ---------- CDP ---------- */

const launchChrome = async () => {
    const proc = spawn('google-chrome', [
        '--headless=new', `--remote-debugging-port=${PORT}`,
        '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
        `--user-data-dir=/tmp/mobile-density-profile-${PORT}`, 'about:blank',
    ], { stdio: 'ignore' });
    for (let i = 0; i < 150; i++) {
        try {
            if ((await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok) return proc;
        } catch { /* まだ上がっていない */ }
        await sleep(100);
    }
    throw new Error('chrome did not start');
};

const newPage = async () => {
    const target = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' })).json();
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    let id = 0;
    const pending = new Map();
    ws.onmessage = (m) => {
        const msg = JSON.parse(m.data);
        if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    };
    const send = (method, params = {}) => new Promise((res, rej) => {
        const myId = ++id;
        pending.set(myId, (msg) => (msg.error ? rej(new Error(`${method}: ${JSON.stringify(msg.error)}`)) : res(msg.result)));
        ws.send(JSON.stringify({ id: myId, method, params }));
    });
    const evaluate = async (expression) => {
        const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'eval failed');
        return r.result.value;
    };
    return { send, evaluate, close: () => ws.close() };
};

/* ---------- ページ内で走る計測 ---------- */

const PROBE = `(() => {
  const q = (s) => document.querySelector(s);
  const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect();
    return { y: Math.round(r.y), x: Math.round(r.x), w: Math.round(r.width), h: Math.round(r.height) }; };
  const vh = innerHeight, vw = innerWidth;
  const main = q('.app-main');
  if (!main) return { vw, vh, kind: 'not-ready', contentY: null, chromeRatio: null, overlaps: [], rightOverflow: [] };
  const out = { vw, vh, appMainPad: getComputedStyle(main).padding };

  /* どのタブでも共通: ヘッダ内の矩形が互いに重なっていないか。
     文字のはみ出しはボックスに出ないので、テキストは Range で測る。
     ただし overflow: hidden の祖先で切られている分は「描かれていない」ので、
     祖先の矩形と交差させてから比べる —— そうしないと、正しくクリップされた
     長い文字列を毎回「重なっている」と報告する (実際に一度そうなった)。 */
  const clipTo = (el, r) => {
    let out = { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.overflow === 'visible' && cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
      const b = n.getBoundingClientRect();
      out = { left: Math.max(out.left, b.left), right: Math.min(out.right, b.right),
              top: Math.max(out.top, b.top), bottom: Math.min(out.bottom, b.bottom) };
    }
    return out;
  };
  const header = q('.explorer-header') || q('.photo-nav-header') || q('header');
  out.overlaps = [];
  if (header) {
    const parts = [...header.querySelectorAll('*')].filter((el) => {
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) return false;
      if (el.closest('svg')) return false;
      return el.parentElement && !el.contains(header);
    }).filter((el) => ![...header.querySelectorAll('*')].some((o) => o !== el && o.contains(el) && o.childElementCount === 1 && !o.textContent.trim()));
    /* 文字を持つ末端と、押せるものだけを相手にする */
    const rects = parts.map((el) => {
      const leaf = el.childElementCount === 0 && el.textContent.trim();
      let r = el.getBoundingClientRect();
      if (leaf) { const g = document.createRange(); g.selectNodeContents(el); const t = g.getBoundingClientRect();
        if (t.width > 0) r = t; }
      r = clipTo(el, r);
      if (r.right - r.left < 1 || r.bottom - r.top < 1) return null;
      return { el, r, tag: el.tagName.toLowerCase(), cls: (typeof el.className === 'string' ? el.className : '').slice(0, 40),
        txt: (el.textContent || '').trim().slice(0, 24), interactive: !!el.closest('button,a,input,textarea') };
    }).filter((p) => p && (p.txt || p.interactive));
    for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i], b = rects[j];
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      const ox = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
      const oy = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
      if (ox > 1 && oy > 1) out.overlaps.push({ a: (a.txt || a.cls), b: (b.txt || b.cls), px: Math.round(ox) });
    }
    { const seen = new Set();
      out.overlaps = out.overlaps.filter((o) => { const k = o.a + '|' + o.b + '|' + o.px; if (seen.has(k)) return false; seen.add(k); return true; });
    }
  }

  /* 横にはみ出した要素 (画面外のドロワーは除く) */
  out.rightOverflow = [...document.querySelectorAll('.app-main *')].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 2 && r.height > 2 && r.right > vw + 1;
  }).slice(0, 6).map((el) => ({ cls: (typeof el.className === 'string' ? el.className : '').slice(0, 40),
    right: Math.round(el.getBoundingClientRect().right), txt: (el.textContent || '').trim().slice(0, 20) }));

  const rows = [...document.querySelectorAll('.file-list-row')];
  if (rows.length) {
    const fully = rows.filter((e) => { const b = e.getBoundingClientRect(); return b.top >= 0 && b.bottom <= vh; });
    out.kind = 'explorer';
    out.contentY = Math.round(rows[0].getBoundingClientRect().y);
    out.visible = fully.length;
    out.total = rows.length;
    out.rowH = Math.round(rows[0].getBoundingClientRect().height);
    out.parts = { header: box(q('.explorer-header')), search: box(q('.file-list-panel')?.parentElement?.previousElementSibling),
      listHeader: box(q('.file-list-header')), sortControl: box(q('.explorer-sort-button')) };
  } else if (q('.photo-gallery-scroll') || q('.photo-view-scroll')) {
    const scroll = q('.photo-gallery-scroll') || q('.photo-view-scroll');
    const tabs = q('.photo-tabs');
    const bar = q('.photo-gallery-bar');
    const grid = bar ? bar.nextElementSibling : null;
    const tiles = grid ? [...grid.children] : [];
    out.kind = 'photos';
    out.contentY = Math.round(scroll.getBoundingClientRect().y);
    out.visible = tiles.filter((e) => { const b = e.getBoundingClientRect(); return b.top >= out.contentY && b.bottom <= vh; }).length;
    out.parts = { navHeader: box(q('.photo-nav-header')), tabs: box(tabs), bar: box(q('.photo-gallery-bar')) };
    out.tabsScrollW = tabs ? tabs.scrollWidth : null;
    out.tabsClientW = tabs ? tabs.clientWidth : null;
    out.tabsClipped = tabs ? Math.max(0, tabs.scrollWidth - tabs.clientWidth) : null;
    out.columns = grid ? getComputedStyle(grid).gridTemplateColumns : null;
    out.tileH = tiles.length ? Math.round(tiles[0].getBoundingClientRect().height) : null;
  } else if (q('.chat-thread')) {
    const h2 = q('header h2');
    const model = q('.chat-model-name') || (h2 ? [...h2.querySelectorAll('span')].pop() : null);
    out.kind = 'chat';
    out.contentY = Math.round(q('.chat-thread').getBoundingClientRect().y);
    out.parts = { header: box(q('header')), thread: box(q('.chat-thread')), composer: box(q('.chat-composer')) };
    out.threadH = Math.round(q('.chat-thread').getBoundingClientRect().height);
    out.composerH = q('.chat-composer') ? Math.round(q('.chat-composer').getBoundingClientRect().height) : null;
    out.modelNameW = model ? Math.round(model.getBoundingClientRect().width) : null;
    out.drawerButtons = document.querySelectorAll('header .ui-drawer-button').length;
  } else {
    out.kind = 'unknown';
    out.contentY = null;
  }
  out.chromeRatio = out.contentY == null ? null : Math.round((out.contentY / vh) * 1000) / 10;
  return out;
})()`;

const COMPUTED = `(() => {
  const PROPS = ['display','position','width','height','padding','margin','gap','font-size','font-weight','line-height',
    'color','background-color','border-radius','border-width','border-color','flex-direction','flex','grid-template-columns',
    'overflow','overflow-x','text-align','opacity','box-shadow','align-items','justify-content','white-space','z-index'];
  const out = {};
  const key = (el) => { const path = []; let n = el;
    while (n && n !== document.body) { const p = n.parentElement; if (!p) break;
      path.unshift(n.tagName.toLowerCase() + ':' + ([...p.children].indexOf(n))); n = p; }
    return path.join('/'); };
  for (const el of document.querySelectorAll('.app-main *')) {
    if (!el.className && !el.getAttribute('style')) continue;
    const cs = getComputedStyle(el);
    const rec = {}; for (const p of PROPS) rec[p] = cs.getPropertyValue(p);
    const r = el.getBoundingClientRect();
    rec['@rect'] = [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)].join(',');
    out[key(el)] = rec;
  }
  return out;
})()`;

/* ---------- 走らせる ---------- */

const runDiff = () => {
    const [a, b] = arg('diff', '').split(',');
    const load = (t) => JSON.parse(readFileSync(join(OUT, `${t}.json`), 'utf8'));
    const A = load(a), B = load(b);
    console.log(`\n# ${a} → ${b}\n`);
    console.log('| 画面 | 寸法 | 中身が始まる y | 割合 | 見える件数 | はみ出し | 重なり |');
    console.log('| --- | --- | --- | --- | --- | --- | --- |');
    for (const k of Object.keys(B.metrics)) {
        const x = A.metrics[k], y = B.metrics[k];
        if (!x) continue;
        const d = (p, unit = '') => (x[p] === y[p] ? `${y[p]}${unit}` : `${x[p]} → **${y[p]}**${unit}`);
        console.log(`| ${y.kind} | ${y.vw}×${y.vh} | ${d('contentY', 'px')} | ${d('chromeRatio', '%')} | ${d('visible')} | ${d('_overflowN')} | ${d('_overlapN')} |`);
    }
    if (A.computed && B.computed) {
        for (const k of Object.keys(B.computed)) {
            const before = A.computed[k], after = B.computed[k];
            if (!before) continue;
            const diffs = [];
            for (const sel of Object.keys(after)) {
                for (const prop of Object.keys(after[sel])) {
                    if (!before[sel]) continue;
                    if (before[sel][prop] !== after[sel][prop]) diffs.push(`${sel} ${prop}: ${before[sel][prop]} → ${after[sel][prop]}`);
                }
            }
            console.log(`\n## computed ${k}: ${diffs.length} 件`);
            for (const line of diffs.slice(0, 40)) console.log('  ' + line);
        }
    }
};

if (arg('diff', null)) { runDiff(); process.exit(0); }

mkdirSync(OUT, { recursive: true });
const chrome = await launchChrome();
const result = { tag: TAG, base: BASE, at: new Date().toISOString(), metrics: {}, computed: flag('computed') ? {} : null };
try {
    for (const theme of THEMES) {
        for (const [W, H] of SIZES) {
            for (const tab of TABS) {
                const p = await newPage();
                await p.send('Page.enable');
                await p.send('Emulation.setDeviceMetricsOverride', {
                    width: W, height: H, deviceScaleFactor: 2, mobile: H > W || W <= 900,
                });
                await p.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
                await p.send('Page.addScriptToEvaluateOnNewDocument', {
                    source: `try { localStorage.setItem('rag-theme', ${JSON.stringify(theme)}); } catch (e) {}`,
                });
                await p.send('Page.navigate', { url: `${BASE}/${tab}` });
                await sleep(SETTLE);
                const m = await p.evaluate(PROBE);
                m._overflowN = m.rightOverflow.length;
                m._overlapN = m.overlaps.length;
                const key = `${tab}@${W}x${H}/${theme}`;
                result.metrics[key] = m;
                if (flag('computed')) result.computed[key] = await p.evaluate(COMPUTED);
                if (flag('shots')) {
                    const shot = await p.send('Page.captureScreenshot', { format: 'png' });
                    writeFileSync(join(OUT, `${TAG}-${tab}-${W}x${H}-${theme}.png`), Buffer.from(shot.data, 'base64'));
                }
                console.log(`${key.padEnd(30)} y=${String(m.contentY).padStart(4)} (${m.chromeRatio}%)` +
                    ` visible=${m.visible ?? '-'}` +
                    (m.tabsClipped != null ? ` tabsClipped=${m.tabsClipped}` : '') +
                    (m.modelNameW != null ? ` modelW=${m.modelNameW}` : '') +
                    ` overflow=${m._overflowN} overlap=${m._overlapN}`);
                for (const o of m.overlaps) console.log(`    重なり: "${o.a}" × "${o.b}" ${o.px}px`);
                for (const o of m.rightOverflow) console.log(`    はみ出し: .${o.cls} right=${o.right} "${o.txt}"`);
                p.close();
            }
        }
    }
} finally {
    chrome.kill();
}
writeFileSync(join(OUT, `${TAG}.json`), JSON.stringify(result, null, 1));
console.log(`\n→ ${join(OUT, `${TAG}.json`)}`);
