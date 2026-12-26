import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { walk } from './sourceGraph';

/**
 * What the chat's overlapping and operated parts are made of, held to the sources (chat-ui-standalone-2026-11-14.md,
 * U1c3): the lightbox, the enlarged picture, the scrollbar, the dropdown and the frame of a model's page are the chat's
 * own, so each is drawn by `ChatPortal` or in its own box, not by a way of its own onto the page; each is a CSS Module;
 * and nothing of the kit is imported.
 */

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');
const sources = walk(SRC).filter((file) => !file.split(sep).includes('__tests__') && !file.includes(`${join(SRC, 'testing')}${sep}`));
const read = (file: string): string => readFileSync(file, 'utf8');
const rel = (file: string): string => relative(SRC, file).split(sep).join('/');
const code = (file: string) => read(join(SRC, file)).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const cssWithoutComments = (file: string) => read(join(SRC, file)).replace(/\/\*[\s\S]*?\*\//g, '');

/** The sheets the chat keeps beside its sources (`walk` lists the TypeScript only). */
const sheets = readdirSync(SRC).filter((name) => name.endsWith('.css')).map((name) => join(SRC, name));

/** Every specifier a source imports (or `@import`s) that is the kit's, by file. */
const kitImports = (): Array<[string, string]> => [...sources, ...sheets].flatMap((file): Array<[string, string]> => {
    const text = read(file);
    if (file.endsWith('.css')) return [...text.matchAll(/@import\s+["']([^"']*@sskrc\/ui-kit[^"']*)["']/g)].map((match): [string, string] => [rel(file), match[1]]);
    if (!/\.tsx?$/.test(file)) return [];
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    return source.statements
        .filter((statement): statement is ts.ImportDeclaration => ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier))
        .map((statement) => (statement.moduleSpecifier as ts.StringLiteral).text)
        .filter((specifier) => specifier.startsWith('@sskrc/ui-kit'))
        .map((specifier): [string, string] => [rel(file), specifier]);
});

describe('what is still the kit\'s', () => {
    it('is nothing (U1d was the last: the words): no sheet, no part of the screen, no hook, no helper, no word', () => {
        expect(kitImports().map(([file, specifier]) => `${file} ${specifier}`).sort()).toEqual([]);
    });
});

describe('the parts that draw over the page or are operated', () => {
    const PARTS = ['ui/MediaLightbox.tsx', 'ui/ZoomableImage.tsx', 'ui/ScrollArea.tsx', 'ui/SelectMenu.tsx', 'ui/SandboxFrame.tsx'];

    it('reach the page by no way of their own: no portal, no `<body>`, no `container` to be told', () => {
        const found = PARTS.flatMap((file) => [/\bcreatePortal\b/, /document\.body/, /\busePortalTarget\b/, /\bcontainer\b/, /\blightboxContainer\b/, /\buseChatContainer\b/, /getElementById/]
            .filter((pattern) => pattern.test(code(file)))
            .map((pattern) => `${file} ${pattern}`));
        expect(found).toEqual([]);
    });

    it('draws the lightbox through `ChatPortal`, on the chat\'s modal layer, and the enlarged picture through the lightbox', () => {
        expect(code('ui/MediaLightbox.tsx')).toMatch(/<ChatPortal>/);
        expect(code('ui/MediaLightbox.tsx')).toMatch(/useChatModalLayer/);
        expect(code('ui/ZoomableImage.tsx')).toMatch(/<MediaLightbox\b/);
    });

    it('measures nothing of the screen for the scrollbar: its thumb is placed from the scroller\'s own numbers', () => {
        for (const file of ['ui/ScrollArea.tsx', 'ui/scrollThumb.ts']) {
            expect(code(file), file).not.toMatch(/getBoundingClientRect|getClientRects|innerHeight|innerWidth|visualViewport|elementFromPoint/);
        }
    });

    it('listens to no key on the window or the document (the keys are the part\'s own `onKeyDown`)', () => {
        for (const file of PARTS) expect(code(file), file).not.toMatch(/(?:window|document)\.addEventListener\(\s*['"]key/);
    });
});

describe('their sheets', () => {
    const MODULES = ['ui/ScrollArea.module.css', 'ui/MediaLightbox.module.css', 'ui/SelectMenu.module.css'];

    it('are CSS Modules and nothing but: no global rule, no layer, no `!important`, no import, a rule for a class only', () => {
        for (const file of MODULES) {
            const css = cssWithoutComments(file);
            expect(css, file).not.toMatch(/:global|@layer|!important|@import/);
            const selectors = css.split('{').slice(0, -1).map((chunk) => chunk.split('}').pop()!.trim()).filter((selector) => selector && !selector.startsWith('@'));
            expect(selectors.length, file).toBeGreaterThan(3);
            expect(selectors.flatMap((selector) => selector.split(',').map((part) => part.trim())).filter((part) => !/^(?::where\()?\./.test(part)), file).toEqual([]);
        }
    });

    it('read the chat\'s colours by the scope\'s names for them (`--chat-x-*`), and none of the kit\'s', () => {
        const KIT_COLOURS = /var\(--(?:text-primary|text-secondary|text-muted|border-color|border-strong|surface-color|surface-hover|surface-active|panel-strong|panel-bg|accent-primary|accent-solid|accent-soft|accent-border|viewer-canvas|scrollbar-thumb|scrollbar-thumb-hover|code-bg|bg-elevated)\b/;
        for (const file of [...MODULES, 'MiniAudioPlayer.module.css', 'ChatHeader.module.css']) expect(cssWithoutComments(file), file).not.toMatch(KIT_COLOURS);
        expect(cssWithoutComments('ui/SelectMenu.module.css')).toMatch(/var\(--chat-x-panel-strong\)/);
        expect(cssWithoutComments('ui/MediaLightbox.module.css')).toMatch(/var\(--chat-x-code-bg\)/);
        expect(cssWithoutComments('ui/ScrollArea.module.css')).toMatch(/var\(--chat-x-border-color\)/);
    });

    it('make the scrollbar a thing of its box: the box is the one it is placed in, the thumb is in it and not fixed to the screen, the native bar is hidden', () => {
        const css = cssWithoutComments('ui/ScrollArea.module.css');
        const rule = (name: string) => new RegExp(`\\.${name}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
        expect(rule('box')).toMatch(/position:\s*relative/);
        expect(rule('box')).toMatch(/isolation:\s*isolate/);
        expect(rule('thumb')).toMatch(/position:\s*absolute/);
        // Over what the scroller holds (a row with a `z-index` of its own), in the box's own stacking context.
        expect(rule('thumb')).toMatch(/z-index:\s*10\b/);
        expect(css).not.toMatch(/position:\s*fixed/);
        // A finger on it drags it; without this the browser takes the move for a scroll and cancels the pointer.
        expect(rule('thumb')).toMatch(/touch-action:\s*none/);
        expect(rule('thumb')).toMatch(/pointer-events:\s*none/);
        expect(css).toMatch(/\.thumb\[data-visible='true'\]\s*\{[^}]*pointer-events:\s*auto/);
        expect(rule('scroller')).toMatch(/scrollbar-width:\s*none/);
        expect(css).toMatch(/\.scroller::-webkit-scrollbar\s*\{[^}]*width:\s*0/);
    });

    it('lift the dropdown\'s plate above its own static neighbours (and no more: every band of the page is far above it)', () => {
        const rule = (name: string) => new RegExp(`\\.${name}\\s*\\{([^}]*)\\}`).exec(cssWithoutComments('ui/SelectMenu.module.css'))?.[1] ?? '';
        expect(rule('menu')).toMatch(/z-index:\s*20\b/);
        expect(rule('menu')).toMatch(/position:\s*absolute/);
    });

    it('keep the lightbox a screen of its own above the page\'s dialogs, a stage that takes the fingers, and a bar clear of the notch', () => {
        const css = cssWithoutComments('ui/MediaLightbox.module.css');
        const rule = (name: string) => new RegExp(`\\.${name}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
        expect(rule('lightbox')).toMatch(/position:\s*fixed/);
        expect(rule('lightbox')).toMatch(/inset:\s*0/);
        expect(rule('lightbox')).toMatch(/z-index:\s*var\(--chat-x-z-over-viewer\)/);
        expect(rule('stage')).toMatch(/touch-action:\s*none/);
        expect(rule('stage')).toMatch(/user-select:\s*none/);
        expect(rule('bar')).toMatch(/env\(safe-area-inset-top\)/);
    });

    it('give the menu button and the play button what a page\'s sheet used to give them: the button\'s own `display` and size (the host\'s `.mobile-only-flex`, the kit\'s `.ui-playback-toggle`)', () => {
        const rule = (file: string, name: string) => new RegExp(`\\.${name}\\s*\\{([^}]*)\\}`).exec(cssWithoutComments(file))?.[1] ?? '';
        const drawer = rule('ChatHeader.module.css', 'drawerButton');
        expect(drawer).toMatch(/border-radius:\s*var\(--chat-x-radius-3\)/);
        // Shown only below WIDE, where the app's sidebar is a drawer: above it the sidebar is a column and the button
        // opened nothing (chat-sidebar-with-workspace-2026-12-11.md).
        expect(drawer).toMatch(/display:\s*none/);
        expect(cssWithoutComments('ChatHeader.module.css')).toMatch(/@media \(max-width: 1024px\) \{[^@]*\.drawerButton \{\s*display: flex;/);
        const toggle = rule('MiniAudioPlayer.module.css', 'toggle');
        expect(toggle).toMatch(/width:\s*var\(--chat-x-control-4\)/);
        expect(toggle).toMatch(/height:\s*var\(--chat-x-control-4\)/);
        expect(toggle).toMatch(/border-radius:\s*50%/);
        expect(toggle).toMatch(/background:\s*var\(--chat-x-accent-solid\)/);
        expect(toggle).toMatch(/color:\s*var\(--chat-x-text-on-accent\)/);
    });

    it('put the list\'s column away beside a work area only on the desktop: below COMPACT the toggle goes and the list is the drawer again', () => {
        const header = cssWithoutComments('ChatHeader.module.css');
        expect(header).toMatch(/@media \(max-width: 768px\) \{\s*\.listToggle \{\s*display: none;/);
        // The title that opens the drawer shows where the list is one, narrow only: on a short screen (a phone on its
        // side) the list is a column, and the title there opened nothing.
        const blocks = [...header.matchAll(/@media ([^{]+)\{([\s\S]*?)\n\}/g)].map((match) => ({ query: match[1].trim(), body: match[2] }));
        const showing = blocks.filter((block) => /\.headerSession \{\s*display: inline-flex;/.test(block.body)).map((block) => block.query);
        expect(showing).toEqual(['(max-width: 768px)']);
        const list = cssWithoutComments('ChatSessionList.module.css');
        expect(list).toMatch(/^\.sessions\.sessionsCollapsed \{\s*display: none;/m);
        expect(list).toMatch(/@media \(max-width: 768px\) \{[^@]*\.sessions\.sessionsCollapsed \{\s*display: flex;/);
    });
});
