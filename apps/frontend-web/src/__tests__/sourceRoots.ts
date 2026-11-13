import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Where the sources the style tests read live: the web app's `src/`, the
 * kit's `src/` and the chat's `src/`. The kit and the chat are packages of
 * other repositories (sskrc/ui-kit and sskrc/ai-chat), which the install puts in
 * node_modules from their Releases' tarballs (ai-assets-s2-rn12-2026-11-13.md);
 * the page is all three together, and its conventions are held over the whole of it (the checks of the packages' own
 * sources, the style ones, exist only here: their own repositories do not
 * hold them). A path is named by `relOf`: relative to its own root, the kit's
 * under `ui-kit/` and the chat's under `chat-ui/` (an exception list names a
 * kit file as `ui-kit/components/StatusPane.tsx`, a chat file as
 * `chat-ui/ChatMessage.tsx`).
 *
 * Not a test file: the style tests import it.
 */

/**
 * Where an installed package of another repository is: above a file its
 * `exports` names (none of them names package.json).
 */
export function packageRoot(name: string, exportedFile: string): string {
    let dir = dirname(createRequire(import.meta.url).resolve(`${name}/${exportedFile}`));
    while (!existsSync(join(dir, 'package.json')) || (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name?: string }).name !== name) dir = dirname(dir);
    return dir;
}

export const appDir = fileURLToPath(new URL('..', import.meta.url));
export const kitDir = join(packageRoot('@sskrc/ui-kit', 'assets/theme-init.js'), 'src') + sep;
export const chatDir = join(packageRoot('@sskrc/chat-ui', 'assets/simulation-frame.html'), 'src') + sep;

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
 * shared vocabulary (the ui-kit package's styles/tokens.css, base.css) and the
 * app's `index.css`, in the order the page cascades them. A test that looks
 * for a token, a base rule or a class of the vocabulary reads this, and does
 * not care which package the rule sits in.
 */
export const pageCss = (): string =>
    [`${kitDir}styles/tokens.css`, `${kitDir}styles/base.css`, `${appDir}index.css`].map((path) => readFileSync(path, 'utf8')).join('\n');
