import { readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { walk } from './sourceGraph';

/**
 * Everything the chat lays over the page is drawn on its layer, through `ChatPortal`
 * (chat-ui-standalone-2026-11-14.md, 4.2 and 9.2; chat-ui-standalone-u1def-2026-11-15.md). Left to draw on
 * its own, a part lands on `<body>` outside the layer that wears the chat's colours and holds the keyboard.
 * So in the chat's sources:
 *
 *  - `createPortal` is `chatLayer.ts`'s alone (`ChatPortal` is how a part draws over the page);
 *  - what is put on `<body>` is the layer (`chatLayer.ts`) and the two things below that are no part of the screen;
 *  - the layer is made in one place, once;
 *  - the Mermaid frame, which is put on `<body>` hidden, is held by the parts that draw charts and let go of
 *    with the last of them, so a chat taken off the page leaves neither it nor its `message` listener behind.
 */

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');
const sources = walk(SRC).filter((file) => !file.split(sep).includes('__tests__') && !file.startsWith(`${join(SRC, 'testing')}${sep}`));
const rel = (file: string): string => relative(SRC, file).split(sep).join('/');
/** The file without its comments (a `//` in a string, such as a URL, is kept). */
const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
const read = (file: string): string => readFileSync(join(SRC, file), 'utf8');

const PORTAL = /\bcreatePortal\b/;
/** A put onto `<body>` or `<html>`. (Reading its children, as `scoreDrawing.ts` does to take back a stray, puts nothing.) */
const PUTS_ON_BODY = /\bdocument\s*\.\s*(?:body|documentElement)\s*\.\s*(?:append|appendChild|prepend|insertBefore|insertAdjacentElement|insertAdjacentHTML|replaceChildren)\b/;
const MAKES_LAYER = /['"]data-ai-chat-layer['"]|\bdataset\s*\.\s*aiChatLayer\b/;

/** What may put something on `<body>` besides the layer, and why. */
const BODY_ALLOWED: Record<string, string> = {
    'chatLayer.ts': 'the layer itself, made once and put on body while a chat is on the page',
    'ui/markdown/mermaidFrameClient.ts': 'the hidden frame that lays charts out: nothing drawn, aria-hidden, held and let go of (holdMermaidFrame)',
};

/** The sources that match `pattern`, comments aside. */
const filesWith = (pattern: RegExp, files: Array<[string, string]> = sources.map((file): [string, string] => [rel(file), readFileSync(file, 'utf8')])): string[] =>
    files.filter(([, text]) => pattern.test(code(text))).map(([file]) => file).sort();

describe('what is drawn over the page', () => {
    it('reads the sources', () => {
        expect(sources.length).toBeGreaterThan(80);
        expect(sources.map(rel)).toEqual(expect.arrayContaining(['chatLayer.ts', 'ui/markdown/mermaidFrameClient.ts']));
    });

    it('is drawn through `ChatPortal`: `createPortal` is `chatLayer.ts`\'s alone', () => {
        expect(filesWith(PORTAL)).toEqual(['chatLayer.ts']);
    });

    it('puts nothing on `<body>` but the layer, and what is no part of the screen (each with its reason)', () => {
        expect(filesWith(PUTS_ON_BODY)).toEqual(Object.keys(BODY_ALLOWED).sort());
        for (const [file, why] of Object.entries(BODY_ALLOWED)) expect(why.split(/\s+/).length, file).toBeGreaterThan(4);
    });

    it('makes the layer in one place, once', () => {
        expect(filesWith(MAKES_LAYER)).toEqual(['chatLayer.ts']);
        const text = code(read('chatLayer.ts'));
        expect(text.match(MAKES_LAYER)).toHaveLength(1);
        expect(text.match(/\bmakeLayer\b/g)).toHaveLength(2); // its definition, and the one `useState(makeLayer)`
        expect(text).toMatch(/useState\(makeLayer\)/);
    });

    it('gives no part a place to be told: no `container`, no `useChatContainer`, no `lightboxContainer`', () => {
        expect(filesWith(/\buseChatContainer\b|\blightboxContainer\b|\bcontainer=\{/)).toEqual([]);
    });
});

describe('the Mermaid frame', () => {
    const client = code(read('ui/markdown/mermaidFrameClient.ts'));

    it('is let go of: the last holder takes the frame off `<body>` and the listener off the window', () => {
        expect(client).toMatch(/export const holdMermaidFrame\b/);
        expect(client).toMatch(/if \(holders === 0\) resetMermaidFrame\(\)/);
        expect(client).toMatch(/window\.removeEventListener\(\s*'message'\s*,\s*onMessage\s*\)/);
        expect(client).toMatch(/state\.element\.remove\(\)/);
        // One listener, added once, and only while held or rendering.
        expect(client.match(/window\.addEventListener\(/g)).toHaveLength(1);
    });

    it('is held by every part that draws a chart, for as long as it is mounted', () => {
        const drawing = filesWith(/\brenderMermaid\b/).filter((file) => file !== 'ui/markdown/mermaidFrameClient.ts');
        expect(drawing).toEqual(['ui/markdown/diagrams.tsx']);
        for (const file of drawing) expect(code(read(file)), file).toMatch(/useEffect\(\(\) => holdMermaidFrame\(\), \[\]\)/);
    });
});

// What the checks above see, on text that breaks them and text that does not.
describe('the guard of the layer sees', () => {
    const only = (pattern: RegExp, text: string) => filesWith(pattern, [['A.tsx', text]]);

    it('a portal, however it is imported, and not one in a comment', () => {
        expect(only(PORTAL, "import { createPortal } from 'react-dom'; createPortal(x, y);")).toEqual(['A.tsx']);
        expect(only(PORTAL, '// createPortal(x, y)\n/* createPortal */ const a = 1;')).toEqual([]);
    });

    it('a put on `<body>` or `<html>`, and not a read of its children or a put on another node', () => {
        for (const text of ['document.body.append(x);', 'document.body.appendChild(x)', 'document . body . prepend(x)', 'document.body.insertBefore(x, y)', 'document.documentElement.append(x)', 'document.body.insertAdjacentHTML("beforeend", s)', 'document.body.replaceChildren()']) {
            expect(only(PUTS_ON_BODY, text), text).toEqual(['A.tsx']);
        }
        for (const text of ['Array.from(document.body.children)', 'host.append(x)', 'document.body.removeChild(x)', 'document.body.contains(x)', '// document.body.append(x)']) {
            expect(only(PUTS_ON_BODY, text), text).toEqual([]);
        }
    });

    it('a second place that makes the layer', () => {
        expect(only(MAKES_LAYER, "div.setAttribute('data-ai-chat-layer', '')")).toEqual(['A.tsx']);
        expect(only(MAKES_LAYER, 'div.dataset.aiChatLayer = ""')).toEqual(['A.tsx']);
        expect(only(MAKES_LAYER, "const LAYER = '[data-ai-chat-layer]';")).toEqual([]);
    });
});
