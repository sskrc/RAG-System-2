//! What runs inside the page a tab has loaded (`Runtime.evaluate`). Each is a
//! self-contained JavaScript function, sent as its source with its argument put in
//! only as JSON ([`call`]), never joined into the text: a selector or a typed text
//! that holds quotes or code is data. Each returns a JSON-able value.
//!
//! The page sees these run (they share its DOM and globals) and marks elements with
//! `data-rag-ref`; a page that wants to can lie to them, as it can to any reader.
//! Clicks and typing are not done here: the page is only asked where an element is
//! and whether something covers it, and the input goes in as the user's would
//! (`Input.dispatchMouseEvent`, `Input.insertText`).

use serde_json::Value;

/// The expression that calls `function` with `argument`.
pub fn call(function: &str, argument: &Value) -> String {
    format!("({function})({argument})")
}

/// Where the page is: readyState, address, title.
pub const WHERE: &str = r#"function () {
  return { state: document.readyState, url: location.href, title: document.title };
}"#;

/// What every script that finds an element starts with: the documents of the page
/// (the top one, the frames of its origin, every open shadow root), each with the offset
/// of its frame in the viewport (`roots()`), the frames of another origin it cannot read
/// (`foreign`), and the element a `{ref}` (the number a snapshot gave) or a `{selector}`
/// names, with its root (`find(arg)`).
macro_rules! documents {
    () => {
        r#"
  const foreign = [];
  const roots = () => {
    const out = [];
    const walk = (root, dx, dy, frame) => {
      out.push({ root, dx, dy, frame });
      for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) walk(el.shadowRoot, dx, dy, frame);
        if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
          let doc = null;
          try { doc = el.contentDocument; } catch (e) { doc = null; }
          const r = el.getBoundingClientRect();
          if (doc && doc.documentElement) walk(doc, dx + r.left + el.clientLeft, dy + r.top + el.clientTop, el.src || 'about:srcdoc');
          else foreign.push(el.src || el.getAttribute('src') || '(frame)');
        }
      }
    };
    walk(document, 0, 0, null);
    return out;
  };
  const find = (arg) => {
    const all = roots();
    for (const at of all) {
      let el = null;
      if (arg.ref !== undefined && arg.ref !== null) el = at.root.querySelector('[data-rag-ref="' + Number(arg.ref) + '"]');
      else if (arg.selector) {
        try { el = at.root.querySelector(arg.selector); } catch (e) { return { error: 'invalid selector' }; }
      }
      if (el) return { el, at };
    }
    return { error: 'no such element (take a new browser_snapshot: the numbers change when the page does)' };
  };
"#
    };
}

/// The text of the page and a numbered list of what can be clicked or typed into, with
/// each element's role and state (`{maxChars, maxElements, textOffset, elementOffset}`), the
/// frames of the page's origin and its open shadow roots included. The numbers are given to
/// every element at the first call (`textOffset` and `elementOffset` 0), and kept by the
/// calls that read on, so a number one call gave is the same element in the next. What a
/// password field holds is not read out.
pub const SNAPSHOT: &str = concat!(
    "function (arg) {",
    documents!(),
    r#"
  const maxChars = arg.maxChars, maxElements = arg.maxElements;
  const textOffset = arg.textOffset || 0, elementOffset = arg.elementOffset || 0;
  const renumber = !textOffset && !elementOffset;
  const all = roots();
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return false;
    const style = el.ownerDocument.defaultView.getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none';
  };
  const label = (el) => {
    let text = el.getAttribute('aria-label') || '';
    const by = el.getAttribute('aria-labelledby');
    if (!text && by) text = by.split(/\s+/).map((id) => { const named = el.ownerDocument.getElementById(id); return named ? named.innerText || named.textContent : ''; }).join(' ');
    if (!text && el.labels && el.labels.length) text = Array.from(el.labels).map((l) => l.innerText).join(' ');
    text = text || el.innerText || el.value || el.getAttribute('title') || el.getAttribute('alt') || '';
    return String(text).replace(/\s+/g, ' ').trim().slice(0, 120);
  };
  const implicit = (el) => {
    const tag = el.tagName.toLowerCase(), type = (el.getAttribute('type') || '').toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'button' || tag === 'summary') return 'button';
    if (tag === 'select') return el.multiple ? 'listbox' : 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'input') {
      if (['checkbox', 'radio', 'range'].includes(type)) return type === 'range' ? 'slider' : type;
      if (['button', 'submit', 'reset', 'image'].includes(type)) return 'button';
      return type === 'search' ? 'searchbox' : 'textbox';
    }
    if (el.isContentEditable) return 'textbox';
    return '';
  };
  const wanted = 'a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [role=checkbox], [role=radio], [role=switch], [role=tab], [role=menuitem], [role=option], [role=combobox], [role=textbox], [role=slider], [onclick], [contenteditable=""], [contenteditable=true], [tabindex]:not([tabindex="-1"])';
  let found = [];
  if (renumber) {
    for (const at of all) for (const old of at.root.querySelectorAll('[data-rag-ref]')) old.removeAttribute('data-rag-ref');
    let n = 0;
    for (const at of all) {
      for (const el of at.root.querySelectorAll(wanted)) {
        if (el.hasAttribute('data-rag-ref') || !visible(el)) continue;
        n += 1;
        el.setAttribute('data-rag-ref', String(n));
        found.push({ el, at, n });
      }
    }
  } else {
    for (const at of all) for (const el of at.root.querySelectorAll('[data-rag-ref]')) found.push({ el, at, n: Number(el.getAttribute('data-rag-ref')) });
    found.sort((a, b) => a.n - b.n);
  }
  const elements = found.slice(elementOffset, elementOffset + maxElements).map(({ el, at, n }) => {
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute('role') || implicit(el);
    const entry = { ref: n, tag, text: label(el) };
    if (role && role !== tag) entry.role = role;
    const type = el.getAttribute('type');
    if (type) entry.type = type;
    if (el.href) entry.href = String(el.href);
    if (el.name) entry.name = String(el.name);
    if (el.placeholder) entry.placeholder = String(el.placeholder);
    if ('value' in el && el.value && type !== 'password' && tag !== 'button' && tag !== 'select') entry.value = String(el.value).slice(0, 200);
    if (tag === 'select' && el.selectedOptions && el.selectedOptions.length) entry.value = Array.from(el.selectedOptions).map((o) => (o.label || o.text).trim()).join(', ').slice(0, 200);
    const states = [];
    const aria = (name) => el.getAttribute('aria-' + name);
    if (el.checked === true || aria('checked') === 'true') states.push('checked');
    if (aria('selected') === 'true') states.push('selected');
    if (aria('expanded') === 'true') states.push('expanded');
    if (aria('expanded') === 'false') states.push('collapsed');
    if (el.disabled || aria('disabled') === 'true') states.push('disabled');
    if (el.required || aria('required') === 'true') states.push('required');
    if (aria('pressed') === 'true') states.push('pressed');
    if (states.length) entry.states = states;
    if (at.frame) entry.frame = at.frame;
    if (at.root.host) entry.shadow = true;
    return entry;
  });
  let text = (document.body && document.body.innerText) || '';
  for (const at of all) {
    if (at.frame && at.root.body) text += '\n\n--- frame ' + at.frame + ' ---\n' + at.root.body.innerText;
  }
  return {
    url: location.href,
    title: document.title,
    text: text.slice(textOffset, textOffset + maxChars),
    textOffset,
    totalChars: text.length,
    truncated: textOffset + maxChars < text.length,
    elements,
    elementOffset,
    totalElements: found.length,
    moreElements: Math.max(0, found.length - elementOffset - elements.length),
    foreignFrames: foreign.slice(0, 10),
  };
}"#
);

/// The element `{ref}` or `{selector}` names (in a frame of the page's origin or a shadow
/// root too), brought into view: where its middle is (CSS pixels of the viewport) and
/// whether something else is on top of it there (asked of its own document). `{focus: true}`
/// also focuses it and selects what it holds (for typing); `{focusAny}` focuses whatever it is;
/// `{noScroll}` leaves the page where it is.
pub const LOCATE: &str = concat!(
    "function (arg) {",
    documents!(),
    r#"
  const hit = find(arg);
  if (hit.error) return { ok: false, error: hit.error };
  const el = hit.el, at = hit.at;
  if (!arg.noScroll) el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  const r = el.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return { ok: false, error: 'the element is not shown' };
  const view = el.ownerDocument.defaultView;
  const lx = Math.min(Math.max(r.left + r.width / 2, 0), view.innerWidth - 1);
  const ly = Math.min(Math.max(r.top + r.height / 2, 0), view.innerHeight - 1);
  // The frame may have moved with the scroll: its offset again.
  let dx = 0, dy = 0;
  if (at.frame) {
    const again = roots().find((other) => other.root === at.root || (other.root.contains && other.root.contains(el)));
    if (again) { dx = again.dx; dy = again.dy; } else { dx = at.dx; dy = at.dy; }
  }
  const x = lx + dx, y = ly + dy;
  const covering = (at.root.elementFromPoint ? at.root : el.ownerDocument).elementFromPoint(lx, ly);
  const text = (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  const result = { ok: true, x, y, tag: el.tagName.toLowerCase(), text };
  if (covering && covering !== el && !el.contains(covering) && !covering.contains(el)) {
    result.coveredBy = covering.tagName.toLowerCase() + (covering.id ? '#' + covering.id : '');
  }
  if (el.disabled) result.disabled = true;
  if (arg.focusAny) el.focus();
  if (arg.focus) {
    const editable = el.isContentEditable || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA';
    if (!editable) return { ok: false, error: 'the element takes no text' };
    el.focus();
    if (el.select) el.select();
    else if (el.isContentEditable) {
      const range = el.ownerDocument.createRange();
      range.selectNodeContents(el);
      const selection = view.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    }
    result.password = el.type === 'password';
  }
  return result;
}"#
);

/// What the focused field holds now (not a password's).
pub const FOCUSED_VALUE: &str = r#"function () {
  const el = document.activeElement;
  if (!el || !('value' in el) || el.type === 'password') return null;
  return String(el.value).slice(0, 200);
}"#;

/// Where the caret of the focused field is, in the viewport's CSS pixels (`{x, y, h}`), or
/// null when nothing that takes text has the focus. A text field's caret is measured on a copy
/// of it laid out the same way (the browser tells no caret's place in an `<input>`).
pub const CARET: &str = r#"function () {
  let doc = document;
  let el = doc.activeElement;
  let dx = 0, dy = 0;
  // Into the frames of this origin that hold the focus.
  while (el && el.tagName === 'IFRAME') {
    let inner = null;
    try { inner = el.contentDocument; } catch (e) { inner = null; }
    if (!inner) break;
    const box = el.getBoundingClientRect();
    dx += box.left; dy += box.top;
    doc = inner; el = inner.activeElement;
  }
  if (!el || el === doc.body) return null;
  const view = doc.defaultView;
  if (el.isContentEditable) {
    const selection = view.getSelection();
    if (selection && selection.rangeCount) {
      const range = selection.getRangeAt(0).cloneRange();
      range.collapse(false);
      let r = range.getClientRects()[0] || range.getBoundingClientRect();
      if (!r || (r.height === 0 && r.left === 0 && r.top === 0)) r = el.getBoundingClientRect();
      return { x: r.left + dx, y: r.top + dy, h: r.height || 16 };
    }
  }
  const typed = el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && /^(text|search|email|url|tel|password|number|)$/.test(el.type || ''));
  if (!typed) return null;
  const style = view.getComputedStyle(el);
  const box = el.getBoundingClientRect();
  const copy = doc.createElement('div');
  for (const name of ['boxSizing', 'width', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'lineHeight', 'textTransform', 'textIndent', 'wordSpacing', 'tabSize']) copy.style[name] = style[name];
  copy.style.position = 'absolute';
  copy.style.visibility = 'hidden';
  copy.style.top = '0';
  copy.style.left = '-9999px';
  copy.style.whiteSpace = el.tagName === 'TEXTAREA' ? 'pre-wrap' : 'pre';
  copy.style.overflowWrap = 'break-word';
  const at = typeof el.selectionEnd === 'number' ? el.selectionEnd : (el.value || '').length;
  copy.textContent = (el.type === 'password' ? '•'.repeat(at) : (el.value || '').slice(0, at));
  const mark = doc.createElement('span');
  mark.textContent = '\u200b';
  copy.appendChild(mark);
  doc.body.appendChild(copy);
  const lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2 || 16;
  const left = mark.offsetLeft - el.scrollLeft;
  const top = el.tagName === 'TEXTAREA' ? mark.offsetTop - el.scrollTop : (box.height - lineHeight) / 2 - parseFloat(style.borderTopWidth || '0');
  copy.remove();
  const x = Math.min(Math.max(box.left + left, box.left), box.right - 1);
  const y = Math.min(Math.max(box.top + top, box.top), box.bottom - 1);
  return { x: x + dx, y: y + dy, h: Math.min(lineHeight, box.height || lineHeight) };
}"#;

/// Chooses an option of the `<select>` `{ref}` or `{selector}` names by its value or its
/// label (`{value?, label?}`), as a user's choice would (input and change are fired).
pub const SELECT: &str = concat!(
    "function (arg) {",
    documents!(),
    r#"
  const hit = find(arg);
  if (hit.error) return { ok: false, error: hit.error };
  const el = hit.el;
  if (el.tagName !== 'SELECT') return { ok: false, error: 'the element is no <select> (a list the page draws itself is opened with browser_click, and its item clicked)' };
  if (el.disabled) return { ok: false, error: 'the element is disabled' };
  const options = Array.from(el.options);
  const norm = (text) => String(text || '').replace(/\s+/g, ' ').trim();
  let chosen = null;
  if (arg.value !== undefined && arg.value !== null) chosen = options.find((o) => o.value === String(arg.value));
  if (!chosen && arg.label) chosen = options.find((o) => norm(o.label || o.text) === norm(arg.label)) || options.find((o) => norm(o.label || o.text).includes(norm(arg.label)));
  if (!chosen) return { ok: false, error: 'no such option; the options are: ' + options.slice(0, 30).map((o) => norm(o.label || o.text) + ' (' + o.value + ')').join(', ') };
  el.focus();
  el.value = chosen.value;
  chosen.selected = true;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return { ok: true, value: chosen.value, label: norm(chosen.label || chosen.text) };
}"#
);

/// Whether the page has `{text}` in its words, or an element `{selector}`.
pub const PRESENT: &str = r#"function (arg) {
  if (arg.selector) {
    try { return !!document.querySelector(arg.selector); } catch (e) { return false; }
  }
  if (arg.text) return ((document.body && document.body.innerText) || '').includes(arg.text);
  return document.readyState === 'complete';
}"#;

/// Scrolls the page (`{direction, amount}`).
pub const SCROLL: &str = r#"function (arg) {
  const before = window.scrollY;
  if (arg.direction === 'top') window.scrollTo(0, 0);
  else if (arg.direction === 'bottom') window.scrollTo(0, document.documentElement.scrollHeight);
  else window.scrollBy(0, (arg.direction === 'up' ? -1 : 1) * arg.amount);
  return { scrollY: window.scrollY, moved: window.scrollY !== before, scrollHeight: document.documentElement.scrollHeight, viewportHeight: window.innerHeight };
}"#;

/// The words of a design's sheets lifted out as text boxes, for an editable PPTX
/// (`{maxBoxes, maxChars}`; design-export-editable-pptx-2026-11-30.md). Each block's
/// inline words that Chromium drew are one box: its place in the document, its alignment,
/// whether it was one line, its line pitch, and its runs (size, weight, slant, lines,
/// colour, font, spacing, raise). The words lifted are then hidden in the page (a
/// highlight that paints them clear, their shadow and outline off), so a picture taken
/// after has all but them: each word is in the picture or in a box, not both. Words a box
/// cannot draw as they are (turned, upright, filtered, blended, a background in their
/// shape, in an SVG, ruby) stay in the picture, as do list markers and generated content.
pub const LIFT_WORDS: &str = r#"function (arg) {
  const MAX_BOXES = arg.maxBoxes, MAX_CHARS = arg.maxChars, MAX_RUNS = arg.maxRuns, MAX_RUN_CHARS = arg.maxRunChars;
  const found = [...document.querySelectorAll('[data-design-page]')];
  const roots = found.length ? found : document.body ? [document.body] : [];
  const SKIPPED = new Set(['script', 'style', 'noscript', 'template', 'svg', 'canvas', 'video', 'audio', 'iframe', 'object', 'embed', 'img', 'picture', 'input', 'textarea', 'select', 'math', 'ruby', 'head']);
  const paint = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const colors = new Map();
  const colorOf = (css) => {
    if (colors.has(css)) return colors.get(css);
    paint.clearRect(0, 0, 1, 1);
    paint.fillStyle = '#000';
    paint.fillStyle = css;
    paint.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = paint.getImageData(0, 0, 1, 1).data;
    const value = { hex: [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join(''), alpha: a / 255 };
    colors.set(css, value);
    return value;
  };
  const px = (value) => { const n = parseFloat(value); return Number.isFinite(n) ? n : 0; };
  const turned = (style) => {
    if (style.rotate && style.rotate !== 'none') return true;
    if (style.transform && style.transform !== 'none') {
      const m = new DOMMatrixReadOnly(style.transform);
      if (Math.abs(m.b) > 1e-6 || Math.abs(m.c) > 1e-6 || !m.is2D) return true;
    }
    return false;
  };
  // What keeps an element's words in the picture: they are drawn in a way a text box is not.
  const keeps = (style) => turned(style) || (style.writingMode && !style.writingMode.startsWith('horizontal'))
    || (style.filter && style.filter !== 'none') || (style.mixBlendMode && style.mixBlendMode !== 'normal')
    || style.webkitBackgroundClip === 'text' || style.backgroundClip === 'text'
    || style.textOverflow === 'ellipsis' || (style.webkitLineClamp && style.webkitLineClamp !== 'none');
  const lifted = [];
  const marked = [];
  let boxes = 0, chars = 0;
  const caseOf = (text, transform) => {
    if (transform === 'uppercase') return text.toUpperCase();
    if (transform === 'lowercase') return text.toLowerCase();
    if (transform === 'capitalize') return text.replace(/(^|\s)(\S)/g, (_, space, first) => space + first.toUpperCase());
    return text;
  };
  const collapsed = (text, space) => {
    if (space === 'pre' || space === 'pre-wrap' || space === 'break-spaces') return text.replace(/\r\n?/g, '\n');
    if (space === 'pre-line') return text.replace(/\r\n?/g, '\n').replace(/[ \t\f]+/g, ' ').replace(/ ?\n ?/g, '\n');
    return text.replace(/[ \t\n\r\f]+/g, ' ');
  };
  const sheets = roots.map((root) => {
    const r = root.getBoundingClientRect();
    // Without sheets the page is one, as Tab::sheets measures it: the whole document.
    const d = document.documentElement;
    const area = found.length ? [r.left + scrollX, r.top + scrollY, r.width, r.height]
      : [0, 0, Math.max(d.scrollWidth, innerWidth), Math.max(d.scrollHeight, document.body.scrollHeight, 1)];
    const out = [];
    let kept = false, opacity = 1;
    for (let up = root; up && up.nodeType === 1; up = up.parentElement) {
      const style = getComputedStyle(up);
      opacity *= px(style.opacity);
      if (keeps(style)) kept = true;
    }
    const inside = (u) => u.r > area[0] - scrollX - 1 && u.l < area[0] - scrollX + area[2] + 1 && u.b > area[1] - scrollY - 1 && u.t < area[1] - scrollY + area[3] + 1;
    const block = (el, ctx) => {
      let seg = null;
      const start = () => ({ runs: [], rects: [], ranges: [], parents: new Set(), lineHeights: [] });
      const finish = () => {
        const done = seg;
        seg = null;
        if (!done || !done.runs.some((run) => run.text && run.text.trim())) return;
        if (boxes >= MAX_BOXES) return;
        // The words as drawn: the spaces at the ends of the box and doubled between runs go.
        const runs = [];
        for (const run of done.runs) {
          if (run.br) { runs.push(run); continue; }
          let text = run.text;
          const last = runs[runs.length - 1];
          if ((!last || last.br || /[ \n]$/.test(last.text)) && run.space !== 'pre' && run.space !== 'pre-wrap' && run.space !== 'break-spaces') text = text.replace(/^ +/, '');
          if (text) runs.push({ ...run, text });
        }
        while (runs.length && !runs[runs.length - 1].br && runs[runs.length - 1].text.trim() === '') runs.pop();
        while (runs.length && runs[runs.length - 1].br) runs.pop();
        if (runs.length && !runs[runs.length - 1].br) runs[runs.length - 1].text = runs[runs.length - 1].text.replace(/ +$/, '');
        const words = runs.reduce((n, run) => n + (run.text ? run.text.length : 1), 0);
        // A box too big to write stays in the picture whole: none of it is hidden.
        if (!words || chars + words > MAX_CHARS || runs.length > MAX_RUNS || runs.some((run) => run.text && run.text.length > MAX_RUN_CHARS)) return;
        const u = { l: Infinity, t: Infinity, r: -Infinity, b: -Infinity };
        for (const rect of done.rects) {
          u.l = Math.min(u.l, rect.left); u.t = Math.min(u.t, rect.top);
          u.r = Math.max(u.r, rect.right); u.b = Math.max(u.b, rect.bottom);
        }
        if (!(u.r > u.l && u.b > u.t) || !inside(u)) return;
        // Lines: the rects whose middles are within half a line of each other are one.
        const middles = done.rects.map((rect) => [(rect.top + rect.bottom) / 2, rect.bottom - rect.top]).sort((a, b) => a[0] - b[0]);
        const lines = [];
        for (const [middle, height] of middles) {
          const line = lines[lines.length - 1];
          if (line && middle - line.middle < Math.max(line.height, height) / 2) { line.height = Math.max(line.height, height); continue; }
          lines.push({ middle, height });
        }
        const style = getComputedStyle(el);
        const box = el.getBoundingClientRect();
        const scale = el.offsetWidth > 0 ? box.width / el.offsetWidth : 1;
        const given = done.lineHeights.length ? Math.max(...done.lineHeights) * scale : 0;
        const line = lines.length > 1 ? (lines[lines.length - 1].middle - lines[0].middle) / (lines.length - 1) : given;
        let left = u.l, right = u.r, wrap = false;
        if (lines.length > 1) {
          wrap = true;
          left = Math.min(u.l, box.left + (px(style.borderLeftWidth) + px(style.paddingLeft)) * scale);
          right = Math.max(u.r, box.right - (px(style.borderRightWidth) + px(style.paddingRight)) * scale);
        }
        // The box holds whole lines: half the leading above the first glyphs and below the last.
        const first = lines[0].height, lead = line > first ? (line - first) / 2 : 0;
        const align = ({ center: 'ctr', right: 'r', end: 'r', justify: 'just', '-webkit-center': 'ctr', '-webkit-right': 'r' })[style.textAlign] || 'l';
        for (const run of runs) { run.size *= scale; if (!run.br) run.spacing *= scale; }
        out.push({ area: [left + scrollX, u.t - lead + scrollY, right - left, u.b - u.t + 2 * lead], align, wrap, line: line > 0 ? line : null, runs: runs.map(({ space, ...run }) => run) });
        boxes += 1;
        chars += words;
        lifted.push(...done.ranges);
        for (const parent of done.parents) marked.push(parent);
      };
      const text = (node, ctx) => {
        if (ctx.kept) return;
        const parent = node.parentElement;
        const style = getComputedStyle(parent);
        if (style.visibility !== 'visible') return;
        const range = new Range();
        range.selectNodeContents(node);
        const rects = [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);
        if (!rects.length) return;
        const fill = colorOf(style.webkitTextFillColor || style.color);
        const alpha = fill.alpha * ctx.opacity;
        if (alpha < 0.02) return;
        const words = caseOf(collapsed(node.data, style.whiteSpace), style.textTransform);
        if (!words) return;
        if (!seg) seg = start();
        const lineHeight = style.lineHeight === 'normal' ? 0 : px(style.lineHeight);
        if (lineHeight) seg.lineHeights.push(lineHeight);
        const lines = words.split('\n');
        lines.forEach((piece, at) => {
          if (at > 0) seg.runs.push({ br: true, size: px(style.fontSize) });
          if (!piece) return;
          seg.runs.push({
            text: piece,
            space: style.whiteSpace,
            // A raised run is written at its line's size: PowerPoint makes it smaller itself.
            size: ctx.shift ? ctx.shiftSize : px(style.fontSize),
            bold: (parseInt(style.fontWeight, 10) || 400) >= 600,
            italic: style.fontStyle !== 'normal',
            underline: ctx.underline || style.textDecorationLine.includes('underline'),
            strike: ctx.strike || style.textDecorationLine.includes('line-through'),
            color: fill.hex,
            alpha,
            font: style.fontFamily,
            spacing: style.letterSpacing === 'normal' ? 0 : px(style.letterSpacing),
            shift: ctx.shift,
          });
        });
        seg.rects.push(...rects);
        seg.ranges.push(range);
        seg.parents.add(parent);
      };
      const walk = (node, ctx) => {
        for (const child of node.childNodes) {
          if (boxes >= MAX_BOXES) return;
          if (child.nodeType === 3) { text(child, ctx); continue; }
          if (child.nodeType !== 1) continue;
          const name = child.localName;
          if (SKIPPED.has(name)) continue;
          if (name === 'br') {
            if (seg) seg.runs.push({ br: true, size: px(getComputedStyle(child).fontSize) });
            continue;
          }
          const style = getComputedStyle(child);
          if (style.display === 'none') continue;
          const line = style.textDecorationLine || '';
          const align = style.verticalAlign;
          const inner = {
            kept: ctx.kept || keeps(style),
            opacity: ctx.opacity * px(style.opacity),
            underline: ctx.underline || line.includes('underline'),
            strike: ctx.strike || line.includes('line-through'),
            shift: align === 'super' ? 30 : align === 'sub' ? -25 : ctx.shift,
            shiftSize: align === 'super' || align === 'sub' ? px(getComputedStyle(node).fontSize) : ctx.shiftSize,
          };
          if (style.display === 'inline' || style.display === 'contents') { walk(child, inner); continue; }
          finish();
          block(child, { ...inner, underline: false, strike: false, shift: 0, shiftSize: 0 });
        }
      };
      walk(el, ctx);
      finish();
    };
    block(root, { kept, opacity, underline: false, strike: false, shift: 0, shiftSize: 0 });
    return { area, boxes: out };
  });
  if (lifted.length) {
    CSS.highlights.set('rag-lifted', new Highlight(...lifted));
    for (const el of marked) el.setAttribute('data-rag-lifted', '');
    const hide = new CSSStyleSheet();
    hide.replaceSync('::highlight(rag-lifted) { color: transparent; -webkit-text-fill-color: transparent; text-decoration-color: transparent; text-shadow: none; } [data-rag-lifted] { text-shadow: none !important; -webkit-text-stroke-width: 0 !important; }');
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, hide];
  }
  return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(sheets))));
}"#;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn an_argument_is_put_in_as_json_alone() {
        let argument = json!({"selector": "a[title='x'] \"</script>\u{2028}`${x}`", "focus": true});
        let expression = call(LOCATE, &argument);
        assert_eq!(expression, format!("({LOCATE})({})", serde_json::to_string(&argument).unwrap()));
        let parsed: Value = serde_json::from_str(expression.strip_prefix(&format!("({LOCATE})(")).unwrap().strip_suffix(')').unwrap()).unwrap();
        assert_eq!(parsed, argument, "the argument arrives as the value it was");
    }
}
