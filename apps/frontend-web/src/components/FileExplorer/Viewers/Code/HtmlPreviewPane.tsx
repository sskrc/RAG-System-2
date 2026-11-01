import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { inlineHtmlAssets, readBodyUpTo, type InlinedAsset } from '../Common/inlineHtmlAssets';
import ScriptedPreviewFrame from '@rag-system/ui-kit/components/ScriptedPreviewFrame';
import { withPreviewCsp } from '../../../../utils/htmlPreviewSrcDoc';
import { apiFetchOptional } from '../../../../lib/api';
import type { EditorPreviewProps } from './editorPreviews';

/** How long after the last keystroke the HTML pane re-embeds its assets. */
const HTML_INLINE_DEBOUNCE_MS = 400;

const blobToDataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
});

/** A `<script>`, an `on…=` handler or a `javascript:` URL: what would run. */
const HTML_SCRIPT_PATTERN = /<script\b|\son[a-z]+\s*=|javascript:/i;

/**
 * Fetched out here, with the app's session, because the frame has none. A body
 * over `maxBytes` is refused from its headers rather than downloaded (PA-189).
 */
const fetchInlineAsset = async (
    url: string,
    wantText: boolean,
    maxBytes: number,
    signal?: AbortSignal
): Promise<InlinedAsset | null> => {
    const res = await apiFetchOptional(url, { credentials: 'include', signal });
    if (!res) return null;
    const blob = await readBodyUpTo(res, maxBytes);
    if (!blob) return null;
    const contentType = res.headers.get('content-type') || blob.type || undefined;
    const text = wantText || (contentType || '').includes('text/css') ? await blob.text() : undefined;
    return { dataUrl: await blobToDataUrl(blob), bytes: blob.size, text, contentType };
};

/**
 * The embedded files of the document last shown, by resolved URL, and the file
 * whose scripts the reader let run. The pane is only mounted while it is on
 * screen; these outlive a switch to the editor and back, and another file
 * starts afresh. A file changed elsewhere shows its new bytes when reopened.
 */
let assetCache: { fileUuid?: string; assets: Map<string, InlinedAsset> } = { assets: new Map() };
let scriptsAllowedForFile: string | null = null;

/**
 * An HTML document, beside the editor. It renders in a sandbox without
 * `allow-same-origin`: an opaque origin with no cookies, so it cannot fetch
 * anything itself. The referenced files are embedded as `data:` URLs out here
 * instead. Until that finishes the pane shows the document as written, and it
 * is keyed by source so a half-typed document is never shown with a previous
 * document's assets. Only what the document newly names, and never two passes
 * at once (PA-189): every keystroke used to re-download every referenced file.
 */
const HtmlPreviewPane: React.FC<EditorPreviewProps> = ({ value, filename, fileUuid, resolveAssetUrl }) => {
    const { t } = useTranslation();
    const [inlinedHtml, setInlinedHtml] = useState<{ source: string; html: string } | null>(null);
    useEffect(() => {
        if (!fileUuid || !value) return;
        if (assetCache.fileUuid !== fileUuid) assetCache = { fileUuid, assets: new Map() };
        const cache = assetCache.assets;
        const controller = new AbortController();
        const timer = window.setTimeout(() => {
            void (async () => {
                try {
                    const html = await inlineHtmlAssets({
                        html: value,
                        resolveUrl: resolveAssetUrl,
                        fetchAsset: async (url, wantText, maxBytes) => {
                            const cached = cache.get(url);
                            if (cached && (!wantText || cached.text !== undefined)) return cached;
                            const asset = await fetchInlineAsset(url, wantText, maxBytes, controller.signal);
                            if (asset) cache.set(url, asset);
                            return asset;
                        },
                    });
                    if (!controller.signal.aborted) setInlinedHtml({ source: value, html });
                } catch {
                    // Aborted by the next pass, or failed: show the document as
                    // written; the assets simply stay blank.
                }
            })();
        }, HTML_INLINE_DEBOUNCE_MS);
        return () => {
            controller.abort();
            window.clearTimeout(timer);
        };
    }, [value, fileUuid, resolveAssetUrl]);
    const srcDoc = useMemo(
        () => withPreviewCsp(inlinedHtml?.source === value ? inlinedHtml.html : value),
        [inlinedHtml, value]
    );
    // A document's scripts run only once the reader asks, per file. The
    // preview embeds the files it names, the reader's own included, and a
    // script can carry them out of the frame by navigating it or through a
    // popup - which the CSP in the srcDoc does not stop (PA-315). Without
    // scripts a page cannot read what it embeds.
    const hasScripts = useMemo(() => HTML_SCRIPT_PATTERN.test(value), [value]);
    const scriptsKey = fileUuid ?? filename;
    const [allowedFor, setAllowedFor] = useState(scriptsAllowedForFile);
    const scriptsRun = hasScripts && allowedFor === scriptsKey;
    const allowScripts = () => {
        scriptsAllowedForFile = scriptsKey;
        setAllowedFor(scriptsKey);
    };

    return (
        <div className="vw-html-preview">
            {hasScripts && !scriptsRun && (
                <div className="vw-html-preview__notice" role="status">
                    <span>
                        {t('preview.htmlScriptsStopped')}
                    </span>
                    <button type="button" className="ui-secondary-action" onClick={allowScripts}>
                        {t('preview.htmlRunScripts')}
                    </button>
                </div>
            )}
            {/* Preview untrusted HTML in an opaque-origin sandbox: without
                `allow-same-origin` its scripts (when the reader runs them)
                cannot touch the app's cookies/localStorage or make
                authenticated same-origin requests. The document also carries
                a CSP that shuts the network, because the embedded files are
                the reader's (htmlPreviewSrcDoc.ts, PA-38).

                The document in here draws its own page, so the frame around it
                is PAPER: pinned to the light theme rather than following the
                chrome. `data-theme` is matched at any depth, including on the
                element carrying it, so `.vw-paper-frame`'s `--bg-elevated`
                resolves white whichever theme the app is in. */}
            {scriptsRun ? (
                // Scripts run from a page of its own: a srcDoc would inherit
                // the app's CSP, which allows no inline script.
                <ScriptedPreviewFrame
                    title={t('preview.htmlPreview')}
                    sandbox="allow-scripts allow-popups"
                    html={srcDoc}
                    className="vw-paper-frame vw-paper-frame--fill"
                    data-theme="light"
                />
            ) : (
                <iframe
                    title={t('preview.htmlPreview')}
                    sandbox="allow-popups"
                    srcDoc={srcDoc}
                    className="vw-paper-frame vw-paper-frame--fill"
                    data-theme="light"
                />
            )}
        </div>
    );
};

export default HtmlPreviewPane;
