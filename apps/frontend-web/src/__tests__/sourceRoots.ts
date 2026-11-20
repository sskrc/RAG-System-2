import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Where the sources the style tests read live: the web app's `src/`. The page's
 * sheets (the tokens, the shared vocabulary, the Markdown's rules, the shell)
 * and its components (the shared dialogs, the Markdown renderer, the keyboard)
 * are the app's own files since ui-kit was taken apart
 * (ui-kit-return-u4c-u4d-2026-11-15.md), so the conventions are held over the
 * one tree. A path is named by `relOf`: relative to `src/`.
 *
 * The chat (`src/chat/`) is a tree of its own inside it: it reads no sheet, token or class of
 * the page and the page reads none of its, its colours are the `--chat-*` the app gives it
 * (`styles/chatTheme.css`). `chatDir` names it for the tests that hold that line.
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
/** The chat's sources (`src/chat/`): a part of the app since it came back from its own repository. */
export const chatDir = join(appDir, 'chat') + sep;

export const sourceRoots = [appDir];

export const relOf = (path: string): string => path.slice(appDir.length);

/**
 * The page's global stylesheet as the tests read it: the tokens and shared
 * vocabulary (`styles/tokens.css`, `styles/base.css`) and `index.css`, in the
 * order the page cascades them. A test that looks for a token, a base rule or a
 * class of the vocabulary reads this, and does not care which file the rule sits in.
 */
export const pageCss = (): string =>
    [`${appDir}styles/tokens.css`, `${appDir}styles/base.css`, `${appDir}index.css`].map((path) => readFileSync(path, 'utf8')).join('\n');
