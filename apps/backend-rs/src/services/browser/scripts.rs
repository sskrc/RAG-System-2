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
