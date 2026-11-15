import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MERMAID_FRAME_PATH } from '../../mermaidFrame/protocol';

// security-review-2026-10-12.md SE-3: the page the app serves for the frame
// that lays a chart out (the frame itself, its script and its messages are in
// `src/mermaidFrame/`; the page, its policy and the build that bundles the
// script are `public/mermaid-frame.html` and `vite.config.ts`).

const read = (relative: string) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');

describe('the frame page', () => {
    const html = read('../../../public/mermaid-frame.html');
    const csp = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1] ?? '';
    const directive = (name: string) =>
        csp
            .split(';')
            .map((d) => d.trim().split(/\s+/))
            .find(([n]) => n === name)
            ?.slice(1);

    it('is where the app loads it from', () => {
        expect(MERMAID_FRAME_PATH).toBe('/mermaid-frame.html');
    });

    it('loads no image from the network, and no style, font or connection', () => {
        expect(csp).not.toBe('');
        expect(directive('default-src')).toEqual(["'none'"]);
        expect(directive('img-src')).toEqual(['data:', 'blob:']);
        expect(directive('style-src')).toEqual(["'unsafe-inline'"]);
        for (const name of ['connect-src', 'font-src', 'frame-src', 'media-src', 'object-src']) {
            // Not named, so default-src 'none' stands; or named and closed.
            const value = directive(name);
            expect(value === undefined || (value.length === 1 && value[0] === "'none'"), name).toBe(true);
        }
    });

    it('runs one script from its own server and no inline or eval script', () => {
        expect(directive('script-src')).toEqual(["'self'"]);
        const scripts = [...html.matchAll(/<script\b([^>]*)>/g)].map((m) => m[1]);
        expect(scripts).toHaveLength(1);
        expect(scripts[0]).toContain('src="/libs/mermaid-frame/mermaid-frame.js"');
        // A classic script: a module from an opaque origin is fetched in CORS mode.
        expect(scripts[0]).not.toContain('type=');
        expect(html).not.toMatch(/<script[^>]*>[^<]+<\/script>/);
    });

    it('is the file that vite.config.ts serves and bundles', () => {
        const config = read('../../../vite.config.ts');
        expect(config).toContain("const MERMAID_FRAME_BASE = '/libs/mermaid-frame'");
        expect(config).toContain("const MERMAID_FRAME_FILE = 'mermaid-frame.js'");
        expect(config).toContain("format: 'iife'");
        expect(config).toContain('inlineDynamicImports: true');
        expect(config).toMatch(/plugins: \[[^\]]*mermaidFramePlugin\(\)/);
    });
});

