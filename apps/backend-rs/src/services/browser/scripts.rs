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

/// The text of the page and a numbered list of what can be clicked or typed into
/// (`{maxChars, maxElements}`). What a password field holds is not read out.
pub const SNAPSHOT: &str = r#"function (arg) {
  const maxChars = arg.maxChars;
  const maxElements = arg.maxElements;
  for (const old of document.querySelectorAll('[data-rag-ref]')) old.removeAttribute('data-rag-ref');
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return false;
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none';
  };
  const label = (el) => {
    const text = (el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('alt') || '').replace(/\s+/g, ' ').trim();
    return text.slice(0, 120);
  };
  const found = document.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [role=checkbox], [role=tab], [role=menuitem], [onclick], [contenteditable=""], [contenteditable=true]');
  const elements = [];
  let n = 0;
  for (const el of found) {
    if (!visible(el)) continue;
    n += 1;
    if (elements.length >= maxElements) continue;
    el.setAttribute('data-rag-ref', String(n));
    const entry = { ref: n, tag: el.tagName.toLowerCase(), text: label(el) };
    const type = el.getAttribute('type');
    if (type) entry.type = type;
    if (el.href) entry.href = String(el.href);
    if (el.name) entry.name = String(el.name);
    if (el.placeholder) entry.placeholder = String(el.placeholder);
    if ('value' in el && el.value && type !== 'password' && el.tagName !== 'BUTTON') entry.value = String(el.value).slice(0, 200);
    elements.push(entry);
  }
  const body = (document.body && document.body.innerText) || '';
  return {
    url: location.href,
    title: document.title,
    text: body.slice(0, maxChars),
    truncated: body.length > maxChars,
    elements,
    moreElements: Math.max(0, n - elements.length),
  };
}"#;

/// The element `{ref}` or `{selector}` names, brought into view: where its middle
/// is (CSS pixels of the viewport) and whether something else is on top of it
/// there. `{focus: true}` also focuses it and selects what it holds (for typing).
pub const LOCATE: &str = r#"function (arg) {
  let el = null;
  if (arg.ref !== undefined && arg.ref !== null) el = document.querySelector('[data-rag-ref="' + Number(arg.ref) + '"]');
  else if (arg.selector) {
    try { el = document.querySelector(arg.selector); } catch (e) { return { ok: false, error: 'invalid selector' }; }
  }
  if (!el) return { ok: false, error: 'no such element (take a new browser_snapshot: the numbers change when the page does)' };
  el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  const r = el.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return { ok: false, error: 'the element is not shown' };
  const x = Math.min(Math.max(r.left + r.width / 2, 0), window.innerWidth - 1);
  const y = Math.min(Math.max(r.top + r.height / 2, 0), window.innerHeight - 1);
  const hit = document.elementFromPoint(x, y);
  const text = (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  const result = { ok: true, x, y, tag: el.tagName.toLowerCase(), text };
  if (hit && hit !== el && !el.contains(hit) && !hit.contains(el)) {
    result.coveredBy = hit.tagName.toLowerCase() + (hit.id ? '#' + hit.id : '');
  }
  if (el.disabled) result.disabled = true;
  if (arg.focus) {
    const editable = el.isContentEditable || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA';
    if (!editable) return { ok: false, error: 'the element takes no text' };
    el.focus();
    if (el.select) el.select();
    else if (el.isContentEditable) {
      const range = document.createRange();
      range.selectNodeContents(el);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    }
    result.password = el.type === 'password';
  }
  return result;
}"#;

/// What the focused field holds now (not a password's).
pub const FOCUSED_VALUE: &str = r#"function () {
  const el = document.activeElement;
  if (!el || !('value' in el) || el.type === 'password') return null;
  return String(el.value).slice(0, 200);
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
