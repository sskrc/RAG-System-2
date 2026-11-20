import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CHAT_COLORS } from '../chatColors';

/**
 * The scope's sheet (chatScope.module.css): the colours the chat paints with when the app
 * writes none, the measures it is drawn in, and the few rules of the page's that the chat sets
 * for what is in it.
 *
 * What it holds to:
 *  - the 48 of the contract (`CHAT_COLORS`) are read by an internal name with a fallback, in
 *    both themes, and never *set* (an app writes them on any ancestor and the scope must not
 *    cover them);
 *  - the fallbacks and the measures are the chat's own (chat-ui-standalone-2026-11-14.md, U1c5; the
 *    values were the kit's when the chat was drawn in them, and the comparison with the kit went with the
 *    kit, U1f): both themes say the same 48 and the same measures and shadows, and the baseline of the
 *    pictures (examples/baseline) holds how they look;
 *  - every rule that is not the palette or a measure is under `:where(.scope)`: worth nothing
 *    against the chat's own rules, and none of it touches the page outside the chat; and no
 *    rule is in a layer (the sheet the layer was for, the kit's, is not read any more).
 */

const srcDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path: string) => readFileSync(path, 'utf8');
const scopeCss = read(join(srcDir, 'chatScope.module.css'));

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

const dark = blockOf(scopeCss, '.scope');
const light = blockOf(scopeCss, ".scope[data-chat-theme='light']");
// The blocks after the palettes, in the order of the sheet: the ink and the native controls, the measures, the shadows (dark, then light).
const inkBlock = blockOf(scopeCss, '.scope', light.end);
const lightInkBlock = blockOf(scopeCss, ".scope[data-chat-theme='light']", light.end);
const measures = blockOf(scopeCss, '.scope', lightInkBlock.end);
const shadowsDark = blockOf(scopeCss, '.scope', blockOf(scopeCss, '@media (max-width: 768px)').end);
const shadowsLight = blockOf(scopeCss, ".scope[data-chat-theme='light']", shadowsDark.end);

const NAMES = CHAT_COLORS.map((name) => name.slice('--chat-'.length));

describe('the scope\'s palettes', () => {
    for (const [theme, block] of [['dark', dark], ['light', light]] as const) {
        it(`read each of the 48 by an internal name, with a fallback, in the order of the contract (${theme})`, () => {
            const rows = declarations(block.body);
            expect(rows.map(([name]) => name)).toEqual(NAMES.map((name) => `--chat-x-${name}`));
            for (const [name, value] of rows) {
                const role = name.slice('--chat-x-'.length);
                // (One role has no value of its own: the plain text of code is the ink of the answer until the app says another.)
                if (role === 'syntax-plain') expect(value, name).toBe('var(--chat-syntax-plain, var(--chat-x-text-primary))');
                else expect(value, name).toMatch(new RegExp(`^var\\(--chat-${role}, [^)]+\\)$|^var\\(--chat-${role}, rgba?\\([^)]*\\)\\)$`));
            }
        });
    }

    it('never sets a variable of the contract, which an app writes anywhere above', () => {
        const set = [...withoutComments(scopeCss).matchAll(/(?:^|[;{\s])(--chat-[a-z0-9-]+)\s*:/g)].map((match) => match[1]).filter((name) => !name.startsWith('--chat-x-'));
        expect(set).toEqual([]);
    });

    it('reads a variable of the contract only as the fallback form of the palettes, and never one that is not the chat\'s', () => {
        const css = withoutComments(scopeCss);
        const reads = [...css.matchAll(/var\(\s*(--[a-z0-9-]+)/g)].map((match) => match[1]);
        expect(reads.filter((name) => !name.startsWith('--chat-'))).toEqual([]);
        const contractReads = reads.filter((name) => !name.startsWith('--chat-x-'));
        expect(contractReads).toHaveLength(NAMES.length * 2);
        expect(new Set(contractReads)).toEqual(new Set(CHAT_COLORS));
    });

    it('say a value in every row, and the two themes do not say the same ink (a theme that changes nothing is none)', () => {
        const values = (block: { body: string }) => new Map(declarations(block.body));
        const [darkRows, lightRows] = [values(dark), values(light)];
        expect([...darkRows.values()].every((value) => value.length > 0)).toBe(true);
        expect(lightRows.get('--chat-x-text-primary')).not.toBe(darkRows.get('--chat-x-text-primary'));
        expect(lightRows.get('--chat-x-surface-color')).not.toBe(darkRows.get('--chat-x-bg-color'));
    });
});

describe('the measures and the shadows the scope sets', () => {
    const all = declarations(measures.body);

    it('are the 39 of the scale, each with a value, none of them the app\'s to set or a colour', () => {
        expect(all.length).toBe(39);
        expect(new Set(all.map(([name]) => name)).size).toBe(39);
        for (const [name, value] of all) expect(value.length, name).toBeGreaterThan(0);
    });

    it('make title a step smaller on a phone', () => {
        const phone = declarations(blockOf(scopeCss, '@media (max-width: 768px)').body);
        const steps = new Map(all);
        expect(phone).toEqual([['--chat-x-text-title', steps.get('--chat-x-text-4')]]);
        expect(steps.get('--chat-x-text-title')).toBe(steps.get('--chat-x-text-5'));
    });

    it('set nothing but `--chat-x-*`, and no colour in them (a shadow is a theme\'s, set below)', () => {
        expect(all.every(([name]) => name.startsWith('--chat-x-'))).toBe(true);
        expect(measures.body.match(/#[0-9a-f]{3,8}\b|\b(?:rgb|rgba|hsl|hsla)\(/i)).toBeNull();
        // And none of the 48 colours' names (an app's, and the palettes' above), none of the app-written viewport variables.
        const names = new Set(all.map(([name]) => name));
        expect(NAMES.filter((name) => names.has(`--chat-x-${name}`))).toEqual([]);
    });

    for (const [theme, block] of [['dark', shadowsDark], ['light', shadowsLight]] as const) {
        it(`are the same four shadows in each theme (${theme}), each a value`, () => {
            const rows = declarations(block.body);
            expect(rows.map(([name]) => name)).toEqual(['--chat-x-shadow-sm', '--chat-x-shadow-md', '--chat-x-shadow-lg', '--chat-x-shadow-card']);
            for (const [name, value] of rows) expect(value.length, `${theme} ${name}`).toBeGreaterThan(0);
        });
    }

    it('is themed by `data-chat-theme` and sets the native controls to it', () => {
        expect(withoutComments(inkBlock.body)).toMatch(/color-scheme:\s*dark;/);
        expect(withoutComments(lightInkBlock.body).replace(/\s+/g, '')).toBe('color-scheme:light;');
    });

    it('gives the layer no box of its own, and the scope no variable that is not the chat\'s', () => {
        expect(blockOf(scopeCss, '.layer').body.replace(/\s+/g, '')).toBe('display:contents;');
        const reads = [...withoutComments(scopeCss).matchAll(/var\(\s*(--[a-z0-9-]+)/g)].map((match) => match[1]);
        expect(reads.filter((name) => !name.startsWith('--chat-'))).toEqual([]);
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
        const text = withoutComments(scopeCss);
        const found: string[] = [];
        for (const match of text.matchAll(/([^{};]+)\{/g)) {
            const prelude = match[1].trim();
            if (prelude.startsWith('@')) continue;
            found.push(...splitList(prelude));
        }
        return found;
    };

    it('is under `:where(.scope)`: what names the scope itself (the palettes, the measures, the layer\'s box) is the one exception', () => {
        const loose = selectors().filter((selector) => !selector.startsWith(':where(.scope)') && selector !== '.scope' && selector !== ".scope[data-chat-theme='light']" && selector !== '.layer' && selector !== '.hostPart' && selector !== ':where([data-chat-own], [data-chat-own] *)');
        expect(loose).toEqual([]);
    });

    it('names no `html`, `body` or `:root`, and has no bare `*`', () => {
        expect(selectors().filter((selector) => /(^|[\s>+~(])(html|body|:root)\b/.test(selector) || /^\*/.test(selector))).toEqual([]);
    });

    it('is in no layer, and no sheet of another package is brought in', () => {
        // The reset is `:where()`: worth nothing against the chat's own rules, and a page's rule that names an element beats it. In a layer, it would
        // lose to every rule of the page's that is in none.
        expect(withoutComments(scopeCss)).not.toMatch(/@layer\b/);
        const element = read(join(srcDir, 'aiChatElement.css'));
        expect(element).not.toMatch(/@import/);
        expect(element).not.toMatch(/ui-kit/);
        expect(existsSync(join(srcDir, 'chatTheme.skin.css'))).toBe(false);
        expect(withoutComments(scopeCss)).not.toMatch(/chat-scope|chat-layer\b/);
        // What the element still needs of the page is its one layered rule (the page's own rule for it beats it).
        expect(withoutComments(element).replace(/\s+/g, ' ').trim()).toBe('@layer global { ai-chat { display: block; height: 100%; min-height: 0; } }');
    });

    it('sets box-sizing and the margin and padding of what is in the scope', () => {
        const text = withoutComments(scopeCss);
        const reset = /:where\(\.scope\),\s*:where\(\.scope\) :where\(:not\(\[data-chat-host-part\], \[data-chat-host-part\] \*\)\),\s*:where\(\[data-chat-own\], \[data-chat-own\] \*\) \{([^}]*)\}/.exec(text);
        expect(reset).not.toBeNull();
        const rows = new Map(declarations(`;${reset![1]}`.replace(/(^|;)\s*([a-z-]+)\s*:/g, '$1--$2:')).map(([name, value]) => [name.slice(2), value]));
        expect(Object.fromEntries(rows)).toEqual({ margin: '0', padding: '0', 'box-sizing': 'border-box' });
    });

    it('does not reset what the page sets outside the chat', () => {
        // The reset (margin, padding) and the type are the scope's, `:where()`'d.
        const reset = selectors().filter((selector) => /^:where\(\.scope\)(,|$)|^:where\(\.scope\) :where\(:not\(/.test(selector));
        expect(reset).toEqual([':where(.scope)', ':where(.scope) :where(:not([data-chat-host-part], [data-chat-host-part] *))']);
    });
});

describe('the rules of the page\'s the scope sets, in the chat\'s own colours', () => {
    const css = withoutComments(scopeCss).replace(/\s+/g, ' ');

    it('a keyboard ring in the chat\'s accent ink (not its fill), for every control, and on the thumb of a range', () => {
        expect(css).toContain("[tabindex]:not([tabindex='-1'])):focus-visible { outline: 2px solid var(--chat-x-accent-primary); outline-offset: 2px; }");
        expect(css).toContain("input[type='range']:focus-visible::-webkit-slider-thumb { outline: 2px solid var(--chat-x-accent-primary); outline-offset: 2px; }");
        expect(css).toContain("input[type='range']:focus-visible::-moz-range-thumb { outline: 2px solid var(--chat-x-accent-primary); outline-offset: 2px; }");
        expect(css).not.toMatch(/outline: [^;]*accent-solid/);
    });

    it('a hint in the muted ink at full strength (the browser\'s grey read 3.3:1 to 3.9:1)', () => {
        expect(css).toContain(':where(.scope) ::placeholder { color: var(--chat-x-text-muted); opacity: 1; }');
    });

    it('a classic scrollbar for a mouse only, in the chat\'s border and muted inks', () => {
        expect(css).toContain('@media (pointer: fine) { :where(.scope) ::-webkit-scrollbar { width: 6px; }');
        expect(css).toContain(':where(.scope) ::-webkit-scrollbar-thumb { background: var(--chat-x-border-color); border-radius: 8px; }');
        expect(css).toContain(':where(.scope) ::-webkit-scrollbar-thumb:hover { background: var(--chat-x-text-muted); }');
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

describe('what the scope writes besides the palettes', () => {
    // The palettes (the fallbacks of the 48) and the shadows (a theme's depth, rgba) are the colours the chat paints with when the app
    // writes none (chatThemeContract.test.ts lets this sheet by, as the one place that does); the rest, the reset, writes
    // none of its own: a ring or a scrollbar in a colour of its own is a colour the app cannot change.
    const text = withoutComments(scopeCss);
    const outsideThePalettes = [dark.body, light.body, shadowsDark.body, shadowsLight.body].reduce((rest, body) => rest.replace(body, ''), text);
    const LITERAL = /#[0-9a-f]{3,8}\b|\b(?:rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color)\(|\b(?:red|green|blue|black|white|gray|grey|orange|yellow|purple|pink|brown|cyan|magenta)\b/i;

    it('writes no colour as it is', () => {
        expect(outsideThePalettes.match(LITERAL)).toBeNull();
        // The test sees what it is for: the palettes it left out are full of them.
        expect(`${dark.body}${shadowsDark.body}`.match(LITERAL)).not.toBeNull();
    });

    it('reads no variable of the kit\'s or a page\'s: its rules use the chat\'s colours alone', () => {
        const reads = [...outsideThePalettes.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)/g)].map((match) => match[1]);
        expect(reads.length).toBeGreaterThan(0);
        expect(reads.filter((name) => !name.startsWith('--chat-x-'))).toEqual([]);
    });
});
