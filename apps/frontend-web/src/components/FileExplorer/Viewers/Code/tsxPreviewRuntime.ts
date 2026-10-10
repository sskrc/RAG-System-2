/**
 * Import map for the `.tsx` preview iframe.
 *
 * The iframe is opaque-origin (`sandbox` without `allow-same-origin`), so it
 * cannot borrow React from the app's own bundle and has to import it over the
 * network. These URLs are served from our own origin by
 * `tsxPreviewRuntimePlugin` (vite.config.ts), which bundles the copies already
 * in node_modules. They must never point at a CDN: on a LAN-only install the
 * preview would just sit there blank with no explanation.
 */
const base = (import.meta.env.BASE_URL || '/').replace(/\/+$/, '');

export const TSX_PREVIEW_RUNTIME = {
    'react': `${base}/libs/tsx-preview/react.js`,
    'react-dom/client': `${base}/libs/tsx-preview/react-dom-client.js`,
    'lucide-react': `${base}/libs/tsx-preview/lucide-react.js`,
} as const;

/**
 * Where the frame may load scripts from, for its policy (script-src): inline,
 * and anything under the runtime's folder on this origin. The frame's own
 * origin is opaque, so `'self'` would match nothing; the page that builds the
 * document names the origin.
 */
export const tsxPreviewScriptSrc = (origin: string): string => `'unsafe-inline' ${origin}${base}/libs/tsx-preview/`;
