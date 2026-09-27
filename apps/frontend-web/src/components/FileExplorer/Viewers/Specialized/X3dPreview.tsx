import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import 'x3dom/x3dom.css';
import { useFileUrls } from '../Common/ShareContext';
import { createAssetResolver, isResolvedAssetUrl } from '../Common/siblings';
import { apiFetch, apiFetchOptional } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';
import { STAGE } from '../Common/viewerPalette';

interface X3dPreviewProps {
    fileUuid: string;
    filename: string;
    compact?: boolean;
    shareToken?: string;
}


const X3dPreview: React.FC<X3dPreviewProps> = ({ fileUuid, compact = false, shareToken }) => {
    const { t } = useTranslation();
    const { contentUrl, shareToken: activeShareToken } = useFileUrls({ shareToken });
    const hostRef = useRef<HTMLDivElement>(null);
    const [renderError, setRenderError] = useState<string | null>(null);

    useEffect(() => {
        const host = hostRef.current;
        if (!host) return;

        let messageHandler: ((event: MessageEvent) => void) | null = null;
        let cancelled = false;

        const render = async () => {
            setRenderError(null);
            const sourceUrl = contentUrl(fileUuid);
            console.info('[X3dPreview] start render', { fileUuid });
            // `ImageTexture url="tex/body.png"` and nested `Inline` documents,
            // resolved against the directory holding this X3D
            // (viewer-relative-asset-resolution-2026-09-21.md). The bytes are
            // still fetched out here and inlined below, because the renderer
            // runs in an opaque-origin frame with no session of its own.
            const resolveRef = createAssetResolver({
                baseFileUuid: fileUuid,
                shareToken: activeShareToken,
            });

            // The renderer runs in a sandboxed (opaque-origin) iframe, so it
            // cannot use the app's cookies. Everything it needs is therefore
            // inlined here in the parent: the X3D document is handed over via
            // postMessage, and referenced sibling assets (textures, nested
            // inlines) are fetched with credentials and embedded as data: URLs.
            const MAX_INLINE_ASSET_BYTES = 20 * 1024 * 1024;
            let xmlText: string | null = null;
            try {
                const res = await apiFetch(sourceUrl);
                if (res.ok) {
                    const text = await res.text();
                    console.info('[X3dPreview] fetched source', { bytes: text.length });
                    const referencedApiUrls = new Set<string>();
                    const rewritten = text.replace(/\burl\s*=\s*(['"])([\s\S]*?)\1/gi, (_m, q, val) => {
                        const quoted = [...String(val).matchAll(/"([^"]+)"/g)].map((x) => x[1]);
                        const mapOne = (u: string) => {
                            const resolved = resolveRef(u);
                            if (isResolvedAssetUrl(resolved)) referencedApiUrls.add(resolved);
                            return resolved;
                        };
                        if (quoted.length > 0) {
                            const replaced = quoted.map((u) => `"${mapOne(u)}"`).join(' ');
                            return `url=${q}${replaced}${q}`;
                        }
                        return `url=${q}${mapOne(String(val))}${q}`;
                    });

                    const toDataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
                        const reader = new FileReader();
                        reader.onload = () => resolve(String(reader.result));
                        reader.onerror = () => reject(reader.error);
                        reader.readAsDataURL(blob);
                    });
                    let inlined = rewritten;
                    for (const apiUrl of referencedApiUrls) {
                        try {
                            const assetRes = await apiFetchOptional(apiUrl, { credentials: 'include' });
                            if (!assetRes) continue;
                            const blob = await assetRes.blob();
                            if (blob.size > MAX_INLINE_ASSET_BYTES) continue;
                            const dataUrl = await toDataUrl(blob);
                            inlined = inlined.split(apiUrl).join(dataUrl);
                        } catch {
                            // leave the reference as-is; the asset will simply not render
                        }
                    }
                    xmlText = inlined;
                } else {
                    console.error('[X3dPreview] fetch failed', res.status, res.statusText);
                    setRenderError(`Failed to load X3D (${res.status})`);
                }
            } catch (e) {
                console.error('[X3dPreview] render fetch error', e);
                setRenderError('Failed to load X3D');
            }

            if (cancelled || xmlText === null) return;

            host.innerHTML = '';
            const iframe = document.createElement('iframe');
            iframe.style.width = '100%';
            iframe.style.height = '100%';
            iframe.style.border = 'none';
            // allow-scripts only: the frame is an opaque origin and can neither
            // read the parent's DOM nor call the API with the viewer's session.
            iframe.setAttribute('sandbox', 'allow-scripts');
            // The frame's own scripts/styles come from the app origin (x3dom),
            // so allow that; textures the model names must resolve to bytes we
            // already hold (blob:/data:), never an off-origin fetch x3dom would
            // make for an `ImageTexture url="http://..."`.
            const appOrigin = window.location.origin;
            const csp = [
                "default-src 'none'",
                `script-src ${appOrigin} 'unsafe-inline'`,
                `style-src ${appOrigin} 'unsafe-inline'`,
                'img-src blob: data:',
                'media-src blob: data:',
                'connect-src blob: data:',
            ].join('; ');
            const srcdoc = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <link rel="stylesheet" href="/x3dom/x3dom.css" />
  <style>
    /* The frame is a sandboxed opaque origin, so a custom property declared
       out in the app does not resolve in here at all. viewerPalette's STAGE
       carries the same value as --media-ground as a plain string, which is how
       the floor inside the frame and the .vw-stage around it stay in step. */
    html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: ${STAGE.ground}; }
    x3d { width: 100%; height: 100%; display: block; border: none; }
  </style>
  <script src="/x3dom/x3dom.js"></script>
  <script>
    // Invert wheel zoom by patching x3dom's internal wheel handler.
    (function () {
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
    })();

    // Receive the X3D document from the parent and mount it. Only the parent
    // window may drive this frame.
    window.addEventListener('message', function (event) {
      if (event.source !== window.parent) return;
      var data = event.data || {};
      if (data.type !== 'x3d:load' || typeof data.xml !== 'string') return;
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
  </script>
</head>
<body></body>
</html>`;
            const xmlForFrame = xmlText;
            messageHandler = (event: MessageEvent) => {
                if (event.source !== iframe.contentWindow) return;
                if (event.data?.type !== 'x3d:ready') return;
                // Opaque origin: '*' is the only usable target; the payload is
                // the viewer's own document, not a secret.
                iframe.contentWindow?.postMessage({ type: 'x3d:load', xml: xmlForFrame }, '*');
            };
            window.addEventListener('message', messageHandler);
            iframe.srcdoc = srcdoc;
            host.appendChild(iframe);
            console.info('[X3dPreview] sandboxed iframe renderer injected');
        };

        render();

        return () => {
            cancelled = true;
            host.innerHTML = '';
            if (messageHandler) window.removeEventListener('message', messageHandler);
        };
    }, [fileUuid, contentUrl, activeShareToken]);

    return (
        // x3dom renders the scene in the model's own materials, so this
        // rectangle is a media stage: the ground stays fixed across themes, and
        // the gesture hint floating on it takes the `--on-media-*` family
        // rather than `--text-*`, which would invert to near-black over the
        // render. `.vw-shell` supplies only the "fill the slot" box that
        // `.vw-stage` does not carry on its own.
        <div className="vw-shell vw-stage">
            <div ref={hostRef} style={{ width: '100%', height: '100%' }} />
            {renderError && <StatusPane tone="error" overlay onMedia>{renderError}</StatusPane>}
            {!compact && (
                <div className="vw-plate vw-plate--bottom-left vw-hint">
                    {t('preview.x3domHint') || 'Use mouse to rotate/zoom/pan'}
                </div>
            )}
        </div>
    );
};

export default X3dPreview;
