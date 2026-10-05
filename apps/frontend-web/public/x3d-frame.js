/*
 * The X3D preview's frame (x3d-frame.html), driven by X3dPreview.tsx.
 *
 * This was an inline script in a `srcdoc` frame. A srcdoc document inherits
 * the app's CSP, which allows no inline script (spa-csp-2026-10-05.md), so the
 * frame is a page of its own and this is a file.
 */
(function () {
  // Invert wheel zoom by patching x3dom's internal wheel handler.
  function patchWheel() {
    var rt = window.x3dom;
    if (!rt || !rt.canvases || !rt.canvases.length) return false;
    var patchedAny = false;
    for (var i = 0; i < rt.canvases.length; i++) {
      var c = rt.canvases[i];
      if (!c || !c.doc || typeof c.doc.onMouseWheel !== 'function' || c.doc.__wheelInvertedPatched) continue;
      (function (docObj, origFn) {
        docObj.onMouseWheel = function (evt) {
          var e = evt || {};
          var proxied = new Proxy(e, {
            get: function (target, prop) {
              if (prop === 'deltaY' || prop === 'detail' || prop === 'wheelDelta' || prop === 'wheelDeltaY') {
                var v = Number(target[prop] || 0);
                return -v;
              }
              return target[prop];
            }
          });
          return origFn.call(this, proxied);
        };
      })(c.doc, c.doc.onMouseWheel);
      c.doc.__wheelInvertedPatched = true;
      patchedAny = true;
    }
    return patchedAny;
  }

  var tries = 0;
  var timer = setInterval(function () {
    tries++;
    var done = patchWheel();
    if (done || tries > 120) clearInterval(timer);
  }, 50);

  // Receive the X3D document from the parent and mount it. Only the page that
  // framed this one, from this server's origin, may drive it.
  window.addEventListener('message', function (event) {
    if (event.source !== window.parent || event.origin !== window.location.origin) return;
    var data = event.data || {};
    if (data.type !== 'x3d:load' || typeof data.xml !== 'string') return;
    // The frame is a sandboxed opaque origin, so a custom property declared
    // out in the app does not resolve in here; the viewer sends the stage's
    // ground (viewerPalette's STAGE) as a plain colour.
    if (typeof data.ground === 'string') {
      document.documentElement.style.background = data.ground;
      document.body.style.background = data.ground;
    }
    // Always load X3D through Inline URL to preserve XML semantics
    // (self-closing tags break if treated as HTML). The blob is created in
    // this frame's own origin so x3dom can fetch it.
    var url = URL.createObjectURL(new Blob([data.xml], { type: 'model/x3d+xml' }));
    var x3d = document.createElement('x3d');
    x3d.setAttribute('style', 'width:100%;height:100%;border:none;');
    var scene = document.createElement('scene');
    var inline = document.createElement('inline');
    inline.setAttribute('url', '"' + url + '"');
    scene.appendChild(inline);
    x3d.appendChild(scene);
    document.body.innerHTML = '';
    document.body.appendChild(x3d);
    if (window.x3dom && typeof window.x3dom.reload === 'function') window.x3dom.reload();
  });
  window.addEventListener('load', function () {
    window.parent.postMessage({ type: 'x3d:ready' }, '*');
  });
})();
