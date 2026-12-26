// What DESIGN.md says that a picture hides and a ruler does not: measured in the
// page, after the scene has settled. screens.mjs runs it on every scene it
// takes and prints what it finds; the picture still has to be looked at.
//
//   overflow  the page scrolls sideways, or a control is drawn past the edge
//             (of the window, or of a box that cuts it off)
//   uneven    two controls side by side whose heights differ by 1 to 3px: not
//             a hierarchy, a drift
//   type      text at a size that is no step of the scale, or a control in the
//             browser's own face
//   small     a control under 24px both ways, or under 24px high on a phone
//
// The file's own content (a rendered document, a drawing, an editor, a map) is
// not the app's to lay out, and is left out.
const TYPE_STEPS = [10, 12, 14, 16, 20, 24, 32];
const CONTENT = ['.growi-markdown', '.chat-md', '.monaco-editor', '.katex', '.leaflet-container', '.excalidraw', 'svg', 'iframe', '[data-design-content]'].join(',');

export const MEASURE = `(() => {
  const STEPS = ${JSON.stringify(TYPE_STEPS)}, CONTENT = ${JSON.stringify(CONTENT)};
  const phone = matchMedia('(max-width: 768px)').matches;
  const found = { overflow: [], uneven: [], type: [], small: [] };
  const name = (el) => (el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || '').trim().slice(0, 24)
    + ' <' + el.tagName.toLowerCase() + '.' + String(el.className.baseVal ?? el.className).split(' ').slice(0, 2).join('.') + '>';
  const add = (kind, text) => { if (!found[kind].includes(text)) found[kind].push(text); };
  const seen = (el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const scrolls = (el) => { for (let p = el.parentElement; p; p = p.parentElement) { if (/auto|scroll|hidden|clip/.test(getComputedStyle(p).overflowX)) return p !== document.body && p !== document.documentElement; } return false; };
  const over = document.documentElement.scrollWidth - innerWidth;
  if (over > 0) add('overflow', 'the page is ' + over + 'px too wide');
  const controls = [...document.querySelectorAll('button, input, select, textarea, a[href], [role=button], [role=tab]')]
    .filter((el) => seen(el) && !el.closest(CONTENT) && !['checkbox', 'radio', 'range', 'file', 'hidden', 'color'].includes(el.type));
  const box = new Map(controls.map((el) => [el, el.getBoundingClientRect()]));
  // Cut off by a box that neither scrolls nor grows: a slider that runs out of its bar.
  for (const el of [...controls, ...[...document.querySelectorAll('input[type=range]')].filter((n) => seen(n) && !n.closest(CONTENT))]) {
    let p = el.parentElement;
    while (p && getComputedStyle(p).overflowX === 'visible') p = p.parentElement;
    if (!p || p === document.body || !/hidden|clip/.test(getComputedStyle(p).overflowX)) continue;
    const r = el.getBoundingClientRect(), edge = p.getBoundingClientRect();
    if (r.width > 2 && r.left < edge.right && r.right > edge.right + 2) add('overflow', name(el) + ' is cut off by ' + Math.round(r.right - edge.right) + 'px');
  }
  for (const el of controls) {
    const r = box.get(el), cs = getComputedStyle(el);
    if (r.width < 2 || r.height < 2) continue;
    if ((r.right > innerWidth + 1 || r.left < -1) && !scrolls(el)) add('overflow', name(el));
    if (cs.display !== 'inline' && r.height < 24 && (phone || r.width < 24)) add('small', name(el) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height));
    if (/^Arial\\b/.test(cs.fontFamily)) add('type', name(el) + ' in Arial');
    // Its neighbour on the row: the next control of the same parent, or of the next cell.
    let next = el.nextElementSibling ?? el.parentElement?.nextElementSibling;
    if (next && !box.has(next)) next = [...next.querySelectorAll('*')].find((n) => box.has(n));
    if (next && box.has(next) && el.tagName !== 'TEXTAREA' && next.tagName !== 'TEXTAREA') {
      const n = box.get(next), gap = Math.abs(n.height - r.height);
      const sameRow = Math.abs((n.top + n.bottom) / 2 - (r.top + r.bottom) / 2) < 6 && n.left >= r.right - 1 && n.left - r.right < 40;
      if (sameRow && gap >= 0.75 && gap <= 3.5) add('uneven', name(el) + ' ' + r.height.toFixed(1) + ' | ' + name(next) + ' ' + n.height.toFixed(1));
    }
  }
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node.parentElement;
    if (!node.data.trim() || !el || el.closest(CONTENT) || el.closest('script, style') || !seen(el)) continue;
    const size = parseFloat(getComputedStyle(el).fontSize);
    if (!STEPS.some((step) => Math.abs(step - size) < 0.05)) add('type', name(el) + ' ' + size + 'px');
  }
  return JSON.stringify(found);
})()`;

export const report = (found) => Object.entries(found).flatMap(([kind, list]) => list.map((text) => `${kind}: ${text}`));
