// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { buildMailSrcDoc } from '../mailSrcDoc';

describe('buildMailSrcDoc', () => {
    it('adds a CSP that blocks remote resources by default and drops scripts', () => {
        const out = buildMailSrcDoc('<head><title>t</title></head><body><img src="http://tracker/x.gif"><script>steal()</script></body>');
        expect(out).toContain('Content-Security-Policy');
        expect(out).toContain("default-src 'none'");
        expect(out).toContain('img-src data: blob:');
        expect(out).not.toContain('img-src data: blob: https:');
        expect(out).not.toContain('<script');
    });

    it('permits https images only when remote content is opted in', () => {
        const out = buildMailSrcDoc('<p>hi</p>', { allowRemote: true });
        expect(out).toContain('img-src data: blob: https:');
        expect(out).toContain('<meta http-equiv="Content-Security-Policy"');
    });

    it('wraps a bare fragment so the meta is present', () => {
        const out = buildMailSrcDoc('<p>hi</p>');
        expect(out.startsWith('<!DOCTYPE html>')).toBe(true);
        expect(out).toContain('<p>hi</p>');
    });

    // security-review-fixes-2026-10-06.md SR-77: the policy covers only what is
    // parsed after it, and only from inside <head>.
    describe('puts the policy where it covers the whole body', () => {
        const parsed = (html: string) => new DOMParser().parseFromString(buildMailSrcDoc(html), 'text/html');
        const policyCoversImage = (html: string) => {
            const doc = parsed(html);
            const meta = doc.querySelector('meta[http-equiv="Content-Security-Policy"]');
            const img = doc.querySelector('img');
            expect(meta?.parentElement).toBe(doc.head);
            expect(img).not.toBeNull();
            // The meta comes first in document order.
            expect(meta!.compareDocumentPosition(img!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        };

        it('before an image placed ahead of <head>', () => {
            policyCoversImage('<img src="http://tracker/x.gif"><html><head><title>t</title></head><body>hi</body></html>');
        });

        it('not after a <head written inside a comment or an attribute', () => {
            policyCoversImage('<html><!-- <head > --><body><img src="http://tracker/x.gif"></body></html>');
            policyCoversImage('<html><body><p title="<head x">a</p><img src="http://tracker/x.gif"></body></html>');
        });

        // security-review-fixes-2026-10-07.md SC-66: an empty comment, and one
        // that ends at --!>, close where a regex does not expect.
        it('ahead of an element in what looks like a leading comment', () => {
            policyCoversImage('<!--><img src="http://tracker/x.gif"><!-- --><!DOCTYPE html><html><head></head><body>hi</body></html>');
            policyCoversImage('<!---><img src="http://tracker/x.gif">--><!DOCTYPE html><html><head></head><body>hi</body></html>');
            policyCoversImage('<!-- a --!><img src="http://tracker/x.gif"> --><!DOCTYPE html><html><body>hi</body></html>');
        });

        it('after a leading doctype', () => {
            const out = buildMailSrcDoc('<!DOCTYPE html><html><head></head><body><img src="http://t/x.gif"></body></html>');
            expect(out.startsWith('<!DOCTYPE html><meta http-equiv="Content-Security-Policy"')).toBe(true);
            policyCoversImage('<!DOCTYPE html><html><head></head><body><img src="http://t/x.gif"></body></html>');
        });
    });
});
