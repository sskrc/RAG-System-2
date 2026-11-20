import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * What a page's own rules for the TYPE of an element (a reboot: `button { font: inherit }`, `img { vertical-align: middle }`,
 * `button:not(:disabled) { cursor: pointer }`) must not decide for the chat's answers (chat-ui-standalone-2026-11-14.md, U1c5; M5 of its
 * measures): the chat writes them itself, with a rule that is heavier than the page's (the examples' hostile page is held to this in a
 * browser, examples/check.mjs). And the one label the contract of the contrast did not hold.
 */
const src = (file: string) => readFileSync(join(process.cwd(), 'src', 'chat', file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const squash = (text: string) => text.replace(/\s+/g, ' ');

describe('the chat\'s type for what a document draws', () => {
    const markdown = squash(src('ui/markdown/ChatMarkdown.skin.css'));

    it('writes the font of a button, the baseline of a picture and the pointer of a button that can be pressed, on `.chat-md`', () => {
        expect(markdown).toContain('.chat-md button { font: inherit; }');
        expect(markdown).toContain('.chat-md img { vertical-align: baseline; }');
        expect(markdown).toContain('.chat-md button:not(:disabled) { cursor: pointer; }');
    });

    it('paints the plain text of a block of code with `--chat-syntax-plain`, and leaves the code of a notice in the ink it is in', () => {
        expect(markdown).toContain('.chat-md .chat-md-code-block pre code { color: var(--chat-x-syntax-plain); }');
        expect(/\.chat-md pre code \{[^}]*\}/.exec(markdown)?.[0]).toContain('color: inherit;');
    });

    it('keeps the picture\'s trigger `zoom-in` over both, and the code language label off the muted ink', () => {
        expect(squash(src('chatControls.skin.css'))).toContain('.chat-ctl-zoom-trigger.chat-ctl-zoom-trigger:not(:disabled) { cursor: zoom-in; }');
        const label = /\.chat-md \.chat-md-code-language \{[^}]*\}/.exec(markdown)?.[0] ?? '';
        expect(label).toContain('color: var(--chat-x-text-secondary)');
        expect(label).not.toContain('text-muted');
    });
});
