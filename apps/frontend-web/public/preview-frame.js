/*
 * The frame for previews whose document runs its own inline scripts: the
 * HTML preview after "Run scripts", and the .tsx preview.
 *
 * They were `srcdoc` frames. A srcdoc document inherits the CSP of the page
 * that made it, even in a sandbox, and the app's pages allow no inline script
 * (spa-csp-2026-10-05.md). So the app loads this page instead, which the
 * server sends with a CSP of its own (sandboxed, so an opaque origin; inline
 * scripts allowed), and posts it the document to become.
 *
 * Only the page that framed this one, and only from the app's own origin, can
 * hand it a document: a page elsewhere that frames it gets nothing. Writing
 * the document drops this listener, so a frame takes one document; the app
 * loads a fresh frame for the next one (ScriptedPreviewFrame.tsx).
 *
 * A plain script, not a module: an import map in the written document (the
 * .tsx preview has one) is refused once a module has loaded.
 *
 * The sandbox leaves out allow-same-origin, so the frame has no storage:
 * reading localStorage, sessionStorage or document.cookie throws a
 * SecurityError, and a document that keeps a high score there stops at that
 * line, before the rest of its script is defined. The frame gives it storage
 * that lives as long as the frame and reaches nothing else. document.open()
 * keeps this window and this document, so what is set here stays. The chat's
 * simulation frame does the same (simulation-frame.html).
 */
(function () {
  function memoryStorage() {
    var items = new Map();
    var api = {
      get length() { return items.size; },
      key: function (i) { var k = Array.from(items.keys())[i]; return k === undefined ? null : k; },
      getItem: function (k) { k = String(k); return items.has(k) ? items.get(k) : null; },
      setItem: function (k, v) { items.set(String(k), String(v)); },
      removeItem: function (k) { items.delete(String(k)); },
      clear: function () { items.clear(); },
    };
    // `storage.name` and `storage[name] = v` reach the items, as on a Storage.
    return new Proxy(api, {
      get: function (t, p) { return p in t || typeof p !== 'string' ? t[p] : items.has(p) ? items.get(p) : undefined; },
      set: function (t, p, v) { if (typeof p === 'string' && !(p in t)) items.set(p, String(v)); return true; },
      has: function (t, p) { return p in t || items.has(p); },
      deleteProperty: function (t, p) { items.delete(p); return true; },
      ownKeys: function () { return Array.from(items.keys()); },
      getOwnPropertyDescriptor: function (t, p) {
        return items.has(p) ? { value: items.get(p), writable: true, enumerable: true, configurable: true } : undefined;
      },
    });
  }
  ['localStorage', 'sessionStorage'].forEach(function (name) {
    try { void window[name]; } catch (e) {
      Object.defineProperty(window, name, { value: memoryStorage(), configurable: true });
    }
  });
  try { void document.cookie; } catch (e) {
    Object.defineProperty(document, 'cookie', { get: function () { return ''; }, set: function () {}, configurable: true });
  }

  window.addEventListener('message', function (event) {
    if (event.source !== window.parent || event.origin !== window.location.origin) return;
    var data = event.data;
    if (!data || data.type !== 'preview-frame:load' || typeof data.html !== 'string') return;
    document.open();
    document.write(data.html);
    document.close();
  });
  window.parent.postMessage({ type: 'preview-frame:ready' }, '*');
})();
