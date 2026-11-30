/**
 * How a peer's caret and name show in the shared editor.
 *
 * The caret and the selection are classes y-monaco puts on Monaco's
 * decorations, so they are CSS, built from the peer's colour alone (already
 * checked against an allowlist, PA-222). The name is not CSS. A peer picks it,
 * and it used to go into the same <style> in document.head as a `content`
 * string, where one character the escaping missed (a form feed ends a CSS
 * string) let any peer with write access add rules to the whole app
 * (security-review-fixes-2026-10-06.md SR-78). The name is now the text of a DOM
 * node that Monaco places over the caret as a content widget.
 */

/**
 * The rules for one peer's selection and caret. `clientKey` is the awareness
 * client id (a number) and `color` a value `safeRemoteColor` let through.
 */
export const remoteCursorCss = (clientKey: number, color: string): string => `
.yRemoteSelection-${clientKey} {
  background-color: color-mix(in srgb, ${color} 24%, transparent) !important;
  border-radius: 2px;
}
.yRemoteSelectionHead-${clientKey} {
  position: relative;
  display: inline-block;
  width: 0;
  min-width: 0;
  height: 1.35em;
  margin-left: -1px;
  border-left: 2px solid ${color};
  vertical-align: text-top;
  box-shadow: 0 0 0 1px color-mix(in srgb, ${color} 35%, transparent);
  z-index: 8;
}`;

/**
 * The name a peer's caret is shown under: `user.name` of its awareness state,
 * which the server writes from the peer's session over whatever the peer sent
 * (editor_collab/awareness.rs `stamp_awareness`, security-review-fixes-2026-10-06.md SR-56).
 * No other field the peer chose is read as who it is.
 */
export const peerName = (state: unknown, clientKey: number): string => {
    const user = state && typeof state === 'object' ? (state as { user?: unknown }).user : undefined;
    const name = user && typeof user === 'object' ? (user as { name?: unknown }).name : undefined;
    return (typeof name === 'string' ? name.trim() : '') || `Client ${clientKey}`;
};

/** A name tag node (`.collab-name-tag` in index.css), empty until filled. */
export const createNameTag = (doc: Document): HTMLDivElement => {
    const node = doc.createElement('div');
    node.className = 'collab-name-tag';
    return node;
};

/** Puts `name` in the tag as text and edges it in the peer's colour. */
export const fillNameTag = (node: HTMLElement, name: string, color: string): void => {
    if (node.textContent !== name) node.textContent = name;
    node.style.borderColor = color;
};
