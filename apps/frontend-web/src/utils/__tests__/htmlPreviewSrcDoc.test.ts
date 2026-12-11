import { describe, expect, it } from 'vitest';
import { withPreviewCsp } from '../htmlPreviewSrcDoc';

const META = '<meta http-equiv="Content-Security-Policy"';

describe('withPreviewCsp', () => {
    it('puts the policy before anything that could run', () => {
        // A script ahead of <head> would run before a meta placed inside it.
        const html = '<html><script>fetch("https://x.example")</script><head></head><body></body></html>';
        const out = withPreviewCsp(html);
        expect(out.startsWith(META)).toBe(true);
        expect(out.indexOf(META)).toBeLessThan(out.indexOf('<script>'));
        expect(out.endsWith(html)).toBe(true);
    });

    it('keeps a leading doctype first, so the page stays in standards mode', () => {
        const out = withPreviewCsp('<!DOCTYPE html>\n<html><head><title>t</title></head></html>');
        expect(out.startsWith('<!DOCTYPE html>' + META)).toBe(true);
        expect(withPreviewCsp('  <!-- note -->\n<!doctype html><p>x</p>'))
            .toMatch(/^<!doctype html><meta http-equiv="Content-Security-Policy"[^>]*><meta name="referrer" content="no-referrer"> {2}<!-- note -->\n<!doctype html><p>x<\/p>$/);
    });

    // security-review-fixes-2026-10-07.md SC-66: comments a regex misreads. What
    // looked like a comment held an element, which came before the meta.
    it('stays in front of whatever a leading "comment" hides', () => {
        for (const html of [
            '<!--><img src="https://t.example/x.gif"><!-- --><!DOCTYPE html><p>x</p>',
            '<!---><img src="https://t.example/x.gif">--><!DOCTYPE html><p>x</p>',
            '<!-- a --!><img src="https://t.example/x.gif"> --><!DOCTYPE html><p>x</p>',
        ]) {
            const out = withPreviewCsp(html);
            expect(out.startsWith('<!DOCTYPE html>' + META), html).toBe(true);
            expect(out.indexOf(META), html).toBeLessThan(out.indexOf('<img'));
            expect(out.endsWith(html), html).toBe(true);
        }
    });

    // html-external-scripts-2026-12-11.md (Issue #36): a CDN's scripts, styles, fonts and pictures load; the
    // document's own requests, plain http and media from the network do not.
    it('loads https scripts, styles, fonts and pictures, shuts the document\'s own requests, and leaves the embedded data: and blob: open', () => {
        const csp = /content="([^"]*)"/.exec(withPreviewCsp('<p>x</p>'))?.[1] ?? '';
        const directives = new Map(csp.split('; ').map((part) => {
            const [name, ...values] = part.split(' ');
            return [name, values] as const;
        }));
        expect(directives.get('default-src')).toEqual(["'none'"]);
        expect(directives.get('connect-src')).toEqual(["'none'"]);
        expect(directives.get('form-action')).toEqual(["'none'"]);
        for (const name of ['img-src', 'media-src', 'font-src', 'style-src', 'script-src']) {
            const values = directives.get(name) ?? [];
            expect(values, name).toContain('data:');
            expect(values.some((value) => /^(http:|\*)/.test(value) || value.includes('.')), name).toBe(false);
            expect(values.includes('https:'), name).toBe(name !== 'media-src');
        }
        // What it loads is not told which page of the app (and which file) asked.
        expect(withPreviewCsp('<p>x</p>')).toContain('<meta name="referrer" content="no-referrer">');
    });

    it('still fronts a document with no html or head at all', () => {
        expect(withPreviewCsp('<p>hello</p>')).toMatch(/^<meta [^>]+><meta [^>]+><p>hello<\/p>$/);
    });
});
