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
/// (`foreign`), the element a `{ref}` (the number a snapshot gave) or a `{selector}`
/// names, with its root (`find(arg)`: one element, or why not), and an element's role and
/// name as the snapshot words them (`roleOf`, `nameOf`): one reckoning, so what a card shows
/// of an element and what is found when it runs are told alike (browser-tools-vs-playwright-mcp-2026-12-11.md K8).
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
    const byRef = arg.ref !== undefined && arg.ref !== null;
    const hits = [];
    for (const at of roots()) {
      let found = [];
      if (byRef) found = at.root.querySelectorAll('[data-rag-ref="' + Number(arg.ref) + '"]');
      else if (arg.selector) {
        try { found = at.root.querySelectorAll(arg.selector); } catch (e) { return { error: 'セレクタの書き方が正しくありません: ' + arg.selector, reason: 'invalid' }; }
      }
      for (const el of found) hits.push({ el, at });
    }
    if (!hits.length) {
      return byRef
        ? { error: 'e' + Number(arg.ref) + ' は今のページにありません (ページが変わったか、要素が消えました)。browser_snapshot で番号を取り直してください', reason: 'missing' }
        : { error: 'セレクタ「' + arg.selector + '」に当たる要素がありません', reason: 'missing' };
    }
    if (hits.length > 1) {
      return byRef
        ? { error: 'e' + Number(arg.ref) + ' が ' + hits.length + ' 個の要素にあります (ページが要素を写しました)。browser_snapshot で番号を取り直してください', reason: 'ambiguous' }
        : { error: 'セレクタが ' + hits.length + ' 件に当たりました。browser_snapshot の ref_id で指してください', reason: 'ambiguous' };
    }
    return hits[0];
  };
  const words = (text) => String(text || '').replace(/\s+/g, ' ').trim();
  const textOf = (el) => words(typeof el.innerText === 'string' ? el.innerText : el.textContent);
  const roleOf = (el) => {
    const explicit = words(el.getAttribute('role')).split(' ')[0].toLowerCase();
    if (explicit === 'none' || explicit === 'presentation') return 'generic';
    if (explicit) return explicit;
    const tag = el.localName, type = (el.getAttribute('type') || 'text').toLowerCase();
    if (/^h[1-6]$/.test(tag)) return 'heading';
    switch (tag) {
      case 'a': case 'area': return el.hasAttribute('href') ? 'link' : 'generic';
      case 'button': case 'summary': return 'button';
      case 'select': return el.multiple || el.size > 1 ? 'listbox' : 'combobox';
      case 'textarea': return 'textbox';
      case 'input':
        if (type === 'checkbox' || type === 'radio') return type;
        if (type === 'range') return 'slider';
        if (type === 'number') return 'spinbutton';
        if (['button', 'submit', 'reset', 'image', 'file', 'color'].includes(type)) return 'button';
        if (type === 'search') return el.list ? 'combobox' : 'searchbox';
        return el.list ? 'combobox' : 'textbox';
      case 'ul': case 'ol': case 'menu': return 'list';
      case 'li': return 'listitem';
      case 'table': return 'table';
      case 'tr': return 'row';
      case 'td': return 'cell';
      case 'th': return el.getAttribute('scope') === 'row' ? 'rowheader' : 'columnheader';
      case 'img': return el.getAttribute('alt') === '' ? 'generic' : 'img';
      case 'svg': return el.getAttribute('aria-label') || el.querySelector(':scope > title') ? 'img' : 'generic';
      case 'dialog': return 'dialog';
      case 'nav': return 'navigation';
      case 'main': return 'main';
      case 'header': return 'banner';
      case 'footer': return 'contentinfo';
      case 'aside': return 'complementary';
      case 'form': return 'form';
      case 'p': return 'paragraph';
      case 'hr': return 'separator';
      case 'progress': return 'progressbar';
      case 'fieldset': case 'details': case 'optgroup': return 'group';
      case 'option': return 'option';
      case 'article': return 'article';
      case 'section': return el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby') ? 'region' : 'generic';
      case 'blockquote': return 'blockquote';
      case 'iframe': case 'frame': return 'iframe';
    }
    if (el.isContentEditable && !(el.parentElement && el.parentElement.isContentEditable)) return 'textbox';
    return 'generic';
  };
  const FROM_CONTENT = new Set(['button', 'link', 'heading', 'cell', 'gridcell', 'columnheader', 'rowheader', 'option', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'treeitem', 'checkbox', 'radio', 'switch', 'tooltip', 'row', 'generic']);
  const nameOf = (el, role) => {
    let text = '';
    const by = el.getAttribute('aria-labelledby');
    if (by) {
      const home = el.getRootNode && el.getRootNode().getElementById ? el.getRootNode() : el.ownerDocument;
      text = words(by.split(/\s+/).map((id) => { const named = home.getElementById(id); return named ? textOf(named) : ''; }).join(' '));
    }
    if (!text) text = words(el.getAttribute('aria-label'));
    if (!text && el.labels && el.labels.length) text = words(Array.from(el.labels).map(textOf).join(' '));
    if (!text && el.localName === 'input' && ['button', 'submit', 'reset'].includes(el.type)) text = words(el.value);
    if (!text && (el.localName === 'img' || el.localName === 'area' || (el.localName === 'input' && el.type === 'image'))) text = words(el.getAttribute('alt'));
    if (!text && el.localName === 'svg') { const title = el.querySelector(':scope > title'); text = title ? words(title.textContent) : ''; }
    if (!text && FROM_CONTENT.has(role)) {
      text = textOf(el);
      if (!text) { const inner = el.querySelector('[aria-label], img[alt]'); if (inner) text = words(inner.getAttribute('aria-label') || inner.getAttribute('alt')); }
    }
    if (!text) text = words(el.getAttribute('title'));
    if (!text && ['textbox', 'searchbox', 'combobox', 'spinbutton'].includes(role)) text = words(el.getAttribute('placeholder') || el.getAttribute('aria-placeholder'));
    return text.slice(0, 120);
  };
"#
    };
}

/// The page as a tree of what it shows (`{firstRef, maxNodes}`): each element its role, name,
/// states and, for what can be clicked or typed into, a number (`ref`); the text between
/// (browser-tools-vs-playwright-mcp-2026-12-11.md K1, K2). The frames of the page's origin are
/// under their `iframe`, an open shadow root in its host's place. What is not shown
/// (`display:none`, `visibility:hidden`, `aria-hidden`, `inert`) is left out; an element with
/// no role of its own and no number gives its place to what it holds.
///
/// A number stays on its element (`data-rag-ref`, with the role and name it was given for in
/// `data-rag-sig`) for the tab's life: an element without one, or whose role or name changed,
/// is given the next from `firstRef`, and `nextRef` says where the next call goes on. A number
/// is never given twice, so one read before is either its element still or no element at all.
/// That holds while each number is on one element the tab gave it to: a number found on two
/// (a page that copied an element) or not the tab's (`firstRef` and above, or none) is taken
/// off first, and the element given a new one. What a password field holds is not read out.
pub const SNAPSHOT: &str = concat!(
    "function (arg) {",
    documents!(),
    r#"
  const firstRef = arg.firstRef, maxNodes = arg.maxNodes;
  let nextRef = firstRef;
  const seen = new Map();
  for (const at of roots()) for (const el of at.root.querySelectorAll('[data-rag-ref]')) {
    const value = el.getAttribute('data-rag-ref');
    seen.set(value, (seen.get(value) || []).concat([el]));
  }
  for (const [value, els] of seen) {
    const n = Number(value);
    if (els.length > 1 || !Number.isInteger(n) || n < 1 || n >= firstRef || String(n) !== value) {
      for (const el of els) { el.removeAttribute('data-rag-ref'); el.removeAttribute('data-rag-sig'); }
    }
  }
  foreign.length = 0;
  const SKIP = new Set(['script', 'style', 'noscript', 'template', 'head', 'meta', 'link', 'title', 'base']);
  const WANTED = 'a[href], button, input:not([type=hidden]), select, textarea, summary, [onclick], [contenteditable=""], [contenteditable=true], [tabindex]:not([tabindex="-1"])';
  const INTERACTIVE = new Set(['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'combobox', 'textbox', 'searchbox', 'spinbutton', 'slider', 'listbox', 'treeitem', 'gridcell', 'row']);
  const CHECKS = new Set(['checkbox', 'radio', 'switch', 'menuitemcheckbox', 'menuitemradio']);
  const VALUED = new Set(['textbox', 'searchbox', 'spinbutton', 'slider', 'combobox']);
  let count = 0, cut = false;
  const statesOf = (el, role) => {
    const out = [];
    const aria = (name) => el.getAttribute('aria-' + name);
    if (CHECKS.has(role)) {
      if (el.indeterminate === true || aria('checked') === 'mixed') out.push('checked=mixed');
      else if (el.checked === true || aria('checked') === 'true') out.push('checked');
    }
    if (aria('selected') === 'true' || (el.localName === 'option' && el.selected)) out.push('selected');
    if (aria('expanded') === 'true') out.push('expanded');
    if ((el.matches && el.matches(':disabled')) || aria('disabled') === 'true') out.push('disabled');
    if (el.required === true || aria('required') === 'true') out.push('required');
    if (aria('pressed') === 'true') out.push('pressed');
    else if (aria('pressed') === 'mixed') out.push('pressed=mixed');
    if (role === 'heading') out.push('level=' + (Number(aria('level')) || Number((el.localName.match(/^h([1-6])$/) || [])[1]) || 2));
    return out;
  };
  // Text runs side by side are one: an inline element that gave up its place leaves its words beside the rest.
  const merged = (items) => {
    const out = [];
    for (const item of items) {
      if (typeof item === 'string' && typeof out[out.length - 1] === 'string') out[out.length - 1] = (out[out.length - 1] + ' ' + item).slice(0, 2000);
      else out.push(typeof item === 'string' ? item.slice(0, 2000) : item);
    }
    return out;
  };
  const walkChildren = (parent, shown, pointer) => {
    let nodes = parent.shadowRoot ? parent.shadowRoot.childNodes : parent.childNodes;
    if (parent.localName === 'slot') { const assigned = parent.assignedNodes({ flatten: true }); if (assigned.length) nodes = assigned; }
    const items = [];
    for (const child of nodes) {
      if (count >= maxNodes) { cut = true; break; }
      if (child.nodeType === 3) {
        const text = shown ? words(child.data) : '';
        if (text) { count += 1; items.push(text); }
      } else if (child.nodeType === 1) {
        for (const item of walk(child, shown, pointer)) items.push(item);
      }
    }
    return merged(items);
  };
  const walk = (el, shown, parentPointer) => {
    if (SKIP.has(el.localName) || el.getAttribute('aria-hidden') === 'true' || el.hasAttribute('inert')) return [];
    const style = el.ownerDocument.defaultView.getComputedStyle(el);
    if (style.display === 'none') return [];
    count += 1;
    const visible = style.visibility === 'visible';
    const role = roleOf(el);
    const pointer = style.cursor === 'pointer';
    let children;
    if (el.localName === 'iframe' || el.localName === 'frame') {
      let doc = null;
      try { doc = el.contentDocument; } catch (e) { doc = null; }
      const name = words(el.getAttribute('title') || el.getAttribute('name')).slice(0, 120);
      if (!doc || !doc.documentElement) {
        const src = el.src || el.getAttribute('src') || '(frame)';
        foreign.push(src);
        return visible ? [{ role: 'iframe', name: name || String(src).slice(0, 120), foreign: true }] : [];
      }
      const inner = doc.body || doc.documentElement;
      children = walk(inner, true, false);
      return visible ? [{ role: 'iframe', name, children }] : children;
    }
    if (el.localName === 'select') {
      children = Array.from(el.options).slice(0, 30).map((option) => {
        const node = { role: 'option', name: words(option.label || option.text).slice(0, 120) };
        if (option.selected) node.states = ['selected'];
        return node;
      });
    } else if (el.localName === 'svg' || el.localName === 'textarea' || el.localName === 'input') {
      children = [];
    } else {
      children = walkChildren(el, visible, pointer);
    }
    // Not shown itself: what it holds that is shown stands in its place.
    if (!visible) return children.filter((item) => typeof item !== 'string');
    const r = el.getBoundingClientRect();
    // A table's row is a row to read; a grid's (its role said) is one to choose.
    const acts = INTERACTIVE.has(role) && (role !== 'row' || el.hasAttribute('role'));
    const wanted = (acts || el.matches(WANTED) || (pointer && !parentPointer))
      && (r.width > 0 || r.height > 0) && style.pointerEvents !== 'none';
    const name = role === 'generic' && !wanted ? '' : nameOf(el, role);
    let ref = null;
    if (wanted) {
      const sig = role + '\u0001' + name;
      const had = el.getAttribute('data-rag-ref');
      if (had !== null && el.getAttribute('data-rag-sig') === sig) ref = Number(had);
      else {
        ref = nextRef;
        nextRef += 1;
        el.setAttribute('data-rag-ref', String(ref));
        el.setAttribute('data-rag-sig', sig);
      }
    }
    if (role === 'generic' && ref === null) return children;
    const node = { role };
    if (name) node.name = name;
    const states = statesOf(el, role);
    if (states.length) node.states = states;
    if (ref !== null) node.ref = ref;
    if (ref !== null && pointer && !parentPointer) node.cursor = 'pointer';
    if (role === 'link' && el.href) node.url = String(el.href).slice(0, 300);
    if (VALUED.has(role) && el.localName !== 'select' && 'value' in el && el.value && el.type !== 'password') node.value = String(el.value).slice(0, 200);
    if (el.type === 'password') node.password = true;
    if (el.localName === 'select' && el.selectedOptions && el.selectedOptions.length) node.value = Array.from(el.selectedOptions).map((option) => words(option.label || option.text)).join(', ').slice(0, 200);
    if (children.length === 1 && children[0] === name) children = [];
    if (children.length) node.children = children;
    return [node];
  };
  const top = document.body || document.documentElement;
  const tree = top ? walk(top, true, false) : [];
  return { url: location.href, title: document.title, nextRef, tree, foreignFrames: foreign.slice(0, 10), cut };
}"#
);

/// The element `{ref}` or `{selector}` names (in a frame of the page's origin or a shadow
/// root too), brought into view and looked at over two frames: where its middle is (CSS pixels
/// of the viewport), its role and name (as the snapshot words them), and whether it can take a
/// click there now. When it cannot, `reason` says why: `missing`, `ambiguous` (more than one),
/// `invalid` (a selector that is not one), `hidden`, `moving` (not where it was a frame ago),
/// `covered` (something else is on top of its middle, asked of its own document), `disabled`,
/// `notext` (typing into what takes none); the caller waits out the ones that pass
/// (browser-tools-vs-playwright-mcp-2026-12-11.md K6). `{focus: true}` also focuses it and
/// selects what it holds (for typing); `{focusAny}` focuses whatever it is; `{noScroll}` leaves
/// the page where it is; `{lenient}` takes it covered, moving or disabled (a place to drop on).
pub const LOCATE: &str = concat!(
    "function (arg) {",
    documents!(),
    r#"
  const hit = find(arg);
  if (hit.error) return { ok: false, error: hit.error, reason: hit.reason };
  const el = hit.el, at = hit.at;
  if (!arg.noScroll) el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  const view = el.ownerDocument.defaultView;
  const box = () => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; };
  const first = box();
  return new Promise((done) => {
    let looked = false;
    const look = () => {
      if (looked) return;
      looked = true;
      const role = roleOf(el), name = nameOf(el, role);
      const seen = { role, name, tag: el.localName, text: name || textOf(el).slice(0, 120) };
      const fail = (reason, error) => done({ ok: false, reason, error, ...seen });
      const now = box();
      const r = el.getBoundingClientRect();
      if ((r.width === 0 && r.height === 0) || view.getComputedStyle(el).visibility !== 'visible') return fail('hidden', 'the element is not shown');
      if (!arg.lenient && now.some((value, i) => Math.abs(value - first[i]) > 0.5)) return fail('moving', 'the element is moving');
      const lx = Math.min(Math.max(r.left + r.width / 2, 0), view.innerWidth - 1);
      const ly = Math.min(Math.max(r.top + r.height / 2, 0), view.innerHeight - 1);
      // The frame may have moved with the scroll: its offset again.
      let dx = 0, dy = 0;
      if (at.frame) {
        const again = roots().find((other) => other.root === at.root || (other.root.contains && other.root.contains(el)));
        if (again) { dx = again.dx; dy = again.dy; } else { dx = at.dx; dy = at.dy; }
      }
      const covering = (at.root.elementFromPoint ? at.root : el.ownerDocument).elementFromPoint(lx, ly);
      if (!arg.lenient && covering && covering !== el && !el.contains(covering) && !covering.contains(el)) {
        return done({ ok: false, reason: 'covered', coveredBy: covering.localName + (covering.id ? '#' + covering.id : ''), error: 'covered', ...seen });
      }
      if (!arg.lenient && ((el.matches && el.matches(':disabled')) || el.getAttribute('aria-disabled') === 'true')) return fail('disabled', 'the element is disabled');
      const result = { ok: true, x: lx + dx, y: ly + dy, ...seen };
      // A box that is checked or not says which (a form's fill presses it only when it is not as asked).
      const checkable = (el.localName === 'input' && (el.type === 'checkbox' || el.type === 'radio')) || ['checkbox', 'radio', 'switch', 'menuitemcheckbox', 'menuitemradio'].includes(role);
      if (checkable) result.checked = el.checked === true || el.getAttribute('aria-checked') === 'true';
      if (arg.focusAny) el.focus();
      if (arg.focus) {
        const editable = el.isContentEditable || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA';
        if (!editable) return fail('notext', 'the element takes no text');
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
      done(result);
    };
    requestAnimationFrame(() => requestAnimationFrame(look));
    setTimeout(look, 100);
  });
}"#
);

/// The role and name of the element `{selector}` names (`{role, name}`), as the snapshot words
/// them, or null when none or more than one is there: what a card says it acts on. Nothing is
/// pressed, focused or scrolled.
pub const DESCRIBE: &str = concat!(
    "function (arg) {",
    documents!(),
    r#"
  const hit = find(arg);
  if (hit.error) return null;
  const role = roleOf(hit.el);
  return { role, name: nameOf(hit.el, role), password: hit.el.type === 'password' };
}"#
);

/// Waits until the page's documents (and their open shadow roots) have not changed for
/// `{quietMs}`, or `{maxMs}` passed: how long it waited. What an action set going (a menu that
/// opens, an answer fetched) is in the page read after (browser-tools-vs-playwright-mcp-2026-12-11.md K7).
pub const QUIET: &str = concat!(
    "function (arg) {",
    documents!(),
    r#"
  return new Promise((done) => {
    const began = performance.now();
    let last = began;
    const observer = new MutationObserver(() => { last = performance.now(); });
    for (const at of roots()) {
      try { observer.observe(at.root, { subtree: true, childList: true, attributes: true, characterData: true }); } catch (e) { /* a root gone meanwhile */ }
    }
    const look = () => {
      const now = performance.now();
      if (now - last >= arg.quietMs || now - began >= arg.maxMs) { observer.disconnect(); done(Math.round(now - began)); }
      else setTimeout(look, 50);
    };
    setTimeout(look, 50);
  });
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

/// Chooses the options of the `<select>` `{ref}` or `{selector}` names by their values or their
/// labels (`{values: [...], labels: [...]}`; more than one only where it takes more than one), as a
/// user's choice would (input and change are fired).
pub const SELECT: &str = concat!(
    "function (arg) {",
    documents!(),
    r#"
  const hit = find(arg);
  if (hit.error) return { ok: false, error: hit.error, reason: hit.reason };
  const el = hit.el;
  if (el.tagName !== 'SELECT') return { ok: false, error: 'the element is no <select> (a list the page draws itself is opened with browser_click, and its item clicked)' };
  if (el.disabled) return { ok: false, error: 'the element is disabled' };
  const options = Array.from(el.options);
  const norm = (text) => String(text || '').replace(/\s+/g, ' ').trim();
  const labelOf = (o) => norm(o.label || o.text);
  const asked = (arg.values || []).map((value) => ['value', String(value)]).concat((arg.labels || []).map((label) => ['label', String(label)]));
  if (!asked.length) return { ok: false, error: 'value か label が必要です' };
  if (asked.length > 1 && !el.multiple) return { ok: false, error: 'この選択欄は 1 つしか選べません' };
  const chosen = [];
  for (const [kind, wanted] of asked) {
    const option = kind === 'value'
      ? options.find((o) => o.value === wanted)
      : options.find((o) => labelOf(o) === norm(wanted)) || options.find((o) => labelOf(o).includes(norm(wanted)));
    if (!option) return { ok: false, error: 'no such option (' + wanted + '); the options are: ' + options.slice(0, 30).map((o) => labelOf(o) + ' (' + o.value + ')').join(', ') };
    chosen.push(option);
  }
  el.focus();
  for (const o of options) o.selected = chosen.includes(o);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return { ok: true, value: chosen.map((o) => o.value).join(', '), label: chosen.map(labelOf).join(', ') };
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
