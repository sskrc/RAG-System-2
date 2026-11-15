import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { kitDir, pageCss } from '../sourceRoots';

/**
 * Every control reacts to the pointer, and reacts exactly once.
 *
 * 228 of the 412 `<button>`s carried none of the `ui-*` classes and so did
 * nothing at all under the pointer (measured 2026-09-15). One rule in
 * index.css now tints anything that is not already handled.
 *
 * "Not already handled" is the hard half. The rule carries a `:where()` list
 * of every class that restyles itself on hover; without it the tint *stacked*
 * on the designed state — measured in a real browser, `.ui-icon-button` took
 * its own background change AND the tint, and `.ui-danger-solid` lightened by
 * 0.06 white in the middle of darkening. This test regenerates that list from
 * the stylesheet, so adding a hover rule to a class without updating the
 * exclusion fails here instead of quietly double-tinting that control.
 *
 * Verified with a real pointer (`Input.dispatchMouseEvent`), not
 * `CSS.forcePseudoState`, which does not reach `getComputedStyle`. Note that
 * headless Chrome reports `hover: none` unless launched with
 * `--blink-settings=primaryHoverType=2,availableHoverTypes=2`, which is why
 * the first measurement of this rule looked like it had no effect.
 */

const read = (name: string) => readFileSync(fileURLToPath(new URL(`../../${name}`, import.meta.url)), 'utf8');
const indexCss = pageCss();

const FALLBACK = /button:not\(:where\([\s\S]*?\)\):hover,\s*summary:hover/;

/**
 * Everything except the fallback rule itself, from every stylesheet index.css
 * pulls in - a `:hover` in an imported file is just as real to the browser,
 * and a class defined there that is missing from the exclusion list gets the
 * tint stacked on top of its own designed state. Adding an `@import` to
 * index.css means adding it here (the chat's own sheets are CSS Modules inside its package and
 * hold their own hover, which the rule keeps off with `[data-chat-ui]`): splitting markdown.css out of index.css
 * without this line made `btn` and `growi-md-code-copy` look like exclusions
 * for classes that define no hover.
 *
 * Scanning it too made the checker read its own `:where()` list back as
 * "classes that define a hover", so the two sides agreed by construction and
 * the test proved nothing.
 */
const stripped = (indexCss + read('widgets.css') + read('viewers.css') + readFileSync(`${kitDir}markdown/markdown.css`, 'utf8'))
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(FALLBACK, 'button:hover');

/**
 * Classes that are themselves restyled on hover (the subject of the selector).
 *
 * A `::pseudo-element` subject is not the class: `.vw-scroll::-webkit-scrollbar-thumb:hover`
 * styles the scrollbar's thumb, not `.vw-scroll`, so the element still needs
 * the fallback tint if it happens to be a button. Reading it as a hover on the
 * class put a scroll container in the exclusion list, which is a name nobody
 * could explain later.
 */
const hoverClasses = (): string[] => {
    const found = new Set<string>();
    for (const rule of stripped.matchAll(/([^{}]+)\{/g)) {
        for (const selector of rule[1].split(',')) {
            const trimmed = selector.trim();
            if (!/:hover\b/.test(trimmed)) continue;
            const subject = trimmed.split(/\s*[>+~]\s*|\s+/).filter(Boolean).slice(-1)[0] ?? '';
            if (subject.includes('::')) continue;
            for (const cls of subject.replace(/:not\([^()]*\)/g, '').matchAll(/\.(-?[A-Za-z_][\w-]*)/g)) {
                found.add(cls[1]);
            }
        }
    }
    return [...found].sort();
};

const fallbackRule = indexCss.match(/button:not\(:where\(([\s\S]*?)\)\):hover/);
const excluded = (fallbackRule?.[1].match(/\.(-?[A-Za-z_][\w-]*)/g) ?? []).map((c) => c.slice(1)).sort();

describe('hover feedback', () => {
    it('has a fallback hover rule at all', () => {
        expect(fallbackRule, 'no `button:not(:where(…)):hover` rule in the global sheet').not.toBeNull();
        expect(indexCss).toMatch(/box-shadow:\s*inset 0 0 0 999px var\(--surface-hover\)/);
    });

    it('keeps the tint off touch screens', () => {
        // `:hover` sticks after a tap, so the rule lives inside a hover query.
        const at = indexCss.indexOf('button:not(:where(');
        const before = indexCss.slice(0, at);
        expect(before.lastIndexOf('@media (hover: hover)')).toBeGreaterThan(before.lastIndexOf('}\n\n@media'));
    });

    it('excludes exactly the classes that define their own hover', () => {
        // Both directions matter. A missing name double-tints that control;
        // a stale one leaves a control with no feedback at all.
        expect(excluded).toEqual(hoverClasses());
    });

    it('does not raise the fallback above the classes it defers to', () => {
        // `:where()` has zero specificity; `:not(.a):not(.b)` would not, and
        // would silently outrank every `.ui-*:hover` rule in the file.
        expect(fallbackRule?.[0]).toContain(':where(');
        expect(fallbackRule?.[0]).not.toMatch(/:not\(\s*\./);
    });

    it('keeps the tint off the chat and the layer its dialogs are drawn on', () => {
        // The chat's README asks each page for this exception: its own buttons carry their own hover.
        expect(fallbackRule?.[1]).toContain('[data-chat-ui] *');
        expect(fallbackRule?.[1]).toContain('[data-ai-chat-layer] *');
    });

    it('leaves disabled controls alone', () => {
        expect(indexCss).toMatch(/button:disabled:hover[\s\S]{0,80}box-shadow:\s*none/);
    });
});
