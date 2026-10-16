// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createNameTag, fillNameTag, peerName, remoteCursorCss } from '../collabCursors';

// security-review-fixes-2026-10-06.md SR-78: a peer's name went into a <style> in
// document.head as a `content` string, and a form feed ended that string.

const HOSTILE_NAME = 'eve\f} body { background: url(https://evil.example/x) } .x { content: "';

describe('peer carets in the shared editor', () => {
    it('builds the caret CSS from the client id and the colour only', () => {
        const css = remoteCursorCss(42, 'hsl(120 84% 60%)');
        expect(css).toContain('.yRemoteSelection-42');
        expect(css).toContain('.yRemoteSelectionHead-42');
        expect(css).not.toContain('content:');
        expect(css).not.toContain('::after');
    });

    it('puts the name in the tag as text, adding no style anywhere', () => {
        const before = document.head.innerHTML;
        const node = createNameTag(document);
        fillNameTag(node, HOSTILE_NAME, '#ff0000');
        expect(node.textContent).toBe(HOSTILE_NAME);
        expect(node.children).toHaveLength(0);
        expect(node.className).toBe('collab-name-tag');
        expect(node.style.borderColor).toBe('rgb(255, 0, 0)');
        expect(document.head.innerHTML).toBe(before);
    });

    // SR-56: the server writes `user.name` from the peer's session; nothing
    // else the peer put in its state is shown as its name.
    it('shows a peer under the name the server wrote, and nothing else it sent', () => {
        expect(peerName({ user: { name: 'carol', username: 'alice (admin)' } }, 7)).toBe('carol');
        expect(peerName({ user: { username: 'alice (admin)' } }, 7)).toBe('Client 7');
        expect(peerName({ user: { name: 42 } }, 7)).toBe('Client 7');
        expect(peerName(null, 7)).toBe('Client 7');
    });

    it('is how the editor draws names: none goes into its stylesheet', () => {
        // jsdom's URL is not node's, so the path is joined rather than resolved as a URL.
        const source = readFileSync(
            join(dirname(fileURLToPath(import.meta.url)), '..', 'CollaborativeMonacoEditor.tsx'),
            'utf8',
        );
        expect(source).not.toMatch(/content:\s*"/);
        expect(source).not.toContain('escapeCssContent');
        expect(source).toContain('fillNameTag(');
        expect(source).toContain('peerName(state, clientKey)');
        expect(source).not.toContain('userInfo.username');
    });
});
