/**
 * What the sandboxed frame's host says and checks (SandboxFrame.tsx): the `sandbox` attribute, the key of a document,
 * and whether a message is the page's "ready" from this frame.
 */

export const SANDBOX_ATTRIBUTE = 'allow-scripts';

/**
 * The most a document posted to the frame may be: a page (`SIMULATION_MAX_CHARS`) and the conversation's pictures
 * the design area puts in it as `data:` URLs (`useDesignPictures.ts`). The frame's own limit
 * (`simulation-frame.html` `MAX_CHARS`) is this one.
 */
export const SANDBOX_DOCUMENT_MAX_CHARS = 32 * 1024 * 1024;

/** What the page in the frame says of its errors (`simulation-frame.html` tells them up as `simulation:error`). */
export interface PageError {
    kind: 'error' | 'rejection' | 'console';
    message: string;
}

/**
 * A page error, from a message of this frame's window (the host page passes up what the page's frame says under
 * `simulation:` types). The page is the model's and can say this as often as it likes: it is words to show and no more.
 */
export const pageErrorFrom = (event: Pick<MessageEvent, 'source' | 'origin' | 'data'>, frame: Window | null | undefined): PageError | null => {
    if (!frame || event.source !== frame || event.origin !== 'null') return null;
    const data = event.data as { type?: unknown; kind?: unknown; message?: unknown } | null;
    if (data?.type !== 'simulation:error' || typeof data.message !== 'string') return null;
    const kind = data.kind === 'rejection' || data.kind === 'console' ? data.kind : 'error';
    return { kind, message: data.message.slice(0, 1000) };
};

/** FNV-1a: enough to tell one document from the next for a React key. */
export function documentKey(html: string): string {
    let hash = 0x811c9dc5;
    for (let i = 0; i < html.length; i++) {
        hash ^= html.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return `${html.length}:${(hash >>> 0).toString(36)}`;
}

/** Whether a message is the page's "ready", from this frame. */
export const isReadyFrom = (event: Pick<MessageEvent, 'source' | 'origin' | 'data'>, frame: Window | null | undefined): boolean => {
    if (!frame || event.source !== frame) return false;
    if (event.origin !== 'null') return false;
    return (event.data as { type?: unknown } | null)?.type === 'preview-frame:ready';
};

