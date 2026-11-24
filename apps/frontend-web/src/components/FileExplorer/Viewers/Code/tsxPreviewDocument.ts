import { withOfflinePolicy } from '../../../../utils/offlineSrcDoc';
import { PAPER } from '../Common/viewerPalette';
import { TSX_PREVIEW_RUNTIME, tsxPreviewScriptSrc } from './tsxPreviewRuntime';
import { compileTsxPreview, TSX_PREVIEW_PICK_COMPONENT, TSX_PREVIEW_PRELUDE } from './tsxPreviewModule';

/**
 * The document the `.tsx` / `.jsx` preview frame writes into itself.
 *
 * It runs the file's own code, in a frame with an opaque origin that the app's
 * policy does not reach, so the document carries its own: nothing from the
 * network, scripts only inline and from the runtime this app serves
 * (`tsxPreviewScriptSrc`). Without it, the file could fetch, open a WebSocket
 * or draw an image from any host, naming the reader's IP and time to its
 * author or reaching into the reader's network (SD-82,
 * security-review-2026-10-10.md). The HTML preview holds to the same
 * (htmlPreviewSrcDoc.ts).
 */
const escapeHtml = (text: string): string =>
    text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const buildTsxPreviewDocument = (source: string, runtimeErrorMessage: string, origin: string): string => {
    try {
        const compiled = compileTsxPreview(source);

        // Every color below is written out as a string rather than taken
        // from a token, and it has to be: the frame is sandboxed without
        // `allow-same-origin`, so its document has an opaque origin and a
        // custom property declared out here does not resolve inside it at
        // all. `viewerPalette.ts`'s PAPER exists for exactly this - it
        // carries the light theme's values, because the thing in the frame
        // is a rendered page and the app has no business repainting a page
        // just because its own chrome went dark. PAPER is a module-level
        // constant, so this document still does not depend on the theme
        // and switching themes does not rebuild (and therefore reload) the
        // frame.
        //
        // The two failure boxes are the exception. They are the app
        // apologising, not the page, but PAPER has no warning or danger
        // entry to lend them, so their amber and red are the LIGHT theme's
        // `--warning` / `--warning-soft` / `--warning-border` and
        // `--danger` / `--danger-soft` / `--danger-border`, copied by
        // hand. Nothing checks that copy; see the gap noted for this file.
        const html = `
<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8" />
<style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; background: ${PAPER.bg}; }
    #root { padding: 20px; }
    .preview-runtime-error { color: #b45309; background: rgba(180, 83, 9, 0.1); border: 1px solid rgba(180, 83, 9, 0.3); border-radius: 8px; padding: 16px; line-height: 1.6; }
</style>
<script type="importmap">
{
    "imports": {
        "react": "${TSX_PREVIEW_RUNTIME.react}",
        "react-dom/client": "${TSX_PREVIEW_RUNTIME['react-dom/client']}",
        "lucide-react": "${TSX_PREVIEW_RUNTIME['lucide-react']}"
    }
}
</script>
</head>
<body>
<div id="root"></div>
<script>
    // A module script whose imports fail to resolve reports nothing to the
    // page, so an unreachable preview runtime just looks like an empty
    // preview. Say so instead. The module below clears this the moment it
    // starts running.
    window.__runtimeTimer = setTimeout(function () {
        document.getElementById('root').innerHTML =
            '<div class="preview-runtime-error">' + ${JSON.stringify(runtimeErrorMessage)} + '</div>';
    }, 8000);
</script>
<script type="module">
    import * as ReactModule from 'react';
    import * as ReactDOMModule from 'react-dom/client';
    import * as Lucide from 'lucide-react';

    // Import declarations are hoisted, so reaching this line already means
    // the runtime resolved.
    clearTimeout(window.__runtimeTimer);
    const React = ReactModule.default;
    const ReactDOM = ReactDOMModule.default;
    window.React = React;
    window.Lucide = Lucide;
    // What the compiled code's require() hands out (tsxPreviewModule.ts).
    const __runtimeModules = { 'react': ReactModule, 'react-dom/client': ReactDOMModule, 'lucide-react': Lucide };

    try {
        ${TSX_PREVIEW_PRELUDE}
        ${compiled}

        const Component = ${TSX_PREVIEW_PICK_COMPONENT};
        
        if (Component) {
            const root = ReactDOM.createRoot(document.getElementById('root'));
            root.render(React.createElement(Component));
        } else {
            document.getElementById('root').innerHTML = '<div style="color:${PAPER.inkMuted};text-align:center;margin-top:50px;">Component not found. Please export default or define an "App" component.</div>';
        }
    } catch (e) {
        // The stack is text: a message holding "<" is shown, not parsed.
        const pre = document.createElement('pre');
        pre.style.cssText = 'color:#dc2626;padding:20px;background:rgba(220, 38, 38, 0.1);border:1px solid rgba(220, 38, 38, 0.3);border-radius:8px;';
        pre.textContent = String((e && e.stack) || e);
        document.getElementById('root').replaceChildren(pre);
    }
</script>
</body>
</html>
        `;
        return withOfflinePolicy(html, tsxPreviewScriptSrc(origin));
    } catch (e: unknown) {
        const message = e instanceof Error ? e.message : String(e);
        // Same constraint, same reason: the light theme's `--danger`, by
        // hand, because no token reaches inside an opaque origin. The
        // message is text, not markup, and this document runs no script.
        return withOfflinePolicy(`<html><body><pre style="color:#dc2626">${escapeHtml(message)}</pre></body></html>`);
    }
};

