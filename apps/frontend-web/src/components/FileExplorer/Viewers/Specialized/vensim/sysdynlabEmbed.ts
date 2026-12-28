// The page side of SysDynLab's embedded editor: the built editor is vendored
// under public/libs/sysdynlab from SysDynLab's own releases
// (web-assets.manifest.json, scripts/assets-dist.py pin), and this app speaks
// its postMessage protocol (EMBEDDING.md in the SysDynLab repository;
// webvensim-integration-2026-10-28.md). A release with another protocol name
// changed something this side has to follow: the viewer refuses it instead of
// guessing.

export const SYSDYNLAB_EMBED_URL = '/libs/sysdynlab/embed.html';
export const SYSDYNLAB_PROTOCOL = 'sdl-embed/1';

/** What the editor sends; only the fields this app reads. */
export type SysDynLabMessage =
    | { type: 'sdl:ready'; protocol: string; version: string }
    | { type: 'sdl:loaded'; warnings: { code: string; message: string; line?: number; varName?: string }[] }
    | { type: 'sdl:load-error'; message: string }
    | { type: 'sdl:changed'; dirty: boolean }
    | { type: 'sdl:save-data'; requestId: string; data: ArrayBuffer }
    | { type: 'sdl:save-error'; requestId: string; message: string }
    | { type: 'sdl:save-shortcut' }
    | { type: 'sdl:external-applied'; changed: boolean };

const TYPES = new Set<string>([
    'sdl:ready', 'sdl:loaded', 'sdl:load-error', 'sdl:changed', 'sdl:save-data', 'sdl:save-error', 'sdl:save-shortcut', 'sdl:external-applied',
]);

export const isSysDynLabMessage = (value: unknown): value is SysDynLabMessage =>
    !!value && typeof value === 'object' && TYPES.has((value as { type?: unknown }).type as string);
