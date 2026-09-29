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
            .toMatch(/^ {2}<!-- note -->\n<!doctype html><meta http-equiv="Content-Security-Policy"/);
    });

    it('shuts the network and leaves the embedded data: and blob: open', () => {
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
            expect(values.some((value) => /^(https?:|\*)/.test(value)), name).toBe(false);
        }
    });

    it('still fronts a document with no html or head at all', () => {
        expect(withPreviewCsp('<p>hello</p>')).toMatch(/^<meta [^>]+><p>hello<\/p>$/);
    });
});
