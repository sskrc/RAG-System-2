import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { walk } from './sourceGraph';

/**
 * What the chat's parts share is the chat's own (`chatControls.module.css`), and the dialogs sit on the chat's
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
    'ui-plain-button', 'ui-primary-action', 'ui-quiet-action', 'ui-secondary-action', 'ui-text-ellipsis', 'ui-zoom-trigger', 'ui-zoom-trigger--block',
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

    it('imports the shared sheet before any other module of its own, so that where both say the same thing the part\'s is the later', () => {
        const wrong: string[] = [];
        let using = 0;
        for (const file of tsx) {
            const imports = [...read(file).matchAll(/^import\s+(?:\w+\s+from\s+)?['"]([^'"]+\.module\.css)['"];?$/gm)].map((match) => match[1]);
            const at = imports.findIndex((path) => path.endsWith('chatControls.module.css'));
            if (at < 0) continue;
            using += 1;
            if (at !== 0) wrong.push(`${rel(file)}: ${imports.join(', ')}`);
        }
        expect(using).toBeGreaterThan(15);
        expect(wrong).toEqual([]);
    });

    it('defines every class the parts take of it, and each is a class of the module (a name nothing defines is `undefined` in the page)', () => {
        const css = read(join(SRC, 'chatControls.module.css')).replace(/\/\*[\s\S]*?\*\//g, '');
        const defined = new Set([...css.matchAll(/\.([A-Za-z][A-Za-z0-9]*)\b/g)].map((match) => match[1]));
        const taken = tsx.flatMap((file) => {
            const text = read(file);
            if (!/chatControls\.module\.css/.test(text)) return [];
            return [...text.matchAll(/\bcontrols\.([A-Za-z0-9]+)/g)].map((match) => ({ file: rel(file), name: match[1] }));
        });
        expect(taken.length).toBeGreaterThan(60);
        expect(taken.filter(({ name }) => !defined.has(name)).map(({ file, name }) => `${file}: controls.${name}`)).toEqual([]);
    });

    it('is a module and nothing but: no global rule, no layer, no `!important`, no rule for an element or the page', () => {
        const css = read(join(SRC, 'chatControls.module.css')).replace(/\/\*[\s\S]*?\*\//g, '');
        expect(css).not.toMatch(/:global|@layer|!important|@import/);
        const selectors = css.split('{').slice(0, -1).map((chunk) => chunk.split('}').pop()!.trim()).filter((selector) => selector && !selector.startsWith('@') && !/^(from|to|\d+%)$/.test(selector));
        expect(selectors.length).toBeGreaterThan(40);
        // Every selector is made of classes (`:where()` and pseudo-classes round them): none begins with an element, `*`, `html` or `body`.
        expect(selectors.flatMap((selector) => selector.split(',').map((part) => part.trim())).filter((part) => !/^(?::where\()?\./.test(part))).toEqual([]);
    });
});

describe('a dialog of the chat', () => {
    const users = tsx.filter((file) => /import\s*\{[^}]*\buseModalLayer\b[^}]*\}\s*from\s*['"][^'"]*modalLayer['"]/.test(read(file)));

    it('is on the chat\'s modal layer, and the kit\'s is not used (the kit\'s part of the same name had its keys in the kit\'s own registry)', () => {
        expect(users.map(rel).sort()).toEqual([
            'CameraCaptureDialog.tsx', 'ChatInstructionsDialog.tsx', 'ChatScoreDialog.tsx', 'ChatSessionList.tsx', 'SimulationCard.tsx', 'ui/ConfirmDialog.tsx', 'ui/MediaLightbox.tsx',
        ]);
        const kits = sources.filter((file) => /@sskrc\/ui-kit\/(?:hooks\/useModalLayer|components\/(?:ConfirmDialog|StatusPane))/.test(read(file)));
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
        // Instructions, camera, score, the enlarged simulation, and the confirm (its backdrop is the first of two siblings).
        expect(backdrops).toBe(5);
        expect(unmarked).toEqual([]);
        expect(autoFocused).toEqual([]);
        // The drawer's scrim is the same: marked, though it is no `modalBackdrop` (it is the drawer's own).
        expect(read(join(SRC, 'ChatSessionList.tsx'))).toMatch(/data-chat-backdrop=""/);
        expect(read(join(SRC, 'ChatSessionList.tsx'))).not.toMatch(/data-modal-backdrop/);
    });
});

// --- what a part says over a control that changes under the pointer ------------------------------------------------------
//
// A control (`controls.iconButton`, `controls.composerIcon`, ...) changes under the pointer by a `:hover` rule of two
// classes' weight. A part that wears it with a class of its own, and says in that class what the hover also says
// (`color`, `background`), is held down by the hover while the pointer is on it unless its rule weighs as much and comes
// later: the microphone that is recording is red until the hand is put on it, and a hand is on it all the time it is held.
// (The order is the order of the imports, held above.) The kit's layer used to put every one of its rules below every rule of the
// part's; a module is no layer, so this is held rule by rule.

interface Rule {
    selector: string;
    properties: Set<string>;
}

const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '');

/** The rules that hold declarations (those in an `@media` too), one per selector of a list. */
export const rulesOf = (css: string): Rule[] => [...stripComments(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, selectors, body]) => {
    const properties = new Set([...body.matchAll(/(?:^|;)\s*([a-z-]+)\s*:/g)].map((match) => match[1]));
    return selectors.split(',').map((selector) => selector.trim()).filter((selector) => selector.includes('.')).map((selector) => ({ selector, properties }));
});

/** The weight of a selector: its classes, attributes and pseudo-classes (not `:where()`, not a pseudo-element). */
export const weightOf = (selector: string): number => {
    const bare = selector.replace(/:where\([^)]*\)/g, '');
    return (bare.match(/\.[A-Za-z_][\w-]*/g) ?? []).length + (bare.match(/\[[^\]]+\]/g) ?? []).length + (bare.match(/(?<!:):(?!:)(?!where)[a-z-]+/g) ?? []).length;
};

const HOVER = /:(?:hover|focus-visible)\b/;

/**
 * What of `own` (the part's rules) is held down by a hover of `controlsRules` on a control it wears: for each class `part` says
 * it wears with `control`, each rule of the part for it that sets what the control's hover sets, and weighs less than that hover,
 * unless the part says its own hover for it.
 */
export const cascadeFindings = (controlsRules: Rule[], own: Rule[], wears: Array<{ control: string; part: string }>): string[] => {
    const findings: string[] = [];
    for (const { control, part } of wears) {
        const hovers = controlsRules.filter((rule) => rule.selector.includes(`.${control}`) && HOVER.test(rule.selector));
        for (const rule of own.filter((candidate) => new RegExp(`\\.${part}(?![\\w-])`).test(candidate.selector) && !HOVER.test(candidate.selector))) {
            const hasOwnHover = own.some((candidate) => new RegExp(`\\.${part}(?![\\w-])`).test(candidate.selector) && HOVER.test(candidate.selector));
            for (const hover of hovers) {
                const shared = [...rule.properties].filter((property) => hover.properties.has(property));
                if (shared.length > 0 && !hasOwnHover && weightOf(rule.selector) < weightOf(hover.selector)) {
                    findings.push(`${rule.selector} sets ${shared.join(', ')}, which ${hover.selector} sets under the pointer, and weighs ${weightOf(rule.selector)} against ${weightOf(hover.selector)}`);
                }
            }
        }
    }
    return findings;
};

describe('what a part says over a control that changes under the pointer', () => {
    const controlsCss = read(join(SRC, 'chatControls.module.css'));
    const controlsRules = rulesOf(controlsCss);

    it('weighs as much as the hover it says the same thing as: every part, and the controls\' own variants', () => {
        const found: string[] = [];
        let pairs = 0;
        for (const file of tsx) {
            const text = read(file);
            const module = /import styles from '\.\/([A-Za-z]+\.module\.css)'/.exec(text)?.[1] ?? /import styles from '\.\.\/\.\/([A-Za-z]+\.module\.css)'/.exec(text)?.[1];
            if (!module || !/chatControls\.module\.css/.test(text)) continue;
            const path = existsSync(join(dirname(file), module)) ? join(dirname(file), module) : join(SRC, module);
            const wears: Array<{ control: string; part: string }> = [];
            const source = parse(file);
            const visit = (node: ts.Node) => {
                if (ts.isJsxAttribute(node) && node.name.getText(source) === 'className' && node.initializer) {
                    const words = node.initializer.getText(source);
                    for (const control of words.matchAll(/\bcontrols\.([A-Za-z0-9]+)/g)) {
                        for (const part of words.matchAll(/\bstyles\.([A-Za-z0-9]+)/g)) wears.push({ control: control[1], part: part[1] });
                    }
                }
                ts.forEachChild(node, visit);
            };
            visit(source);
            pairs += wears.length;
            found.push(...cascadeFindings(controlsRules, rulesOf(read(path)), wears).map((finding) => `${rel(file)}: ${finding}`));
        }
        // The variants a control has in its own sheet: worn with it by the part, said once here.
        const variants: Array<{ control: string; part: string }> = [
            ['iconButton', 'iconButtonOn'], ['iconButton', 'iconButtonBordered'], ['iconButton', 'iconButtonDanger'],
            ['modeChip', 'modeChipFull'], ['modeChip', 'modeChipOn'], ['sendButton', 'sendButtonStop'],
        ].map(([control, part]) => ({ control, part }));
        found.push(...cascadeFindings(controlsRules, controlsRules, variants).map((finding) => `chatControls.module.css: ${finding}`));
        expect(pairs).toBeGreaterThan(30);
        expect(found).toEqual([]);
    });

    it('sees a rule that weighs less than the hover it says the same thing as, and one that does not', () => {
        const hover = rulesOf('.chip { color: a; } .chip:hover { background: b; color: c; }');
        const wears = [{ control: 'chip', part: 'on' }];
        expect(cascadeFindings(hover, rulesOf('.on { color: red; }'), wears)).toHaveLength(1);
        expect(cascadeFindings(hover, rulesOf('.chip.on { color: red; }'), wears)).toEqual([]);
        expect(cascadeFindings(hover, rulesOf('.on { padding: 0; }'), wears)).toEqual([]);
        expect(cascadeFindings(hover, rulesOf('.on { color: red; } .on:hover { color: red; }'), wears)).toEqual([]);
        expect(cascadeFindings(hover, rulesOf('@media (max-width: 1px) { .on { background: red; } }'), wears)).toHaveLength(1);
        expect(weightOf(':where(.a) .b:hover')).toBe(2);
        expect(weightOf('.a.b:not(.c)::before')).toBe(4);
    });
});

// --- what the sheets say that only a browser draws ------------------------------------------------------------------------
//
// jsdom lays nothing out: these are held to the text of the sheets, so that what examples/check.mjs would show (and a
// run of it does) is not the only thing standing for them.

describe('what the sheets say that a browser draws', () => {
    const ruleBody = (css: string, selector: string): string => new RegExp(`(?:^|[}\\s])${selector.replace(/[.[\]]/g, '\\$&')}\\s*\\{([^}]*)\\}`).exec(stripComments(css))?.[1] ?? '';

    it('blurs what is behind a dialog and what is behind a plate', () => {
        const css = read(join(SRC, 'chatControls.module.css'));
        expect(ruleBody(css, '.modalBackdrop')).toMatch(/backdrop-filter:\s*blur\(4px\)/);
        expect(ruleBody(css, '.modalBackdrop')).toMatch(/background:\s*var\(--chat-x-overlay-scrim\)/);
        expect(ruleBody(css, '.modalSheet')).toMatch(/backdrop-filter:\s*blur\(16px\)/);
        expect(ruleBody(css, '.modalContent')).toMatch(/backdrop-filter:\s*blur\(16px\)/);
        expect(ruleBody(css, '.glass')).toMatch(/backdrop-filter:\s*blur\(16px\)/);
    });

    it('keeps the actions of a row of the list in view below the narrow width, where there is no hover', () => {
        const css = stripComments(read(join(SRC, 'ChatSessionList.module.css')));
        const narrow = /@media \(max-width: 768px\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
        expect(narrow).toMatch(/\.rowActions\s*\{\s*display:\s*inline-flex;?\s*\}/);
        // Hidden otherwise, and shown by hover, focus inside or the open row.
        expect(ruleBody(css, '.rowActions')).toMatch(/display:\s*none/);
        expect(css).toMatch(/\.row:focus-within \.rowActions/);
    });
});
