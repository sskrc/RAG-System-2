/**
 * What the sandboxed frame's host says and checks (SandboxFrame.tsx): the `sandbox` attribute, the key of a document,
 * and whether a message is the page's "ready" from this frame.
 */

export const SANDBOX_ATTRIBUTE = 'allow-scripts';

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

