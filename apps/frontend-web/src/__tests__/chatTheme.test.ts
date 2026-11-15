import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CHAT_COLORS } from '@sskrc/chat-ui/chatColors';
import { pageCss } from './sourceRoots';

/**
 * The chat's colours are the app's side of a contract: the chat reads 48
 * `--chat-*` variables and nothing else of the page, and `styles/chatTheme.css`
 * gives each the value the app's token of the same role has
 * (ai-chat-v0-2-0-adoption-2026-11-15.md). Held here:
 *
 * - the file writes exactly the chat's `CHAT_COLORS`, no fewer (a colour left
 *   out would be the chat's own default inside the app's page: two palettes in
 *   one screen) and no more (a name the chat does not read);
 * - each is `var(--<same role>)`, and that token is defined by the app for both
 *   themes (a token that is not there would leave the chat with nothing).
 */

const sheet = readFileSync(fileURLToPath(new URL('../styles/chatTheme.css', import.meta.url)), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const declared = new Map([...sheet.matchAll(/(--chat-[\w-]+):\s*([^;]+);/g)].map((match) => [match[1], match[2].trim()]));
const tokens = pageCss().replace(/\/\*[\s\S]*?\*\//g, '');

/** The declarations of the blocks whose selector is `selector`, as `{name: value}` merged. */
const definedIn = (selector: RegExp): Set<string> => {
    const names = new Set<string>();
    for (const block of tokens.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (!selector.test(block[1])) continue;
        for (const declaration of block[2].matchAll(/(--[\w-]+)\s*:/g)) names.add(declaration[1]);
    }
    return names;
};

describe('the chat\'s colours', () => {
    it('are the 48 of the chat, all of them and only them', () => {
        expect(CHAT_COLORS).toHaveLength(48);
        expect([...declared.keys()].sort()).toEqual([...CHAT_COLORS].sort());
    });

    it('each take the app\'s token of the same role', () => {
        for (const [name, value] of declared) expect(value, name).toBe(`var(--${name.slice('--chat-'.length)})`);
    });

    it('from tokens the app defines in the dark theme and in the light one', () => {
        const dark = definedIn(/:root|data-theme='dark'/);
        const light = definedIn(/data-theme='light'/);
        for (const [, value] of declared) {
            const token = value.slice('var('.length, -1);
            expect(dark.has(token), `${token} in dark`).toBe(true);
            // A light theme that does not redefine a token has the dark one's value.
            expect(dark.has(token) || light.has(token), `${token} in light`).toBe(true);
        }
    });

    it('are written where every themed subtree resolves them again', () => {
        expect(sheet).toMatch(/:root,\s*\[data-theme\]\s*\{/);
    });
});
