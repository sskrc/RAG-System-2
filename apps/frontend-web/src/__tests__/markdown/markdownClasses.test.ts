import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { markdownClassNamePattern } from '@rag-system/ui-kit/markdown/markdownClasses';
import { pageCss } from '../sourceRoots';

// security-review-fixes-2026-10-07.md SC-71: a document may set only classes its own
// stylesheet styles, never one of the app's.

/** A sheet of the app, or of the kit's Markdown (`markdown.css`), without its comments. */
const stylesheet = (name: string) =>
    name === 'index.css' ? pageCss().replace(/\/\*[\s\S]*?\*\//g, '') : read(name);
const read = (name: string) =>
    readFileSync(fileURLToPath(new URL(name === 'markdown.css' ? '../../../../ui-kit/src/markdown/markdown.css' : `../../${name}`, import.meta.url)), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const classesIn = (css: string) => new Set([...css.matchAll(/\.([a-zA-Z_][a-zA-Z0-9_-]*)/g)].map((m) => m[1]));

/**
 * The app's global rules on a class a document may also set. Each sets text
 * alignment or a colour only (checked below), so the overlap cannot move the
 * document out of its place on the page.
 */
const HARMLESS_OVERLAP = new Set(['btn', 'text-center', 'text-muted', 'text-primary']);

/** Declarations that place or stack an element, which a document must not reach. */
const PLACING = /(?:^|[;{\s])(?:position|z-index|inset|top|left|right|bottom|transform|translate|backdrop-filter)\s*:/;

describe('the classes a document may set', () => {
    const appClasses = ['index.css', 'viewers.css', 'widgets.css'].flatMap((name) => [...classesIn(stylesheet(name))]);

    it('name none of the app\'s own, but for a few that only colour or align text', () => {
        const overlap = [...new Set(appClasses.filter((name) => markdownClassNamePattern.test(name)))].sort();
        expect(overlap).toEqual([...HARMLESS_OVERLAP].sort());
    });

    it('where they meet an app rule, the rule does not place anything', () => {
        const css = stylesheet('index.css');
        for (const name of HARMLESS_OVERLAP) {
            for (const rule of css.matchAll(new RegExp(`[^{}]*\\.${name}(?![\\w-])[^{}]*\\{([^}]*)\\}`, 'g'))) {
                expect(PLACING.test(rule[1]), `.${name} { ${rule[1].trim()} }`).toBe(false);
            }
        }
    });

    it('cover what markdown.css styles for a document', () => {
        const styled = [...classesIn(stylesheet('markdown.css'))].filter(
            (name) => !name.startsWith('growi-md-') && !name.startsWith('hljs') && !name.startsWith('growi-markdown') && !name.startsWith('katex'),
        );
        const missing = styled.filter((name) => !markdownClassNamePattern.test(name));
        // Selectors markdown.css uses that are not classes a document sets
        // (highlight.js internals that appear after a dot in comments' place).
        expect(missing.filter((name) => !['class_', 'css', 'function_', 'js'].includes(name))).toEqual([]);
    });

    it('turn away the app\'s dialog and layout classes', () => {
        for (const name of ['modal-backdrop', 'modal-content--fixed', 'position-fixed', 'z-3', 'overflow-hidden', 'flex-1', 'vh-100', 'top-0']) {
            expect(markdownClassNamePattern.test(name), name).toBe(false);
        }
        for (const name of ['alert-info', 'card-body', 'text-center', 'task-list-item', 'growi-md-alert--note', 'mb-2']) {
            expect(markdownClassNamePattern.test(name), name).toBe(true);
        }
    });
});
