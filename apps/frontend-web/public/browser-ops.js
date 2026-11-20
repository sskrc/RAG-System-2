// What the chat's browser runs inside the page it has loaded (browser-b1a-2026-11-20.md).
//
// firefox-wasm's `evalChrome(js)`, in an embedding without GECKO_CHROME, evaluates
// in the loaded page itself (firefox-wasm-spike-2026-11-20.md), so these are plain DOM
// scripts. Each function here is sent as source text: `script(fn, arg)` writes the call
// `(fn)(<arg as JSON>)`, and the argument is only ever put in as JSON, never joined into
// the text, so a selector or a typed text that holds quotes or code is data. The functions
// are self-contained (they use nothing outside themselves) and return a JSON string.

/** The source of `(fn)(arg)`, with `arg` as a JSON literal. */
export function script(fn, arg) {
  return `(${fn.toString()})(${JSON.stringify(arg === undefined ? null : arg)})`;
}

/** Where the page is: readyState, address, title. */
export function where() {
  return JSON.stringify({ state: document.readyState, url: location.href, title: document.title });
}

/** The text of the page and a numbered list of what can be clicked or typed into. */
export function snapshot(arg) {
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
  const found = document.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [onclick], [contenteditable=""], [contenteditable=true]');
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
    if (el.href) entry.href = el.href;
    if (el.name) entry.name = el.name;
    if (el.placeholder) entry.placeholder = el.placeholder;
    // What a password field holds is not read out.
    if ('value' in el && el.value && type !== 'password' && el.tagName !== 'BUTTON') entry.value = String(el.value).slice(0, 200);
    elements.push(entry);
  }
  const body = (document.body && document.body.innerText) || '';
  return JSON.stringify({
    url: location.href,
    title: document.title,
    text: body.slice(0, maxChars),
    truncated: body.length > maxChars,
    elements,
    moreElements: Math.max(0, n - elements.length),
  });
}

export function click(arg) {
  // The element a ref or a selector names (each function carries its own copy: it is sent as source).
  const find = (target) => {
    if (target.ref !== undefined && target.ref !== null) return document.querySelector('[data-rag-ref="' + Number(target.ref) + '"]');
    if (!target.selector) return null;
    try {
      return document.querySelector(target.selector);
    } catch {
      return null;
    }
  };
  const el = find(arg);
  if (!el) return JSON.stringify({ ok: false, error: 'no such element' });
  el.scrollIntoView({ block: 'center', inline: 'center' });
  el.click();
  return JSON.stringify({ ok: true, tag: el.tagName.toLowerCase(), text: (el.innerText || el.value || '').replace(/\s+/g, ' ').trim().slice(0, 120) });
}

export function type(arg) {
  // The element a ref or a selector names (each function carries its own copy: it is sent as source).
  const find = (target) => {
    if (target.ref !== undefined && target.ref !== null) return document.querySelector('[data-rag-ref="' + Number(target.ref) + '"]');
    if (!target.selector) return null;
    try {
      return document.querySelector(target.selector);
    } catch {
      return null;
    }
  };
  const el = find(arg);
  if (!el) return JSON.stringify({ ok: false, error: 'no such element' });
  el.scrollIntoView({ block: 'center', inline: 'center' });
  el.click();
  el.focus();
  const editable = el.isContentEditable || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA';
  if (!editable) return JSON.stringify({ ok: false, error: 'the element takes no text' });
  if (el.select) el.select();
  // The route that is closest to typing: the page's listeners see an input event.
  let ok = document.execCommand('insertText', false, arg.text);
  if (ok && 'value' in el && el.value !== arg.text) ok = false;
  if (!ok && 'value' in el) {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, arg.text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
  let submitted = false;
  if (arg.submit) {
    const form = el.form;
    if (form) {
      if (form.requestSubmit) form.requestSubmit();
      else form.submit();
      submitted = true;
    } else {
      for (const name of ['keydown', 'keypress', 'keyup']) {
        el.dispatchEvent(new KeyboardEvent(name, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
      }
      submitted = true;
    }
  }
  return JSON.stringify({ ok: true, submitted, value: 'value' in el && el.type !== 'password' ? String(el.value).slice(0, 200) : undefined });
}

export function scroll(arg) {
  const before = window.scrollY;
  if (arg.direction === 'top') window.scrollTo(0, 0);
  else if (arg.direction === 'bottom') window.scrollTo(0, document.documentElement.scrollHeight);
  else window.scrollBy(0, (arg.direction === 'up' ? -1 : 1) * arg.amount);
  return JSON.stringify({ scrollY: window.scrollY, moved: window.scrollY !== before, scrollHeight: document.documentElement.scrollHeight, viewportHeight: window.innerHeight });
}
