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

export const sourceRoots = [appDir, kitDir];

export const relOf = (path: string): string => (path.startsWith(kitDir) ? `ui-kit/${path.slice(kitDir.length)}` : path.slice(appDir.length));

