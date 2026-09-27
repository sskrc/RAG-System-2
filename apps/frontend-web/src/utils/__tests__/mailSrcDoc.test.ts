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
});
