import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * How the page gets the script that stamps the theme before the first paint.
 *
 * The script (`theme/theme-init.js`) carries a hand-written copy of the theme
 * table, which theme/__tests__/themeInit.test.ts holds to theme.ts. What is held
 * here is how the page loads it: the one original, served by this app's Vite
 * config and not copied into `public/`, asked for by index.html as a plain
 * blocking script.
 */

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const indexHtml = read('../../../index.html');

describe('pre-paint theme bootstrap', () => {
    it('is the one original, served by the Vite config and not copied into public/', () => {
        expect(read('../../theme/theme-init.js')).toContain('document.documentElement.dataset.theme');
        expect(existsSync(fileURLToPath(new URL('../../../public/theme-init.js', import.meta.url)))).toBe(false);
        expect(read('../../../vite.config.ts')).toContain("'./src/theme/theme-init.js'");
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
