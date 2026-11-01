import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Where the sources the style tests read live: the web app's `src/`, the
 * kit's `src/` (apps/ui-kit) and the chat's `src/` (apps/chat-ui). The
 * conventions are the app's, the kit's and the chat's alike, so a test walks
 * all three. A path is named by `relOf`: relative to its own root, the kit's
 * under `ui-kit/` and the chat's under `chat-ui/` (an exception list names a
 * kit file as `ui-kit/components/StatusPane.tsx`, a chat file as
 * `chat-ui/ChatMessage.tsx`).
 *
 * Not a test file: the style tests import it.
 */

export const appDir = fileURLToPath(new URL('..', import.meta.url));
export const kitDir = fileURLToPath(new URL('../../../ui-kit/src/', import.meta.url));
export const chatDir = fileURLToPath(new URL('../../../chat-ui/src/', import.meta.url));

// The kit first: its sheets are read before the app's, as the page cascades them.
export const sourceRoots = [kitDir, chatDir, appDir];

/** Each package's name in a path, and where it is (the app's files carry none). */
const PACKAGE_ROOTS: [string, string][] = [['ui-kit', kitDir], ['chat-ui', chatDir]];

export const relOf = (path: string): string => {
    const owner = PACKAGE_ROOTS.find(([, dir]) => path.startsWith(dir));
    return owner ? `${owner[0]}/${path.slice(owner[1].length)}` : path.slice(appDir.length);
};


/**
 * The page's global stylesheet as the tests read it: the kit's tokens and
 * shared vocabulary (apps/ui-kit styles/tokens.css, base.css) and the app's
 * `index.css`, in the order the page cascades them. A test that looks for a
 * token, a base rule or a class of the vocabulary reads this, and does not
 * care which package the rule sits in.
 */
export const pageCss = (): string =>
    [`${kitDir}styles/tokens.css`, `${kitDir}styles/base.css`, `${appDir}index.css`].map((path) => readFileSync(path, 'utf8')).join('\n');
