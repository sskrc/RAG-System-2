import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CHAT_COLORS } from '../chatColors';

/**
 * The scope's two sheets: `chatScope.module.css` (the colours the chat paints with, the measures it is drawn in, the layer's box)
 * and `chatScope.skin.css` (the few rules of the page's that the chat sets for what is in it: the reset, the ring of keyboard
 * focus, the hint, the scrollbar: rules for the elements inside the scope, which a CSS Module may not hold).
 *
 * What they hold to:
 *  - the 48 of the contract (`CHAT_COLORS`) are read by an internal name, `--chat-x-<role>: var(--chat-<role>)`, and never *set*
 *    (the app writes them, from its own tokens: styles/chatTheme.css); the chat has no colour of its own, and the shadows are the app's;
 *  - the measures are the chat's own scale;
 *  - every rule of the skin is under `:where(<the scope>)`: worth nothing against the chat's own rules, and none of it touches the page
 *    outside the chat.
 */

const srcDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path: string) => readFileSync(path, 'utf8');
const scopeCss = read(join(srcDir, 'chatScope.module.css'));
const skinCss = read(join(srcDir, 'chatScope.skin.css'));

const withoutComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');

/** The body of the block opened by `prelude` (exactly: the text of its selector), the first of them after `from`. */
const blockOf = (css: string, prelude: string, from = 0): { body: string; end: number } => {
    const text = withoutComments(css);
    const at = text.indexOf(`${prelude} {`, from);
    if (at < 0) throw new Error(`no block ${prelude}`);
    const open = text.indexOf('{', at);
    let depth = 0;
    for (let index = open; index < text.length; index += 1) {
        if (text[index] === '{') depth += 1;
        if (text[index] === '}') depth -= 1;
        if (depth === 0) return { body: text.slice(open + 1, index), end: index };
    }
    throw new Error(`block ${prelude} does not close`);
};

const declarations = (body: string) => [...body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)].map((match) => [match[1], match[2].trim()] as const);

const scope = blockOf(scopeCss, '.scope');
const NAMES = CHAT_COLORS.map((name) => name.slice('--chat-'.length));
const rows = declarations(scope.body);
const palette = rows.slice(0, NAMES.length);
const measures = rows.slice(NAMES.length);

/** The scope itself, as the skin names it: the chat's box, the layer its dialogs are drawn on, and what a part draws round itself. */
const ROOT = '[data-chat-ui], [data-ai-chat-layer], [data-chat-own]';

describe('the scope\'s palette', () => {
    it('reads each of the 48 by an internal name, in the order of the contract', () => {
        expect(palette.map(([name]) => name)).toEqual(NAMES.map((name) => `--chat-x-${name}`));
        for (const [name, value] of palette) {
            const role = name.slice('--chat-x-'.length);
            expect(value, name).toBe(`var(--chat-${role})`);
        }
    });

    it('never sets a variable of the contract, which the app writes', () => {
        const set = [...withoutComments(scopeCss).matchAll(/(?:^|[;{\s])(--chat-[a-z0-9-]+)\s*:/g)].map((match) => match[1]).filter((name) => !name.startsWith('--chat-x-'));
        expect(set).toEqual([]);
    });

    it('reads the contract and the app\'s shadows, and nothing else', () => {
        const reads = [...withoutComments(scopeCss).matchAll(/var\(\s*(--[a-z0-9-]+)/g)].map((match) => match[1]);
        const outside = reads.filter((name) => !name.startsWith('--chat-'));
        expect(new Set(outside)).toEqual(new Set(['--shadow-sm', '--shadow-md', '--shadow-lg', '--shadow-card']));
        expect(new Set(reads.filter((name) => !name.startsWith('--chat-x-')))).toEqual(new Set([...CHAT_COLORS, ...outside]));
    });

    it('writes no colour of its own', () => {
        expect(withoutComments(scopeCss).match(/#[0-9a-f]{3,8}\b|\b(?:rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color)\(/i)).toBeNull();
    });
});

describe('the measures and the shadows the scope sets', () => {
    it('are the 39 of the scale and the 4 shadows, each with a value, none of them a colour of the chat\'s', () => {
        expect(measures.length).toBe(43);
        expect(new Set(measures.map(([name]) => name)).size).toBe(43);
        for (const [name, value] of measures) expect(value.length, name).toBeGreaterThan(0);
        expect(measures.slice(-4).map(([name]) => name)).toEqual(['--chat-x-shadow-sm', '--chat-x-shadow-md', '--chat-x-shadow-lg', '--chat-x-shadow-card']);
        expect(NAMES.filter((name) => measures.some(([measure]) => measure === `--chat-x-${name}`))).toEqual([]);
    });

    it('make title a step smaller on a phone', () => {
        const phone = declarations(blockOf(scopeCss, '@media (max-width: 768px)').body);
        const steps = new Map(measures);
        expect(phone).toEqual([['--chat-x-text-title', steps.get('--chat-x-text-4')]]);
        expect(steps.get('--chat-x-text-title')).toBe(steps.get('--chat-x-text-5'));
    });

    it('is themed by `data-chat-theme` and sets the native controls to it', () => {
        expect(withoutComments(scope.body)).toMatch(/color-scheme:\s*dark;/);
        expect(withoutComments(blockOf(scopeCss, ".scope[data-chat-theme='light']").body).replace(/\s+/g, '')).toBe('color-scheme:light;');
    });

    it('gives the layer no box of its own', () => {
        expect(blockOf(scopeCss, '.layer').body.replace(/\s+/g, '')).toBe('display:contents;');
    });
});

describe('what the scope sets for the page', () => {
    /** The selectors of the rules, a list split at the commas that are not inside a `(…)`. */
    const splitList = (prelude: string): string[] => {
        const parts: string[] = [];
        let depth = 0;
        let from = 0;
        for (let at = 0; at < prelude.length; at += 1) {
            if (prelude[at] === '(' || prelude[at] === '[') depth += 1;
            if (prelude[at] === ')' || prelude[at] === ']') depth -= 1;
            if (prelude[at] === ',' && depth === 0) {
                parts.push(prelude.slice(from, at).trim());
                from = at + 1;
            }
        }
        parts.push(prelude.slice(from).trim());
        return parts;
    };
    const selectors = (): string[] => {
        const found: string[] = [];
        for (const match of withoutComments(skinCss).matchAll(/([^{};]+)\{/g)) {
            const prelude = match[1].trim();
            if (prelude.startsWith('@')) continue;
            found.push(...splitList(prelude));
        }
        return found;
    };

    it('is under `:where(<the scope>)`: the reset names the scope itself, and the part\'s own box again', () => {
        const loose = selectors().filter((selector) => !selector.startsWith(`:where(${ROOT})`) && selector !== ':where([data-chat-own], [data-chat-own] *)');
        expect(loose).toEqual([]);
    });

    it('names no `html`, `body` or `:root`, and has no bare `*`', () => {
        expect(selectors().filter((selector) => /(^|[\s>+~(])(html|body|:root)\b/.test(selector) || /^\*/.test(selector))).toEqual([]);
    });

    it('is one `@layer global` block (the app\'s layer, where the skins are), and nothing is brought in', () => {
        expect(withoutComments(skinCss).trim()).toMatch(/^@layer global \{[\s\S]*\}$/);
        expect(withoutComments(skinCss)).not.toMatch(/@import|!important/);
        expect(withoutComments(scopeCss)).not.toMatch(/@layer\b/);
        expect(existsSync(join(srcDir, 'chatTheme.skin.css'))).toBe(false);
        expect(withoutComments(scopeCss) + withoutComments(skinCss)).not.toMatch(/(?<![\w-])chat-(?:scope|layer)(?![\w-])/);
    });

    it('sets box-sizing and the margin and padding of what is in the scope', () => {
        const text = withoutComments(skinCss);
        const reset = /:where\(\[data-chat-ui\], \[data-ai-chat-layer\], \[data-chat-own\]\),\s*:where\(\[data-chat-ui\], \[data-ai-chat-layer\], \[data-chat-own\]\) :where\(:not\(\[data-chat-host-part\], \[data-chat-host-part\] \*\)\),\s*:where\(\[data-chat-own\], \[data-chat-own\] \*\) \{([^}]*)\}/.exec(text);
        expect(reset).not.toBeNull();
        const found = new Map(declarations(`;${reset![1]}`.replace(/(^|;)\s*([a-z-]+)\s*:/g, '$1--$2:')).map(([name, value]) => [name.slice(2), value]));
        expect(Object.fromEntries(found)).toEqual({ margin: '0', padding: '0', 'box-sizing': 'border-box' });
    });

    it('does not reset what the page sets outside the chat', () => {
        const reset = selectors().filter((selector) => selector === `:where(${ROOT})` || selector === `:where(${ROOT}) :where(:not([data-chat-host-part], [data-chat-host-part] *))`);
        expect(reset).toHaveLength(2);
    });
});

describe('the rules of the page\'s the scope sets, in the chat\'s own colours', () => {
    const css = withoutComments(skinCss).replace(/\s+/g, ' ');
    const under = `:where(${ROOT})`;

    it('a keyboard ring in the chat\'s accent ink (not its fill), for every control, and on the thumb of a range', () => {
        expect(css).toContain("[tabindex]:not([tabindex='-1'])):focus-visible { outline: 2px solid var(--chat-x-accent-primary); outline-offset: 2px; }");
        expect(css).toContain("input[type='range']:focus-visible::-webkit-slider-thumb { outline: 2px solid var(--chat-x-accent-primary); outline-offset: 2px; }");
        expect(css).toContain("input[type='range']:focus-visible::-moz-range-thumb { outline: 2px solid var(--chat-x-accent-primary); outline-offset: 2px; }");
        expect(css).not.toMatch(/outline: [^;]*accent-solid/);
    });

    it('a hint in the muted ink at full strength (the browser\'s grey read 3.3:1 to 3.9:1)', () => {
        expect(css).toContain(`${under} ::placeholder { color: var(--chat-x-text-muted); opacity: 1; }`);
    });

    it('a classic scrollbar for a mouse only, in the chat\'s border and muted inks', () => {
        expect(css).toContain(`@media (pointer: fine) { ${under} ::-webkit-scrollbar { width: 6px; }`);
        expect(css).toContain(`${under} ::-webkit-scrollbar-thumb { background: var(--chat-x-border-color); border-radius: var(--chat-x-radius-2); }`);
        expect(css).toContain(`${under} ::-webkit-scrollbar-thumb:hover { background: var(--chat-x-text-muted); }`);
    });

    it('is the one scope: no sheet or script of the chat\'s names the classes of the bridge to another package\'s sheet that is gone (`chat-scope`, `chat-layer`)', () => {
        const walk = (dir: string): string[] => readdirSync(dir).flatMap((entry) => {
            const path = join(dir, entry);
            if (statSync(path).isDirectory()) return entry === '__tests__' ? [] : walk(path);
            return /\.(css|tsx?)$/.test(entry) && !/\.test\.tsx?$/.test(entry) ? [path] : [];
        });
        const found = walk(srcDir).filter((path) => /(?<![\w-])chat-(?:scope|layer)(?![\w-])/.test(read(path)));
        expect(found).toEqual([]);
    });
});

describe('what the skin writes', () => {
    it('writes no colour of its own, and reads the chat\'s variables alone: a ring or a scrollbar in a colour of its own is a colour the app cannot change', () => {
        const text = withoutComments(skinCss);
        expect(text.match(/#[0-9a-f]{3,8}\b|\b(?:rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color)\(|\b(?:red|green|blue|black|white|gray|grey|orange|yellow|purple|pink|brown|cyan|magenta)\b/i)).toBeNull();
        const reads = [...text.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)/g)].map((match) => match[1]);
        expect(reads.length).toBeGreaterThan(0);
        expect(reads.filter((name) => !name.startsWith('--chat-x-'))).toEqual([]);
    });
});
