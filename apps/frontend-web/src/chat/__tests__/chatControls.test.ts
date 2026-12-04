import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { walk } from './sourceGraph';

/**
 * What the chat's parts share is the chat's own (`chatControls.skin.css`, by the names of `chatControls.tsx`), and the dialogs sit on the chat's
 * modal layer (`ui/modalLayer.ts`), not on a name of the kit's that a page's stylesheet could meet
 * (chat-ui-standalone-2026-11-14.md, U1c2). This holds that to the sources, so that a new part cannot slip back to
 * a kit class or a global one, and the dialogs keep the three things the modal layer asks of one: its `ref` and
 * its `onKeyDown` together, a marked backdrop, and no `autoFocus`.
 */

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');
const sources = walk(SRC).filter((file) => /\.tsx?$/.test(file) && !file.split(sep).includes('__tests__') && !file.includes(`${join(SRC, 'testing')}${sep}`));
const tsx = sources.filter((file) => file.endsWith('.tsx'));
const read = (file: string): string => readFileSync(file, 'utf8');
const rel = (file: string): string => relative(SRC, file).split(sep).join('/');
const parse = (file: string) => ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

/** The classes the kit and the chat's old skin sheet gave the parts by global names; none of them is drawn by name now. */
const FORMER_GLOBALS = [
    'animate-fade', 'animate-spin', 'confirm-dialog-badge', 'file-context-menu-item', 'glass', 'glass-input', 'gradient-text',
    'modal-backdrop', 'modal-backdrop--center', 'modal-backdrop--nested', 'modal-content', 'modal-content--fixed', 'modal-sheet',
    'ui-danger-solid', 'ui-field-hint', 'ui-field-label', 'ui-icon-button', 'ui-icon-button--bordered', 'ui-icon-button--danger',
    'ui-plain-button', 'ui-primary-action', 'ui-quiet-action', 'ui-secondary-action', 'ui-zoom-trigger', 'ui-zoom-trigger--block',
    'status-pane', 'is-active', 'is-open', 'is-stop', 'is-full', 'is-on',
    'chat-sessions-new', 'chat-session-row', 'chat-session-actions', 'chat-message-action', 'chat-composer-icon', 'chat-mode-chip',
    'chat-model-chip', 'chat-send-button', 'chat-frame', 'chat-subagent-toggle',
    // U1c3: the lightbox, the scrollbar, the dropdown, the menu and playback buttons.
    'media-lightbox', 'media-lightbox-stage', 'media-lightbox-bar', 'media-lightbox-svg', 'media-lightbox-image', 'vw-stage--gesture', 'vw-stage-content',
    'ui-oscroll', 'ui-oscroll-thumb', 'ui-oscroll-thumb-bar', 'ui-select', 'ui-select-trigger', 'ui-select-menu', 'ui-select-option', 'ui-select-value',
    'ui-drawer-button', 'mobile-only-flex', 'ui-playback-toggle',
];

/** The words in the strings and templates of every `className` (and of `class` of what is written as a string). */
const classWords = (file: string): Array<{ word: string; line: number }> => {
    const source = parse(file);
    const found: Array<{ word: string; line: number }> = [];
    const visit = (node: ts.Node) => {
        if (ts.isJsxAttribute(node) && ['className', 'imageClassName'].includes(node.name.getText(source)) && node.initializer) {
            const take = (inner: ts.Node) => {
                if (ts.isStringLiteralLike(inner) || ts.isTemplateHead(inner) || ts.isTemplateMiddle(inner) || ts.isTemplateTail(inner)) {
                    for (const word of inner.text.split(/\s+/)) if (word) found.push({ word, line: source.getLineAndCharacterOfPosition(inner.getStart(source)).line + 1 });
                }
                ts.forEachChild(inner, take);
            };
            take(node.initializer);
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
};

describe('the chat\'s shared look', () => {
    it('is drawn by no global name: no part names a class of the kit\'s or of the old skin sheet', () => {
        const named = tsx.flatMap((file) => classWords(file)
            .filter(({ word }) => FORMER_GLOBALS.includes(word))
            .map(({ word, line }) => `${rel(file)}:${line} ${word}`));
        expect(named).toEqual([]);
    });

    it('has no skin sheet any more, and no part imports one', () => {
        expect(existsSync(join(SRC, 'AIChat.skin.css'))).toBe(false);
        const importing = sources.filter((file) => /import\s+['"][^'"]*AIChat\.skin\.css['"]/.test(read(file)));
        expect(importing.map(rel)).toEqual([]);
    });

    it('takes the shared look through `controls` of `chatControls`, and no part imports its sheet: its rules are in the layer, so a part\'s own module rule is the one that holds', () => {
        const direct = sources.filter((file) => /chatControls\.skin\.css/.test(read(file)) && !file.endsWith('chatControls.tsx'));
        expect(direct.map(rel)).toEqual([]);
        const using = tsx.filter((file) => /import\s*\{\s*controls\s*\}\s*from\s*['"][^'"]*chatControls['"]/.test(read(file)));
        expect(using.length).toBeGreaterThan(15);
    });

    it('defines every class the parts take of it, and each name `controls` gives is a class of the sheet (a name nothing defines draws nothing)', () => {
        const css = read(join(SRC, 'chatControls.skin.css')).replace(/\/\*[\s\S]*?\*\//g, '');
        const defined = new Set([...css.matchAll(/\.(chat-ctl-[a-z0-9-]+)/g)].map((match) => match[1]));
        const table = [...read(join(SRC, 'chatControls.tsx')).matchAll(/^\s+([A-Za-z0-9]+): '(chat-ctl-[a-z0-9-]+)',$/gm)].map((match) => ({ key: match[1], name: match[2] }));
        expect(table.length).toBeGreaterThan(25);
        expect(table.filter(({ name }) => !defined.has(name)).map(({ key }) => key)).toEqual([]);
        const keys = new Set(table.map(({ key }) => key));
        const taken = tsx.flatMap((file) => [...read(file).matchAll(/\bcontrols\.([A-Za-z0-9]+)/g)].map((match) => ({ file: rel(file), name: match[1] })));
        expect(taken.length).toBeGreaterThan(60);
        expect(taken.filter(({ name }) => !keys.has(name)).map(({ file, name }) => `${file}: controls.${name}`)).toEqual([]);
    });

    it('is one layer and nothing but: no `!important`, no rule for an element or the page, every rule for a class of the chat\'s own (`chat-ctl-…`)', () => {
        const css = read(join(SRC, 'chatControls.skin.css')).replace(/\/\*[\s\S]*?\*\//g, '');
        expect(css).not.toMatch(/:global|!important|@import/);
        expect(css.trim()).toMatch(/^@layer global \{[\s\S]*\}$/);
        const selectors = css.split('{').slice(0, -1).map((chunk) => chunk.split('}').pop()!.trim()).filter((selector) => selector && !selector.startsWith('@') && !/^(from|to|\d+%)$/.test(selector));
        expect(selectors.length).toBeGreaterThan(40);
        // Every selector is made of the chat's classes (`:where()` and pseudo-classes round them): none begins with an element, `*`, `html` or `body`.
        expect(selectors.flatMap((selector) => selector.split(',').map((part) => part.trim())).filter((part) => !/^(?::where\()?\.chat-ctl-/.test(part))).toEqual([]);
    });
});

describe('a dialog of the chat', () => {
    const users = tsx.filter((file) => /import\s*\{[^}]*\buseChatModalLayer\b[^}]*\}\s*from\s*['"][^'"]*modalLayer['"]/.test(read(file)));

    it('is on the chat\'s modal layer, and the kit\'s is not used (the kit\'s part of the same name had its keys in the kit\'s own registry)', () => {
        expect(users.map(rel).sort()).toEqual([
            'CameraCaptureDialog.tsx', 'ChatInstructionsDialog.tsx', 'ChatMemoryDialog.tsx', 'ChatPlacesDialog.tsx', 'ChatScheduleDialog.tsx', 'ChatScoreDialog.tsx', 'ChatSessionList.tsx', 'SimulationCard.tsx', 'ui/ConfirmDialog.tsx', 'ui/MediaLightbox.tsx',
        ]);
        const kits = sources.filter((file) => /@sskrc\/ui-kit\/(?:hooks\/useChatModalLayer|components\/(?:ConfirmDialog|StatusPane))/.test(read(file)));
        expect(kits.map(rel)).toEqual([]);
    });

    it('spreads the ref and the key handler on the same element, a dialog being a ref that holds the keyboard', () => {
        const alone: string[] = [];
        for (const file of users) {
            const source = parse(file);
            const visit = (node: ts.Node) => {
                if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
                    const attributes = node.attributes.properties.filter(ts.isJsxAttribute);
                    const get = (name: string) => attributes.find((attribute) => attribute.name.getText(source) === name)?.initializer?.getText(source) ?? '';
                    const hasRef = /layerRef|\.layerRef/.test(get('ref'));
                    const hasKeys = /onKeyDown/.test(get('onKeyDown'));
                    if (hasRef !== hasKeys) alone.push(`${rel(file)}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`);
                }
                ts.forEachChild(node, visit);
            };
            visit(source);
        }
        expect(alone).toEqual([]);
    });

    it('marks every backdrop it draws, which the dialog beside it leaves live, and starts no field by `autoFocus`', () => {
        const unmarked: string[] = [];
        const autoFocused: string[] = [];
        let backdrops = 0;
        for (const file of users) {
            const source = parse(file);
            const visit = (node: ts.Node) => {
                if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
                    const attributes = node.attributes.properties.filter(ts.isJsxAttribute);
                    const named = (name: string) => attributes.find((attribute) => attribute.name.getText(source) === name);
                    if (/controls\.modalBackdrop\b/.test(named('className')?.initializer?.getText(source) ?? '')) {
                        backdrops += 1;
                        if (!named('data-chat-backdrop')) unmarked.push(`${rel(file)}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`);
                    }
                    if (named('autoFocus')) autoFocused.push(`${rel(file)}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`);
                }
                ts.forEachChild(node, visit);
            };
            visit(source);
        }
        // Instructions, memory, a conversation's places, schedules, camera, score, the enlarged simulation, and the confirm (its backdrop is the first of two siblings).
        expect(backdrops).toBe(8);
        expect(unmarked).toEqual([]);
        expect(autoFocused).toEqual([]);
        // The drawer's scrim is the same: marked, though it is no `modalBackdrop` (it is the drawer's own).
        expect(read(join(SRC, 'ChatSessionList.tsx'))).toMatch(/data-chat-backdrop=""/);
        expect(read(join(SRC, 'ChatSessionList.tsx'))).not.toMatch(/data-modal-backdrop/);
    });
});

// What a part says over a control that changes under the pointer is no longer held here: the controls' rules (look and
// `:hover`) are in the layer, and a part's own rule is a CSS Module's, in no layer, so it always outweighs them.

const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '');

// --- what the sheets say that only a browser draws ------------------------------------------------------------------------
//
// jsdom lays nothing out: these are held to the text of the sheets, so that what examples/check.mjs would show (and a
// run of it does) is not the only thing standing for them.

describe('what the sheets say that a browser draws', () => {
    const ruleBody = (css: string, selector: string): string => new RegExp(`(?:^|[}\\s])${selector.replace(/[.[\]]/g, '\\$&')}\\s*\\{([^}]*)\\}`).exec(stripComments(css))?.[1] ?? '';

    it('blurs what is behind a dialog and what is behind a plate', () => {
        const css = read(join(SRC, 'chatControls.skin.css'));
        expect(ruleBody(css, '.chat-ctl-modal-backdrop')).toMatch(/backdrop-filter:\s*blur\(4px\)/);
        expect(ruleBody(css, '.chat-ctl-modal-backdrop')).toMatch(/background:\s*var\(--chat-x-overlay-scrim\)/);
        expect(ruleBody(css, '.chat-ctl-modal-sheet')).toMatch(/backdrop-filter:\s*blur\(16px\)/);
        expect(ruleBody(css, '.chat-ctl-modal-content')).toMatch(/backdrop-filter:\s*blur\(16px\)/);
        expect(ruleBody(css, '.chat-ctl-glass')).toMatch(/backdrop-filter:\s*blur\(16px\)/);
    });

    it('keeps the actions of a row of the list in view below the narrow width, where there is no hover', () => {
        const css = stripComments(read(join(SRC, 'ChatSessionList.module.css')));
        const narrow = /@media \(max-width: 768px\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
        expect(narrow).toMatch(/\.rowActions\s*\{\s*display:\s*inline-flex;?\s*\}/);
        // Hidden otherwise, and shown by hover, focus inside or the open row.
        expect(ruleBody(css, '.rowActions')).toMatch(/display:\s*var\(--chat-hv-session-row-actions, none\)/);
        expect(css).toMatch(/\.row:focus-within \.rowActions/);
    });
});
