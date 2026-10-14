import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import '../../../../vendor/x3dom.css';
import { useFileUrls } from '../Common/ShareContext';
import { createAssetResolver, isResolvedAssetUrl } from '../Common/siblings';
import { apiFetch, apiFetchOptional } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';
import { STAGE } from '../Common/viewerPalette';
import styles from './X3dPreview.module.css';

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
            // Shows through the frame's page until the scene arrives with the
            // same colour (x3d-frame.js), so there is no white flash.
            iframe.style.background = STAGE.ground;
            // allow-scripts only: the frame is an opaque origin and can neither
            // read the parent's DOM nor call the API with the viewer's session.
            // Its page (public/x3d-frame.html) is a file rather than a srcdoc:
            // a srcdoc would inherit the app's CSP, which allows no inline
            // script (spa-csp-2026-10-05.md). It carries its own CSP keeping
            // textures to the bytes embedded above (PA-231).
            iframe.setAttribute('sandbox', 'allow-scripts');
            const xmlForFrame = xmlText;
            messageHandler = (event: MessageEvent) => {
                if (event.source !== iframe.contentWindow) return;
                if (event.data?.type !== 'x3d:ready') return;
                // Opaque origin: '*' is the only usable target; the payload is
                // the viewer's own document, not a secret.
                iframe.contentWindow?.postMessage({ type: 'x3d:load', xml: xmlForFrame, ground: STAGE.ground }, '*');
            };
            window.addEventListener('message', messageHandler);
            iframe.src = '/x3d-frame.html';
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
            <div ref={hostRef} className={styles.sceneHost} />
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
