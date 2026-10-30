// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { sanitizeBookDocument, sanitizeBookSection } from '../bookSanitize';

const hostile = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head>
<link rel="stylesheet" href="blob:http://app/css-1"/>
<link rel="import" href="blob:http://app/evil"/>
<style>p { color: red }</style>
<script>parent.fetch('/api/fs/files')</script>
<meta http-equiv="refresh" content="0;url=javascript:alert(1)"/>
</head><body>
<p onclick="steal()">Chapter 1</p>
<img src="blob:http://app/img-1" onerror="steal()"/>
<a href="javascript:steal()">next</a>
<iframe src="blob:http://app/nested"></iframe>
<svg xmlns="http://www.w3.org/2000/svg"><script>steal()</script><circle r="1"/></svg>
</body></html>`;

describe('sanitizeBookSection', () => {
    // The reader refused to open a chapter whose root carries a namespace
    // prefix, because DOMPurify throws for a root it does not keep (SE-48).
    it('shows a chapter whose root has a namespace prefix, as cleaned HTML', () => {
        const prefixed = `<?xml version="1.0" encoding="utf-8"?>
<h:html xmlns:h="http://www.w3.org/1999/xhtml"><h:head><h:title>t</h:title></h:head>
<h:body><h:p onclick="steal()">Chapter 1</h:p><h:script>steal()</h:script></h:body></h:html>`;
        const { markup, mediaType } = sanitizeBookSection(prefixed, 'application/xhtml+xml');
        expect(mediaType).toBe('text/html');
        expect(markup).toContain('Chapter 1');
        expect(markup).not.toContain('onclick');
        expect(markup).not.toContain('<h:script');
    });

    it('shows a chapter whose root is neither HTML nor SVG, as cleaned HTML', () => {
        const { markup, mediaType } = sanitizeBookSection('<chapter xmlns="urn:x"><p onclick="steal()">Text</p></chapter>', 'application/xhtml+xml');
        expect(mediaType).toBe('text/html');
        expect(markup).toContain('Text');
        expect(markup).not.toContain('onclick');
    });

    it('removes everything that can run, and keeps the book readable', () => {
        const { markup: out, mediaType } = sanitizeBookSection(hostile, 'application/xhtml+xml');
        expect(mediaType).toBe('application/xhtml+xml');
        for (const bad of ['<script', 'onclick', 'onerror', 'javascript:', '<iframe', 'refresh', 'rel="import"']) {
            expect(out, bad).not.toContain(bad);
        }
        expect(out).toContain('href="blob:http://app/css-1"');
        expect(out).toContain('src="blob:http://app/img-1"');
        expect(out).toContain('p { color: red }');
        expect(out).toContain('Chapter 1');
        expect(out).toContain('<circle');
        // Still well-formed XHTML: foliate parses the section as XML.
        const doc = new DOMParser().parseFromString(out, 'application/xhtml+xml');
        expect(doc.querySelector('parsererror')).toBeNull();
    });

    it('handles HTML sections too', () => {
        const { markup: out } = sanitizeBookSection('<p>hi</p><img src=x onerror=alert(1)>', 'text/html');
        expect(out.startsWith('<!DOCTYPE html>')).toBe(true);
        expect(out).not.toContain('onerror');
        expect(out).toContain('<p>hi</p>');
    });

    it('serves a section that is not well-formed XML as cleaned HTML', () => {
        const { markup, mediaType } = sanitizeBookSection('<p>unclosed<script>x()</script>', 'application/xhtml+xml');
        expect(mediaType).toBe('text/html');
        expect(markup).not.toContain('<script');
        expect(markup).toContain('unclosed');
    });
});

// security-review-2026-10-10.md SD-80: a section the sanitizer cleans still
// names images, styles and fonts by URL, and the frame it opens in is the
// app's own origin. The offline policy goes in first, in every form a section
// can arrive in.
describe('sanitizeBookSection and the offline policy', () => {
    const NAMES_THE_NETWORK = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title>
<link rel="stylesheet" href="https://t.example/a.css"/>
<style>@import url(https://t.example/b.css); @font-face { font-family: f; src: url(https://t.example/f.woff) } p { background: url(//t.example/bg.png) }</style>
</head><body><img src="https://t.example/p.png"/><p style="background: url(https://t.example/q.png)">x</p></body></html>`;

    const policyOf = (doc: Document) =>
        doc.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '';

    const expectOffline = (policy: string) => {
        expect(policy).toContain("default-src 'none'");
        expect(policy).toContain('img-src data: blob:');
        expect(policy).toContain('font-src data: blob:');
        expect(policy).not.toMatch(/https?:|\*/);
        // The sections are cleaned of scripts; the policy does not let one back in.
        expect(policy).not.toContain('script-src');
    };

    it('puts it first in the head of an XHTML section, still well-formed', () => {
        const { markup, mediaType } = sanitizeBookSection(NAMES_THE_NETWORK, 'application/xhtml+xml');
        expect(mediaType).toBe('application/xhtml+xml');
        const doc = new DOMParser().parseFromString(markup, 'application/xhtml+xml');
        expect(doc.querySelector('parsererror')).toBeNull();
        expect(doc.head?.firstElementChild?.localName).toBe('meta');
        expect(doc.head?.firstElementChild?.namespaceURI).toBe('http://www.w3.org/1999/xhtml');
        expectOffline(policyOf(doc));
        // The book's own styling is untouched; the policy is what stops the fetch.
        expect(markup).toContain('@font-face');
    });

    it('makes a head when the section has none', () => {
        const { markup } = sanitizeBookSection(
            '<html xmlns="http://www.w3.org/1999/xhtml"><body><img src="https://t.example/p.png"/></body></html>',
            'application/xhtml+xml',
        );
        const doc = new DOMParser().parseFromString(markup, 'application/xhtml+xml');
        expect(doc.querySelector('parsererror')).toBeNull();
        expect(doc.documentElement.firstElementChild?.localName).toBe('head');
        expectOffline(policyOf(doc));
    });

    it('puts it first in an HTML section', () => {
        const { markup, mediaType } = sanitizeBookSection(`<style>p{background:url(https://t.example/b.png)}</style><img src="https://t.example/p.png">`, 'text/html');
        expect(mediaType).toBe('text/html');
        const doc = new DOMParser().parseFromString(markup, 'text/html');
        expect(doc.head.firstElementChild?.getAttribute('http-equiv')).toBe('Content-Security-Policy');
        expectOffline(policyOf(doc));
        if (markup.includes('t.example')) expect(markup.indexOf('Content-Security-Policy')).toBeLessThan(markup.indexOf('t.example'));
    });

    it('puts it first in an XHTML section that is not well-formed and is served as HTML', () => {
        const { markup, mediaType } = sanitizeBookSection('<img src="https://t.example/p.png"><p>unclosed', 'application/xhtml+xml');
        expect(mediaType).toBe('text/html');
        const doc = new DOMParser().parseFromString(markup, 'text/html');
        expect(doc.head.firstElementChild?.getAttribute('http-equiv')).toBe('Content-Security-Policy');
        expectOffline(policyOf(doc));
    });

    it('gives a section whose root is not <html> a document that has a head', () => {
        const { markup, mediaType } = sanitizeBookSection(
            '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://t.example/p.png"/></svg>',
            'application/xhtml+xml',
        );
        expect(mediaType).toBe('text/html');
        const doc = new DOMParser().parseFromString(markup, 'text/html');
        expect(doc.head.firstElementChild?.getAttribute('http-equiv')).toBe('Content-Security-Policy');
        expect(doc.querySelector('svg image')).not.toBeNull();
        expectOffline(policyOf(doc));
    });

    it('does not let the book bring its own policy or refresh', () => {
        const { markup } = sanitizeBookSection(
            `<html xmlns="http://www.w3.org/1999/xhtml"><head>
<meta http-equiv="Content-Security-Policy" content="default-src *"/><meta http-equiv="refresh" content="0;url=https://t.example/"/></head><body/></html>`,
            'application/xhtml+xml',
        );
        const doc = new DOMParser().parseFromString(markup, 'application/xhtml+xml');
        expect(doc.querySelectorAll('meta')).toHaveLength(1);
        expectOffline(policyOf(doc));
    });
});

// security-review-fixes-2026-10-12.md SE-44: DOMPurify cleans the root element
// only, and the whole Document is serialized. A processing instruction before
// the root (`xml-stylesheet`, the XSLT hook) was written out ahead of the
// offline policy's meta, so the browser could replace the cleaned section with
// the result of a transform that no sanitizer saw.
describe('sanitizeBookSection and what sits before the root', () => {
    const topLevelNodes = (markup: string, mediaType: string) => {
        const doc = new DOMParser().parseFromString(markup, mediaType === 'text/html' ? 'text/html' : 'application/xhtml+xml');
        expect(doc.querySelector('parsererror')).toBeNull();
        return Array.from(doc.childNodes);
    };

    const BEFORE_ROOT = (head: string, tail = '') => `<?xml version="1.0" encoding="utf-8"?>
${head}<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body><p>Chapter 1</p></body></html>${tail}`;

    it.each([
        ['a stylesheet instruction (blob:)', '<?xml-stylesheet type="text/xsl" href="blob:http://app/x"?>\n'],
        ['a stylesheet instruction (absolute URL)', '<?xml-stylesheet type="text/xsl" href="https://t.example/x.xsl"?>\n'],
        ['a stylesheet instruction (data:)', '<?xml-stylesheet type="text/xsl" href="data:text/xml,x"?>\n'],
        ['a CSS stylesheet instruction', '<?xml-stylesheet type="text/css" href="https://t.example/a.css"?>\n'],
        ['an instruction of another name', '<?xml-foo bar?>\n'],
        ['a comment', '<!-- <?xml-stylesheet href="x"?> -->\n'],
        ['several of them', '<?xml-stylesheet type="text/xsl" href="a"?>\n<!--c-->\n<?xml-stylesheet type="text/xsl" href="b"?>\n'],
    ])('leaves no processing instruction or comment ahead of the root: %s', (_name, head) => {
        const { markup, mediaType } = sanitizeBookSection(BEFORE_ROOT(head), 'application/xhtml+xml');
        expect(mediaType).toBe('application/xhtml+xml');
        expect(markup).not.toContain('xml-stylesheet');
        const nodes = topLevelNodes(markup, mediaType);
        expect(nodes.map((n) => n.nodeType)).not.toContain(Node.PROCESSING_INSTRUCTION_NODE);
        expect(nodes.map((n) => n.nodeType)).not.toContain(Node.COMMENT_NODE);
        // The book is still there.
        expect(nodes.filter((n) => n.nodeType === Node.ELEMENT_NODE)).toHaveLength(1);
        expect(markup).toContain('Chapter 1');
    });

    it('leaves none after the root either', () => {
        const { markup } = sanitizeBookSection(BEFORE_ROOT('', '\n<?xml-stylesheet type="text/xsl" href="https://t.example/x.xsl"?>\n<!--end-->'), 'application/xhtml+xml');
        expect(markup).not.toContain('xml-stylesheet');
        const types = topLevelNodes(markup, 'application/xhtml+xml').map((n) => n.nodeType);
        expect(types).not.toContain(Node.PROCESSING_INSTRUCTION_NODE);
        expect(types).not.toContain(Node.COMMENT_NODE);
    });

    it('keeps the offline policy as the first thing in the head, with nothing but the doctype before the root', () => {
        const { markup } = sanitizeBookSection(BEFORE_ROOT('<?xml-stylesheet type="text/xsl" href="https://t.example/x.xsl"?>\n'), 'application/xhtml+xml');
        expect(markup.indexOf('Content-Security-Policy')).toBeLessThan(markup.indexOf('Chapter 1'));
        const doc = new DOMParser().parseFromString(markup, 'application/xhtml+xml');
        expect(doc.head?.firstElementChild?.getAttribute('http-equiv')).toBe('Content-Security-Policy');
        const beforeRoot = Array.from(doc.childNodes).filter((n) => n !== doc.documentElement);
        expect(beforeRoot.every((n) => n.nodeType === Node.DOCUMENT_TYPE_NODE)).toBe(true);
    });

    it('does not carry it into the HTML wrapper of a section whose root is not <html>', () => {
        const { markup, mediaType } = sanitizeBookSection(
            '<?xml-stylesheet type="text/xsl" href="https://t.example/x.xsl"?>\n<svg xmlns="http://www.w3.org/2000/svg"><circle r="1"/></svg>',
            'application/xhtml+xml',
        );
        expect(mediaType).toBe('text/html');
        expect(markup).not.toContain('xml-stylesheet');
        expect(markup).toContain('<circle');
    });

    it('does not carry it into a section served as HTML', () => {
        const { markup, mediaType } = sanitizeBookSection('<?xml-stylesheet type="text/xsl" href="https://t.example/x.xsl"?><p>unclosed', 'application/xhtml+xml');
        expect(mediaType).toBe('text/html');
        expect(markup).not.toContain('xml-stylesheet');
    });
});

// security-review-fixes-2026-10-12.md SE-48: the policy's meta is only as early as
// the head it sits in. A section that wrote its body, a stylesheet link or an
// image ahead of the head put them in front of the meta in document order, so
// the fetch they name started before the policy existed.
describe('sanitizeBookSection and what sits ahead of the head', () => {
    const NS = 'xmlns="http://www.w3.org/1999/xhtml"';
    const T = 'https://t.example';

    // Nothing may start in front of the head, and the meta has to be the head's
    // first child: the document order the browser parses in.
    const expectPolicyIsFirst = (markup: string, mediaType: string) => {
        expect(mediaType).toBe('application/xhtml+xml');
        const doc = new DOMParser().parseFromString(markup, 'application/xhtml+xml');
        expect(doc.querySelector('parsererror')).toBeNull();
        const root = doc.documentElement;
        expect(root.firstElementChild?.localName).toBe('head');
        expect(root.firstElementChild?.firstElementChild?.getAttribute('http-equiv')).toBe('Content-Security-Policy');
        const all = Array.from(doc.getElementsByTagName('*'));
        expect(all[0]).toBe(root);
        expect(all[1]).toBe(root.firstElementChild);
        expect(all[2]).toBe(root.firstElementChild?.firstElementChild);
        if (markup.includes('t.example')) expect(markup.indexOf('Content-Security-Policy')).toBeLessThan(markup.indexOf('t.example'));
        return doc;
    };

    it.each([
        ['a body (with an image) before the head', `<html ${NS}><body><img src="${T}/p.png"/></body><head><title>t</title></head></html>`],
        ['a stylesheet link before the head', `<html ${NS}><link rel="stylesheet" href="${T}/a.css"/><head><title>t</title></head><body/></html>`],
        ['a style with @import before the head', `<html ${NS}><style>@import url(${T}/a.css);</style><head/><body/></html>`],
        ['an image directly under the root', `<html ${NS}><img src="${T}/p.png"/><head/><body/></html>`],
        ['an svg image before the head', `<html ${NS}><svg xmlns="http://www.w3.org/2000/svg"><image href="${T}/p.png"/></svg><head/><body/></html>`],
        ['text and a comment before the head', `<html ${NS}>x<!--c--><head/><body><img src="${T}/p.png"/></body></html>`],
        ['a body, a link and then the head', `<html ${NS}><body><img src="${T}/p.png"/></body><link rel="stylesheet" href="${T}/a.css"/><head><link rel="stylesheet" href="${T}/b.css"/></head></html>`],
        ['a second head', `<html ${NS}><head><title>t</title></head><head><link rel="stylesheet" href="${T}/a.css"/></head><body/></html>`],
    ])('keeps the policy first: %s', (_name, markup) => {
        const out = sanitizeBookSection(markup, 'application/xhtml+xml');
        const doc = expectPolicyIsFirst(out.markup, out.mediaType);
        // The book is not lost: its body and its styling are still there.
        expect(doc.documentElement.children.length).toBeGreaterThanOrEqual(2);
    });

    it('keeps the head in front when a processing instruction and a body-first section come together', () => {
        const out = sanitizeBookSection(
            `<?xml-stylesheet type="text/xsl" href="${T}/x.xsl"?>\n<html ${NS}><body><img src="${T}/p.png"/></body><head/></html>`,
            'application/xhtml+xml',
        );
        expect(out.markup).not.toContain('xml-stylesheet');
        expectPolicyIsFirst(out.markup, out.mediaType);
    });

    it('does not leave a style on the root, which is read before the meta can be', () => {
        const out = sanitizeBookSection(
            `<html ${NS} style="background: url(${T}/bg.png)"><head/><body/></html>`,
            'application/xhtml+xml',
        );
        expect(out.markup).not.toContain('t.example');
        expectPolicyIsFirst(out.markup, out.mediaType);
    });

    it('still leaves a head that was already first alone', () => {
        const out = sanitizeBookSection(
            `<html ${NS}><head><title>t</title><link rel="stylesheet" href="blob:http://app/css-1"/></head><body><p>Chapter 1</p></body></html>`,
            'application/xhtml+xml',
        );
        const doc = expectPolicyIsFirst(out.markup, out.mediaType);
        expect(doc.querySelector('head title')).not.toBeNull();
        expect(doc.querySelector('head link')?.getAttribute('href')).toBe('blob:http://app/css-1');
        expect(out.markup).toContain('Chapter 1');
    });
});

// security-review-fixes-2026-10-07.md SC-68: the EPUB viewer's chapters are cleaned
// by the same rules, so nothing in a chapter navigates its frame.
describe('sanitizeBookDocument', () => {
    it('drops what would take the frame elsewhere, and keeps the styling', () => {
        const doc = new DOMParser().parseFromString(
            `<html><head>
<meta http-equiv="refresh" content="0;url=https://t.example/">
<base href="https://t.example/">
<link rel="stylesheet" href="style.css"><link rel="prefetch" href="https://t.example/p">
<style>p { color: red }</style>
</head><body><p onclick="x()">Chapter 1</p><a href="javascript:x()">j</a><a href="ch2.xhtml#s">next</a>
<frameset><frame src="https://t.example/f"></frameset><portal src="https://t.example/p"></portal>
<object data="x"></object><iframe srcdoc="<b>x</b>"></iframe></body></html>`,
            'text/html',
        );
        sanitizeBookDocument(doc);
        const out = doc.documentElement.outerHTML;
        for (const bad of ['<meta', '<base', 'rel="prefetch"', '<frame', '<portal', '<object', '<iframe', 'onclick', 'javascript:']) {
            expect(out, bad).not.toContain(bad);
        }
        expect(out).toContain('rel="stylesheet" href="style.css"');
        expect(out).toContain('p { color: red }');
        expect(out).toContain('href="ch2.xhtml#s"');
        expect(out).toContain('Chapter 1');
    });
});
