// The page side of WebVensim's embedded editor: the built editor is vendored
// under public/libs/webvensim from WebVensim's own releases
// (web-assets.manifest.json, scripts/assets-dist.py pin), and this app speaks
// its postMessage protocol (docs/EMBEDDING.md in the WebVensim repository;
// webvensim-integration-2026-10-28.md). A release with another protocol name
// changed something this side has to follow: the viewer refuses it instead of
// guessing.

export const WEBVENSIM_EMBED_URL = '/libs/webvensim/embed.html';
export const WEBVENSIM_PROTOCOL = 'wv-embed/1';

/** What the editor sends; only the fields this app reads. */
export type WebVensimMessage =
    | { type: 'wv:ready'; protocol: string; version: string }
    | { type: 'wv:loaded'; warnings: { code: string; message: string; line?: number; varName?: string }[] }
    | { type: 'wv:load-error'; message: string }
    | { type: 'wv:changed'; dirty: boolean }
    | { type: 'wv:save-data'; requestId: string; data: ArrayBuffer }
    | { type: 'wv:save-error'; requestId: string; message: string }
    | { type: 'wv:save-shortcut' }
    | { type: 'wv:external-applied'; changed: boolean };

const TYPES = new Set<string>([
    'wv:ready', 'wv:loaded', 'wv:load-error', 'wv:changed', 'wv:save-data', 'wv:save-error', 'wv:save-shortcut', 'wv:external-applied',
]);

export const isWebVensimMessage = (value: unknown): value is WebVensimMessage =>
    !!value && typeof value === 'object' && TYPES.has((value as { type?: unknown }).type as string);
