// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import ChatMarkdown from '../ChatMarkdown';
import { sanitizeMermaidSvg } from '../mermaidSvg';
import { WithWords } from './withWords';

// The chat's own markers are data attributes its code reads off the page (the layer, the modal's order, the inert
// mark, the keyboard's holder, the theme, a row's key, the host's own pieces). Whatever writes into the page from
// outside the chat's code (a reply's Markdown, a chart's label of HTML) must not write one: the chat would read
// it as its own. The markers are collected from the sources, so a new one is held to this at once
// (chat-ui-standalone-u1def-2026-11-15.md; the first of these was S1 of the security review).

const SRC = join(process.cwd(), 'src');

const sourcesOf = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourcesOf(path);
    return /\.(tsx?|css)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
});

/** The chat's markers: a `data-chat-…`, a `data-ai-chat-…` and `data-row-key`, in a source or a sheet (a comment included: it names one the code reads). */
const MARKER = /(?<![\w-])data-(?:chat|ai-chat)-[a-z][a-z-]*|(?<![\w-])data-row-key\b/g;
const markers = [...new Set(sourcesOf(SRC).flatMap((file) => [...readFileSync(file, 'utf8').matchAll(MARKER)].map((match) => match[0])))].sort();

const attributesOf = (html: string): string[] => [...html.matchAll(/<[a-zA-Z][^>]*?\s([a-zA-Z:-]+)(?:=|\s|>)/g)].map((match) => match[1].toLowerCase());

describe('the chat\'s own markers', () => {
    it('are found in the sources: the layer, the modal, the inert mark, the keys, the theme and a row\'s key among them', () => {
        expect(markers).toEqual(expect.arrayContaining(['data-ai-chat-layer', 'data-chat-modal', 'data-chat-inert', 'data-chat-keys', 'data-chat-theme', 'data-row-key', 'data-chat-own', 'data-chat-host-part']));
        expect(markers.length).toBeGreaterThan(10);
    });

    it('are not written by a reply\'s Markdown, in any element it may have', () => {
        const spoof = markers.map((name) => `<div ${name}="1">a</div>\n\n<span ${name}>b</span>\n\n<a href="https://example.org/" ${name}="1">c</a>`).join('\n\n');
        const html = renderToStaticMarkup(<WithWords><ChatMarkdown content={spoof} allowImageSrc={() => false} /></WithWords>);
        // The test sees what it is for: the reply as it was written has them all.
        expect(attributesOf(spoof).filter((name) => markers.includes(name)).length).toBeGreaterThan(markers.length);
        // The reply's text is drawn (the test does not pass by drawing nothing).
        expect(html).toContain('>a<');
        const written = attributesOf(html).filter((name) => markers.includes(name));
        expect(written).toEqual([]);
    });

    it('are not written by the label of a chart, in any element of it', () => {
        const label = markers.map((name) => `<div xmlns="http://www.w3.org/1999/xhtml" ${name}="1"><span ${name}="1">x</span></div>`).join('');
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" ${markers.map((name) => `${name}="1"`).join(' ')}><g ${markers.map((name) => `${name}="1"`).join(' ')}><foreignObject>${label}</foreignObject></g></svg>`;
        expect([...svg.matchAll(/\s(data-[a-z-]+)=/g)].filter((match) => markers.includes(match[1])).length).toBeGreaterThan(markers.length);
        const out = sanitizeMermaidSvg(svg);
        expect(out).toContain('foreignObject');
        const written = [...out.matchAll(/\s(data-[a-z-]+)=/g)].map((match) => match[1]).filter((name) => markers.includes(name));
        expect(written).toEqual([]);
    });
});
