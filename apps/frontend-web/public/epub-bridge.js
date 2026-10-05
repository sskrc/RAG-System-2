/*
 * Runs inside an EPUB chapter's frame (EpubPreview.tsx): turns clicks on the
 * book's own links into messages for the viewer, and scrolls to an anchor
 * when the viewer asks.
 *
 * This was an inline script in the chapter's `srcdoc`. A srcdoc document
 * inherits the app's CSP, which allows no inline script
 * (spa-csp-2026-10-05.md), so it is a file the chapter loads from this
 * server ('self').
 */
(function () {
  document.addEventListener('click', function (event) {
    var target = event.target && event.target.closest ? event.target.closest('a[data-epub-target]') : null;
    if (!target) return;
    event.preventDefault();
    parent.postMessage({ type: 'epub:navigate', href: target.getAttribute('data-epub-target') }, '*');
  });
  window.addEventListener('message', function (event) {
    if (event.source !== window.parent) return;
    if (!event.data || event.data.type !== 'epub:scroll') return;
    var id = String(event.data.hash || '');
    var escaped = window.CSS && CSS.escape ? CSS.escape(id) : id.replace(/["\\]/g, '\\$&');
    var target = document.getElementById(id) || document.querySelector('[name="' + escaped + '"]');
    if (target && target.scrollIntoView) target.scrollIntoView();
  });
})();
