import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import 'x3dom/x3dom.css';

interface X3dPreviewProps {
    fileUuid: string;
    filename: string;
    compact?: boolean;
    parentIno?: number;
}

const X3dPreview: React.FC<X3dPreviewProps> = ({ fileUuid, compact = false, parentIno }) => {
    const { t } = useTranslation();
    const hostRef = useRef<HTMLDivElement>(null);
    const [renderError, setRenderError] = useState<string | null>(null);

    useEffect(() => {
        const host = hostRef.current;
        if (!host) return;

        let blobUrl: string | null = null;
        let cancelled = false;

        const render = async () => {
            setRenderError(null);
            const sourceUrl = `/api/fs/files/${fileUuid}`;
            console.info('[X3dPreview] start render', { fileUuid, parentIno });
            const byName = new Map<string, string>();
            if (parentIno) {
                try {
                    const res = await fetch(`/api/fs/metadata/${parentIno}/children`);
                    if (res.ok) {
                        const siblings = await res.json();
                        for (const s of siblings) {
                            if (s?.kind === 'File' && s?.file_uuid && s?.name) {
                                byName.set(String(s.name).toLowerCase(), String(s.file_uuid));
                            }
                        }
                    }
                } catch {
                    // best-effort
                }
            }

            const resolveRef = (raw: string) => {
                const ref = (raw || '').trim();
                if (!ref) return raw;
                if (/^(data:|blob:|https?:\/\/)/i.test(ref)) return ref;
                if (ref.startsWith('/api/fs/files/')) return ref;

                const clean = ref
                    .replace(/^['"]|['"]$/g, '')
                    .replace(/\\/g, '/')
                    .split('#')[0]
                    .split('?')[0]
                    .trim();
                if (!clean) return ref;

                const decoded = (() => {
                    try { return decodeURIComponent(clean); } catch { return clean; }
                })();
                const base = decoded.split('/').pop() || decoded;
                const candidates = [decoded, base];
                for (const c of candidates) {
                    const uuid = byName.get(c.toLowerCase());
                    if (uuid) return `/api/fs/files/${uuid}`;
                }
                return ref;
            };

            let inlineUrl = sourceUrl;
            try {
                const res = await fetch(sourceUrl);
                if (res.ok) {
                    const text = await res.text();
                    console.info('[X3dPreview] fetched source', { bytes: text.length });
                    const rewritten = text.replace(/\burl\s*=\s*(['"])([\s\S]*?)\1/gi, (_m, q, val) => {
                        const quoted = [...String(val).matchAll(/"([^"]+)"/g)].map((x) => x[1]);
                        if (quoted.length > 0) {
                            const replaced = quoted.map((u) => `"${resolveRef(u)}"`).join(' ');
                            return `url=${q}${replaced}${q}`;
                        }
                        return `url=${q}${resolveRef(String(val))}${q}`;
                    });
                    // Always load X3D through Inline URL to preserve XML semantics
                    // (self-closing tags break if treated as HTML).
                    blobUrl = URL.createObjectURL(new Blob([rewritten], { type: 'model/x3d+xml' }));
                    inlineUrl = blobUrl;
                } else {
                    console.error('[X3dPreview] fetch failed', res.status, res.statusText);
                    setRenderError(`Failed to load X3D (${res.status})`);
                }
            } catch (e) {
                console.error('[X3dPreview] render fetch error', e);
                setRenderError('Failed to load X3D');
            }

            if (cancelled) return;

            const sceneMarkup = `
                <x3d style="width:100%;height:100%;border:none;">
                    <scene>
                        <inline url='"${inlineUrl}"'></inline>
                    </scene>
                </x3d>
            `;

            host.innerHTML = '';
            const iframe = document.createElement('iframe');
            iframe.style.width = '100%';
            iframe.style.height = '100%';
            iframe.style.border = 'none';
            const srcdoc = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <link rel="stylesheet" href="/x3dom/x3dom.css" />
  <style>
    html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #000; }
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
  </script>
</head>
<body>
${sceneMarkup}
</body>
</html>`;
            iframe.srcdoc = srcdoc;
            host.appendChild(iframe);
            console.info('[X3dPreview] iframe renderer injected');
        };

        render();

        return () => {
            cancelled = true;
            host.innerHTML = '';
            if (blobUrl) URL.revokeObjectURL(blobUrl);
        };
    }, [fileUuid, parentIno]);

    return (
        <div style={{ width: '100%', height: '100%', background: '#000', position: 'relative' }}>
            <div ref={hostRef} style={{ width: '100%', height: '100%' }} />
            {renderError && (
                <div style={{
                    position: 'absolute',
                    inset: 0,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: '#fca5a5',
                    background: 'rgba(0,0,0,0.6)',
                    fontSize: '12px',
                    textAlign: 'center',
                    padding: '12px'
                }}>
                    {renderError}
                </div>
            )}
            {!compact && (
                <div style={{ position: 'absolute', bottom: '10px', left: '10px', color: '#fff', fontSize: '12px', pointerEvents: 'none', background: 'rgba(0,0,0,0.5)', padding: '4px 8px', borderRadius: '4px' }}>
                    {t('preview.x3domHint') || 'Use mouse to rotate/zoom/pan'}
                </div>
            )}
        </div>
    );
};

export default X3dPreview;
