import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Where the sources the style tests read live: the web app's `src/` and the
 * kit's `src/` (apps/ui-kit). The conventions are the app's and the kit's
 * alike, so a test walks both. A path is named by `relOf`: relative to its
 * own root, and the kit's under `ui-kit/` (an exception list names a kit file
 * as `ui-kit/components/StatusPane.tsx`).
 *
 * Not a test file: the style tests import it.
 */

export const appDir = fileURLToPath(new URL('..', import.meta.url));
export const kitDir = fileURLToPath(new URL('../../../ui-kit/src/', import.meta.url));

// The kit first: its sheets are read before the app's, as the page cascades them.
export const sourceRoots = [kitDir, appDir];

export const relOf = (path: string): string => (path.startsWith(kitDir) ? `ui-kit/${path.slice(kitDir.length)}` : path.slice(appDir.length));


/**
 * The page's global stylesheet as the tests read it: the kit's tokens and
 * shared vocabulary (apps/ui-kit styles/tokens.css, base.css) and the app's
 * `index.css`, in the order the page cascades them. A test that looks for a
 * token, a base rule or a class of the vocabulary reads this, and does not
 * care which package the rule sits in.
 */
export const pageCss = (): string =>
    [`${kitDir}styles/tokens.css`, `${kitDir}styles/base.css`, `${appDir}index.css`].map((path) => readFileSync(path, 'utf8')).join('\n');
