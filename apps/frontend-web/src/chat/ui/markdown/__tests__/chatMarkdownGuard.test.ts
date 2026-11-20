import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// ChatMarkdown.skin.css is global: the document's elements are made by react-markdown and by the answer's own HTML, which
// carry names and not imports, so the sheet cannot be a CSS Module. What keeps it from the host's page (and the host's from it)
// is that every name in it is the chat's own and every rule starts at the chat's root. These are the things that, if one
// gave way, would reach the page, in the shape a person adds them in.

const DIR = fileURLToPath(new URL('..', import.meta.url));
// The skin is one `@layer global { … }` block (cssLayers.test.ts holds that); what the guard reads is what is inside it.
const css = readFileSync(join(DIR, 'ChatMarkdown.skin.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*@layer global \{/, '').replace(/\}\s*$/, '');

/** The selectors of every rule of a flat sheet, one by one. */
const selectors = (text: string): string[] => text.split('}').flatMap((rule) => {
    const head = rule.split('{')[0].trim();
    return head === '' ? [] : head.split(',').map((selector) => selector.trim());
});

const withoutComments = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const sources = readdirSync(DIR).filter((name) => /\.(ts|tsx)$/.test(name)).map((name) => [name, withoutComments(readFileSync(join(DIR, name), 'utf8'))] as const);

/** The names of classes a source writes in a string that is meant to be a class (`className="…"`, a template of one, `class="…"`). */
const classesWritten = (text: string): string[] => [...text.matchAll(/(?:className|class)=(?:"([^"]*)"|\{`([^`]*)`\}|\{'([^']*)'\})/g)]
    .flatMap((match) => (match[1] ?? match[2] ?? match[3]).replace(/\$\{[^}]*\}/g, ' ').split(/\s+/))
    .filter((name) => name !== '');

/** KaTeX's own names that the sheet gives a block of its own (`.katex-display`), and the two modifiers highlight.js puts after a title's class. */
const NOT_THE_CHATS = new Set(['katex-display', 'function_', 'class_']);

describe('ChatMarkdown.skin.css', () => {
    it('has rules (the guard reads the sheet it means to)', () => {
        expect(selectors(css).length).toBeGreaterThan(250);
    });

    it('starts every rule at the root: `.chat-md`, never a bare element, a bare class, `html`, `body`, `:root` or `*`', () => {
        const loose = selectors(css).filter((selector) => !/^\.chat-md(?![\w-])/.test(selector));
        expect(loose).toEqual([]);
        // (A `*` after the root, in the Bootstrap table rules' `> *`, is a child of the document's own table.)
        expect(selectors(css).filter((selector) => /^(html|body|:root|\*)/.test(selector))).toEqual([]);
    });

    it('names no class that is not the chat\'s (`chat-md-…`), but the three of KaTeX and highlight.js', () => {
        const names = [...css.matchAll(/\.([A-Za-z_][\w-]*)/g)].map((match) => match[1]).filter((name) => !/^\d/.test(name));
        expect(names.filter((name) => !name.startsWith('chat-md') && !NOT_THE_CHATS.has(name))).toEqual([]);
    });

    it('has no `!important`, no `:global`, no `@import`, no `@layer`, no `@font-face` and no `url(`: it moves nothing but its own', () => {
        expect(css).not.toMatch(/!important|:global|@import|@layer|@font-face|url\(/);
    });

    it('writes no colour: a hex, a function, or a named one (the colours are `--chat-*` and what is made of them)', () => {
        expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/);
    });
});

describe('the names the code writes', () => {
    it('are the chat\'s (`chat-md-…`) wherever the code writes a class: no short global name from it either', () => {
        // (`codeText.ts` writes the prefix highlight.js's classes are given, in a pattern and its replacement: read below.)
        const wrong = sources.filter(([name]) => name !== 'codeText.ts').flatMap(([name, text]) => classesWritten(text).filter((c) => !c.startsWith('chat-md')).map((c) => `${name}: ${c}`));
        expect(wrong).toEqual([]);
    });

    it('each has a rule (but the callout\'s and the two a document supplies), and each rule of the blocks has a name that is written', () => {
        const written = new Set(sources.flatMap(([, text]) => [...text.matchAll(/chat-md-[a-z0-9-]+/g)].map((match) => match[0])));
        const styled = new Set([...css.matchAll(/\.(chat-md-[a-z0-9-]+)/g)].map((match) => match[1]));
        // A name the code writes has a rule; a document-supplied family (`chat-md-bs-*` by the rename, `chat-md-hljs-*` by the prefix, the `chat-md-alert--*` of the plugins, `chat-md-task-list`, `chat-md-footnotes`) is written by a pattern.
        const unstyled = [...written].filter((name) => !styled.has(name) && !/^chat-md-(alert--|bs-|hljs|task-list-item$|sr-only$|footnote-backref$)/.test(name) && name !== 'chat-md-' && name !== 'chat-md-alert--' && !name.endsWith('-'));
        expect(unstyled).toEqual([]);
        const stale = [...styled].filter((name) => !written.has(name) && !/^chat-md-(alert--|bs-|hljs-)/.test(name));
        expect(stale).toEqual([]);
    });

    it('write no colour of their own and import nothing of the kit', () => {
        for (const [name, text] of sources) {
            expect(text, name).not.toMatch(/@sskrc\/ui-kit/);
            expect(text, name).not.toMatch(/\bGrowi|growi-/);
        }
    });

    it('draw over the page only through the chat\'s own lightbox: no portal, no `document.body`, no container', () => {
        for (const [name, text] of sources) {
            if (name === 'mermaidFrameClient.ts') continue; // the hidden frame of the renderer: nothing is drawn by it
            expect(text, name).not.toMatch(/\bcreatePortal\b|document\.body|\bcontainer\b|lightboxContainer|useChatContainer/);
        }
    });
});

describe('the old names', () => {
    const SRC = join(DIR, '..', '..');
    const all = (dir: string): string[] => readdirSync(dir).flatMap((entry) => {
        const path = join(dir, entry);
        if (statSync(path).isDirectory()) return entry === '__tests__' || entry === 'node_modules' ? [] : all(path);
        return /\.(tsx?|css)$/.test(entry) ? [path] : [];
    });

    it('are written by no source of the chat: not `markdown-content` (a global name the answer wore, which a page could style), not `growi-…`', () => {
        const found = all(SRC).filter((path) => /\bmarkdown-content\b|\bgrowi-|GrowiMarkdown/.test(withoutComments(readFileSync(path, 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '')));
        expect(found.map((path) => path.slice(SRC.length + 1))).toEqual([]);
    });
});
