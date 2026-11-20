import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * `e2e/lib.mjs` holds the generic half of the browser helpers (the Chrome of
 * the checks and what acts on a page), and AI-Router's and the chat's repositories each keep a
 * copy of that half as `apps/e2e-kit/chrome.mjs` for the checks of their own
 * packages. A fix to one has to reach the other, and the two repositories
 * cannot read each other's file, so each holds its own copy to the same
 * fingerprint of the functions below. The same test, with the same list and
 * the same fingerprint, is the AI-Router repository's
 * `apps/ai-router-admin/src/e2eKitCopy.test.ts`.
 *
 * When this fails, the helpers changed here: make the same change to the
 * other repository's copy, then replace the fingerprint in both tests. The
 * mock of the app's API (`mockApi`, `makeInodes`) is this app's alone and is
 * not part of it.
 */

const GENERIC = ['sleep', 'launch', 'evaluate', 'waitFor', 'frames', 'boxOf', 'byText', 'byLabel', 'clickAt', 'click', 'dblclick', 'selectRow', 'openRow', 'key', 'wheel', 'shot', 'text', 'stepper', 'save', 'tap', 'tapAt', 'touchDrag', 'pinch', 'doubleTap', 'openTouch'];
const FINGERPRINT = '1ae2348b0e7d5db2';

/** The top-level declaration of an exported helper: from its line to the next line that starts at the margin. */
const declaration = (text: string, name: string): string => {
    const lines = text.split('\n');
    const start = lines.findIndex((line) => new RegExp(`^export (async )?function ${name}\\b|^export const ${name} =`).test(line));
    if (start < 0) throw new Error(`${name} is not an exported helper of the file: the list above has to follow it`);
    let end = start + 1;
    while (end < lines.length && !/^[^\s})\]]/.test(lines[end])) end += 1;
    return lines.slice(start, end).join('\n').trimEnd();
};

describe('the browser helpers shared with the AI-Router\'s checks', () => {
    it('are the text the AI-Router\'s copy was made from (change both, then the fingerprint in both tests)', () => {
        const text = readFileSync(fileURLToPath(new URL('../../e2e/lib.mjs', import.meta.url)), 'utf8');
        const fingerprint = createHash('sha256').update(GENERIC.map((name) => declaration(text, name)).join('\n\n')).digest('hex').slice(0, 16);
        expect(fingerprint).toBe(FINGERPRINT);
    });
});
