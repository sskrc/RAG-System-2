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
 */
(function () {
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
