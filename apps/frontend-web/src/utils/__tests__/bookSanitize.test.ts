// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { sanitizeBookSection } from '../bookSanitize';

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
    it('removes everything that can run, and keeps the book readable', () => {
        const { markup: out, mediaType } = sanitizeBookSection(hostile, 'application/xhtml+xml');
        expect(mediaType).toBe('application/xhtml+xml');
        for (const bad of ['<script', 'onclick', 'onerror', 'javascript:', '<iframe', '<meta', 'rel="import"']) {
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
