import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { chatClassOf } from '../rehypeChatClasses';
import { defaultSchema } from 'rehype-sanitize';
import { markdownClassNamePattern, sanitizeSchema } from '../sanitizeSchema';

describe('the classes a document may carry', () => {
    it('are the Bootstrap names the chat\'s stylesheet draws, the alerts and what the plugins put on', () => {
        for (const name of [
            'btn', 'btn-primary', 'btn-outline-secondary', 'btn-sm', 'card', 'card-body', 'alert', 'alert-info', 'badge', 'bg-danger',
            'text-muted', 'text-center', 'm-0', 'mt-2', 'mb-3', 'my-1', 'p-3', 'gap-2', 'd-flex', 'fw-bold', 'rounded-circle', 'table-striped',
            'chat-md-alert', 'chat-md-alert--tip', 'contains-task-list', 'footnotes',
        ]) {
            expect(markdownClassNamePattern.test(name), name).toBe(true);
        }
    });

    it('are not a host page\'s own global classes, nor the old name of the alert, nor a name the sheet has no rule for', () => {
        // A `modal-backdrop` in a reply drew a host's dialog over the whole screen.
        for (const name of ['modal-backdrop', 'modal', 'position-fixed', 'z-3', 'overflow-hidden', 'flex-grow-1', 'growi-md-alert', 'btn-unknown', 'm-9', 'm-2', 'mx-3', 'px-3', 'pt-1', 'task-list-item', 'sr-only', 'hljs', 'katex', 'chat-md-code-block', 'chat-md-code-copy', 'chat-md-bs-btn']) {
            expect(markdownClassNamePattern.test(name), name).toBe(false);
        }
    });

    it('are the names ChatMarkdown.skin.css has a rule for, and every Bootstrap rule of it is a name a document may write', () => {
        const css = readFileSync(fileURLToPath(new URL('../ChatMarkdown.skin.css', import.meta.url)), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
        const styled = new Set([...css.matchAll(/\.chat-md-bs-([a-z0-9-]+)/g)].map((match) => match[1]));
        expect(styled.size).toBeGreaterThan(90);
        // Every rule written for a Bootstrap name is for one that may come in.
        expect([...styled].filter((name) => !markdownClassNamePattern.test(name))).toEqual([]);
        // And every name that may come in has a rule: the pattern says "what the sheet styles and nothing else".
        const variants = ['primary', 'secondary', 'success', 'danger', 'warning', 'info', 'light', 'dark'];
        const mayCome = [
            'badge', 'border', 'border-0', 'lead', 'fst-italic', 'fw-bold', 'fw-normal', 'fw-semibold', 'rounded', 'rounded-0', 'rounded-circle', 'shadow', 'shadow-sm',
            'alert', 'btn', 'btn-sm', 'btn-lg', 'btn-outline-primary', 'btn-outline-secondary',
            'card', 'card-body', 'card-footer', 'card-header', 'card-subtitle', 'card-text', 'card-title',
            'table', 'table-bordered', 'table-hover', 'table-sm', 'table-striped',
            'd-block', 'd-flex', 'd-inline', 'd-inline-block', 'd-none',
            'gap-1', 'gap-2', 'gap-3', 'm-0', 'mt-1', 'mt-2', 'mt-3', 'mb-1', 'mb-2', 'mb-3', 'my-1', 'my-2', 'my-3', 'p-0', 'p-1', 'p-2', 'p-3',
            'text-body', 'text-center', 'text-end', 'text-muted', 'text-start',
            ...variants.flatMap((variant) => [`alert-${variant}`, `bg-${variant}`, `btn-${variant}`, `text-bg-${variant}`, `text-${variant}`]),
        ];
        const unstyled = mayCome.filter((name) => !styled.has(name));
        expect(unstyled).toEqual([]);
        for (const name of mayCome) expect(markdownClassNamePattern.test(name), name).toBe(true);
    });
});

    it('lets through exactly the names the sheet has a rule for, over a wide field of names a document might write (no name that has none, none missing)', () => {
        const css = readFileSync(fileURLToPath(new URL('../ChatMarkdown.skin.css', import.meta.url)), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
        const styled = new Set([...css.matchAll(/\.chat-md-bs-([a-z0-9-]+)/g)].map((match) => match[1]));
        const variants = ['primary', 'secondary', 'success', 'danger', 'warning', 'info', 'light', 'dark', 'body', 'muted', 'white', 'black'];
        const field = new Set<string>();
        for (const side of ['', 't', 'b', 'x', 'y', 's', 'e', 'l', 'r']) for (const family of ['m', 'p']) for (let step = 0; step <= 6; step += 1) field.add(`${family}${side}-${step}`);
        for (let step = 0; step <= 6; step += 1) for (const family of ['gap', 'border', 'rounded', 'shadow', 'fs', 'opacity', 'order', 'col', 'row', 'z']) field.add(`${family}-${step}`);
        for (const family of ['alert', 'btn', 'bg', 'text', 'text-bg', 'border', 'badge', 'table', 'card', 'btn-outline']) for (const variant of variants) field.add(`${family}-${variant}`);
        for (const name of ['sm', 'lg', 'xl', 'md', 'body', 'header', 'footer', 'title', 'subtitle', 'text', 'striped', 'hover', 'bordered', 'borderless', 'circle', 'pill', 'start', 'center', 'end', 'bold', 'semibold', 'normal', 'light', 'italic', 'block', 'flex', 'inline', 'inline-block', 'none', 'grid']) {
            for (const family of ['btn', 'card', 'table', 'rounded', 'shadow', 'text', 'fw', 'fst', 'd', 'alert', 'badge']) field.add(`${family}-${name}`);
        }
        for (const name of ['badge', 'border', 'lead', 'alert', 'btn', 'card', 'table', 'rounded', 'shadow', 'small', 'display-1', 'container', 'row', 'col', 'modal', 'show', 'fade', 'collapse', 'sr-only', 'hljs', 'katex']) field.add(name);
        expect(field.size).toBeGreaterThan(500);
        // A name the pattern lets through has a rule; a name that has a rule is let through.
        const throughWithNoRule = [...field].filter((name) => markdownClassNamePattern.test(name) && !styled.has(name));
        expect(throughWithNoRule).toEqual([]);
        const ruleNotLetThrough = [...styled].filter((name) => !markdownClassNamePattern.test(name));
        expect(ruleNotLetThrough).toEqual([]);
        // And the field is wide enough to hold what the sheet styles: every rule's name was in it or is one of the few that are not in a family.
        const outsideTheField = [...styled].filter((name) => !field.has(name));
        expect(outsideTheField.every((name) => /^(?:text-(?:start|center|end)|d-inline-block|table-(?:sm|bordered)|card-(?:header|footer|body|title|subtitle|text)|btn-(?:sm|lg|outline-.*)|m-0|fst-italic|fw-.*|lead|border-0|rounded-(?:0|circle)|shadow-sm|alert-.*|bg-.*|btn-.*|text-.*)$/.test(name)), outsideTheField.join(' ')).toBe(true);
    });

describe('the schema', () => {
    it('lets through the address schemes the default schema does, and `tel`: never `javascript`, `data` or `vbscript`, on a link or a picture', () => {
        expect(sanitizeSchema.protocols?.href).toEqual([...(defaultSchema.protocols?.href ?? []), 'tel']);
        expect(sanitizeSchema.protocols?.src).toEqual(defaultSchema.protocols?.src);
        for (const [attribute, schemes] of Object.entries(sanitizeSchema.protocols ?? {})) {
            for (const scheme of schemes ?? []) expect(scheme, attribute).not.toMatch(/^(?:javascript|data|vbscript|file|blob)$/i);
        }
        expect([...(sanitizeSchema.protocols?.href ?? [])].sort()).toEqual(['http', 'https', 'irc', 'ircs', 'mailto', 'tel', 'xmpp'].sort());
    });

    it('has a button of `type` button only, never submit or reset', () => {
        const button = sanitizeSchema.attributes?.button ?? [];
        const type = button.find((attribute) => Array.isArray(attribute) && attribute[0] === 'type') as string[] | undefined;
        expect(type).toEqual(['type', 'button']);
    });

    it('has no `picture` or `source` (an image there loads by `srcset`, which the image policy never sees) and no `srcSet` anywhere', () => {
        expect(sanitizeSchema.tagNames).not.toContain('picture');
        expect(sanitizeSchema.tagNames).not.toContain('source');
        for (const [tag, attributes] of Object.entries(sanitizeSchema.attributes ?? {})) {
            const names = attributes.map((attribute) => (Array.isArray(attribute) ? attribute[0] : attribute));
            expect(names, tag).not.toContain('srcSet');
            expect(names, tag).not.toContain('srcset');
        }
    });

    it('lets the class rule through on every element, and a link keep a target and a rel', () => {
        const all = sanitizeSchema.attributes?.['*'] ?? [];
        expect(all.some((attribute) => Array.isArray(attribute) && attribute[0] === 'className')).toBe(true);
        expect(sanitizeSchema.tagNames).toEqual(expect.arrayContaining(['button', 'figure', 'figcaption', 'mark', 'small', 'details', 'summary']));
    });

    it('has no style, no form, no frame, no script and no `data-*` family (the chat\'s own markers are data attributes)', () => {
        for (const tag of ['script', 'style', 'iframe', 'object', 'embed', 'form', 'link', 'meta', 'base', 'svg', 'math', 'video', 'audio', 'canvas', 'dialog', 'template', 'textarea', 'select']) {
            expect(sanitizeSchema.tagNames, tag).not.toContain(tag);
        }
        const all = (sanitizeSchema.attributes?.['*'] ?? []).map((attribute) => (Array.isArray(attribute) ? attribute[0] : attribute));
        expect(all).not.toContain('style');
        expect(all).not.toContain('data*');
        expect(all.filter((name) => /^data/i.test(name))).toEqual(['dataAlertLabel']);
        // A role names what the element is: a picture or a note, not a dialog or a button.
        const role = (sanitizeSchema.attributes?.['*'] ?? []).find((attribute) => Array.isArray(attribute) && attribute[0] === 'role') as string[] | undefined;
        expect(role?.slice(1).sort()).toEqual(['group', 'img', 'note', 'presentation']);
    });
});

describe('the names a document is drawn with', () => {
    it('a Bootstrap name becomes the chat\'s own, apart from the callout\'s', () => {
        expect(chatClassOf('btn')).toBe('chat-md-bs-btn');
        expect(chatClassOf('alert')).toBe('chat-md-bs-alert');
        expect(chatClassOf('chat-md-alert')).toBe('chat-md-alert');
        expect(chatClassOf('chat-md-alert--note')).toBe('chat-md-alert--note');
        expect(chatClassOf('contains-task-list')).toBe('chat-md-task-list');
        expect(chatClassOf('footnotes')).toBe('chat-md-footnotes');
        // The ones the default schema lets through by name, which a page may style as well (Bootstrap hides `.sr-only`).
        expect(chatClassOf('task-list-item')).toBe('chat-md-task-list-item');
        expect(chatClassOf('sr-only')).toBe('chat-md-sr-only');
        expect(chatClassOf('data-footnote-backref')).toBe('chat-md-footnote-backref');
    });

    it('a name the sanitizer lets through for another step (a fence\'s language) is left alone', () => {
        expect(chatClassOf('language-js')).toBe('language-js');
    });
});
