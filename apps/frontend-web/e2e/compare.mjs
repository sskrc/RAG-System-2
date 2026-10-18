// node e2e/compare.mjs <labelA> <labelB> [scenario.theme ...]
// Compares every element's computed style between two screens.mjs runs, keyed by its place in
// the tree. Exits 1 when anything differs.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
const HERE = new URL('.', import.meta.url).pathname;
const [, , A, B, ...only] = process.argv;
// A gradient's first stop sits at 0% and its last at 100% when no position is written
// (CSS Images 3), and the production minifier drops exactly those two. Same picture.
const splitTop = (t) => { const out = []; let d = 0, cur = ''; for (const c of t) { if (c === '(') d++; if (c === ')') d--; if (c === ',' && d === 0) { out.push(cur); cur = ''; } else cur += c; } out.push(cur); return out; };
const stops = (v) => v.replace(/((?:repeating-)?(?:linear|radial)-gradient)\(((?:[^()]|\([^()]*\))*)\)/g, (all, fn, body) => {
  const parts = splitTop(body).map((p) => p.trim());
  const first = parts.findIndex((p) => /^(rgba?|hsla?|#|[a-z]+\(|transparent|currentcolor|[a-z]+$)/i.test(p) && !/^(to |at |circle|ellipse|closest|farthest)/.test(p) && !/deg$|turn$|rad$/.test(p));
  if (first >= 0) parts[first] = parts[first].replace(/ 0%$/, '');
  parts[parts.length - 1] = parts[parts.length - 1].replace(/ 100%$/, '');
  return `${fn}(${parts.join(', ')})`;
});
const IGNORE = new Set((process.env.IGNORE || '').split(',').filter(Boolean));
// Elements that differ between two captures of the same build (animation timing, web-font arrival).
const NOISE = { code: ['body1/div2/div1/div1/div2/div1/div1/div1/div1/div1', 'body1/div2/div1/div1/div2/div1/div1/div1/div1/div1/div1'], excalidraw: ['body1/div2/div1/div1/div2/div1/div1/div1/div1/div1/footer1/button1'] };
const load = (label, f) => {
  const d = JSON.parse(readFileSync(join(HERE, 'out', label, f), 'utf8'));
  const map = new Map();
  for (const [key, rec, cls] of d.els) map.set(key, { rec, cls });
  // the two builds may be served on different ports; a URL in a value must not count as a difference
  const host = (v) => (typeof v === 'string' ? stops(v.replace(/127\.0\.0\.1:\d+/g, 'HOST')) : v);
  const decode = (rec) => { const ids = d.recs[rec].split(',').map(Number); const o = {}; for (let i = 0; i < ids.length; i += 2) o[d.vals[ids[i]]] = host(d.vals[ids[i + 1]]); return o; };
  return { d, map, decode };
};
const files = (only.length ? only.map((o) => `${o}.json`) : readdirSync(join(HERE, 'out', A)).filter((f) => f.endsWith('.json') && f !== 'summary.json'));
let total = 0;
for (const f of files) {
  if (!existsSync(join(HERE, 'out', B, f))) { console.log(`${f}: missing in ${B}`); continue; }
  const a = load(A, f), b = load(B, f);
  const onlyA = [...a.map.keys()].filter((k) => !b.map.has(k));
  const onlyB = [...b.map.keys()].filter((k) => !a.map.has(k));
  const diffs = [];
  for (const [key, ea] of a.map) {
    const eb = b.map.get(key);
    if (!eb) continue;
    const ra = a.d.recs[ea.rec], rb = b.d.recs[eb.rec];
    // records index different value tables, so compare decoded
    const da = a.decode(ea.rec), db = b.decode(eb.rec);
    const props = new Set([...Object.keys(da), ...Object.keys(db)]);
    const changed = [];
    for (const p of props) if (!IGNORE.has(p) && da[p] !== db[p]) changed.push(`${p}: ${JSON.stringify(da[p])} -> ${JSON.stringify(db[p])}`);
    const noisy = (NOISE[f.split('.')[0]] || []).includes(key);
    if (changed.length && !noisy) diffs.push({ key, cls: eb.cls || ea.cls, changed });
    void ra; void rb;
  }
  total += diffs.length + onlyA.length + onlyB.length;
  console.log(`${f}: ${a.map.size} vs ${b.map.size} elements, ${diffs.length} differ, ${onlyA.length} only in ${A}, ${onlyB.length} only in ${B}`);
  for (const d of diffs.slice(0, Number(process.env.SHOW || 12))) console.log(`   ${d.key.slice(-90)} [${d.cls}]\n      ${d.changed.slice(0, 6).join('\n      ')}${d.changed.length > 6 ? `\n      ... ${d.changed.length - 6} more` : ''}`);
  for (const k of onlyA.slice(0, 3)) console.log(`   only ${A}: ${k.slice(-100)}`);
  for (const k of onlyB.slice(0, 3)) console.log(`   only ${B}: ${k.slice(-100)}`);
}
console.log(`TOTAL ${total}`);
process.exit(total ? 1 : 0);
