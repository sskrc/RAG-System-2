import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * How the page gets the script that stamps the theme before the first paint.
 *
 * The script is the kit's (apps/ui-kit/assets/theme-init.js): it carries a
 * hand-written copy of the theme table, which the kit's own test holds to
 * theme.ts (theme/__tests__/themeInit.test.ts). What is the page's to hold is
 * how it loads it: the one original, served by this app's Vite config and not
 * copied into `public/`, asked for by index.html as a plain blocking script.
 */

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const indexHtml = read('../../../index.html');

describe('pre-paint theme bootstrap', () => {
    it('is the kit\'s one original, served by the Vite config and not copied into public/', () => {
        const original = createRequire(import.meta.url).resolve('@rag-system/ui-kit/assets/theme-init.js');
        expect(readFileSync(original, 'utf8')).toContain('document.documentElement.dataset.theme');
        expect(existsSync(fileURLToPath(new URL('../../../public/theme-init.js', import.meta.url)))).toBe(false);
        expect(read('../../../vite.config.ts')).toContain("resolve('@rag-system/ui-kit/assets/theme-init.js')");
    });

    it('is loaded by index.html in <head> as a plain blocking script', () => {
        // A module or deferred script would run after the first paint, and an
        // inline one would need the CSP to allow inline scripts
        // (spa-csp-2026-10-05.md).
        const head = indexHtml.slice(0, indexHtml.indexOf('</head>'));
        expect(head).toMatch(/<script src="\/theme-init\.js"><\/script>/);
        expect(indexHtml).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
    });
});
