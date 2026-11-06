import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { packageRoot } from './sourceRoots';
import { specifiersOf, walk } from './sourceImports';

/**
 * The AI's agreements as types live in one place, the workspace package
 * `apps/ai-types` (`@rag-system/ai-types`), and the Rust tests of the crates
 * that own the types write there: `ai-contract` (what the chat reads of its
 * host: `aiApi`, `userJobs`), `ai-host-contract` (`hostTools`), the router's
 * and rag-core's (`turn`, `arbiter`, `aiSettings`; rag-core's `GeneratedHome`
 * in `core/src/source_scan.rs`), ai-types-package-2026-11-01.md. The chat, the admin screen of the
 * AI-Router and the web app read them through the package's `exports`; the
 * web app's own `src/types/` holds RAG-System's answers and settings.
 *
 * Held here: the package's table names every generated file and nothing else,
 * no generated file of the same name is left in the web app (a copy would be
 * read by whoever imports it by path, and drift), and nobody reaches into the
 * package by a path (`../../ai-types/src/...`), which would bypass the table.
 */

const srcDir = fileURLToPath(new URL('..', import.meta.url));
const packageDir = packageRoot('@rag-system/ai-types', 'aiApi');
const generated = (dir: string) => readdirSync(dir).filter((name) => name.endsWith('.generated.ts'));

describe('the AI types package', () => {
    const table = (JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as { exports: Record<string, string> }).exports;

    it('exports every generated file, and each export is a generated file', () => {
        const files = generated(join(packageDir, 'src')).sort();
        expect(files.length).toBeGreaterThan(0);
        expect(Object.values(table).map((path) => path.replace('./src/', '')).sort()).toEqual(files);
        for (const [name, path] of Object.entries(table)) {
            expect(path, name).toBe(`./src/${name.replace('./', '')}.generated.ts`);
            expect(existsSync(join(packageDir, path)), path).toBe(true);
        }
    });

    it('holds nothing but generated files (it has no hand-written code to drift from the Rust types)', () => {
        expect(readdirSync(join(packageDir, 'src')).filter((name) => !name.endsWith('.generated.ts'))).toEqual([]);
    });

    it('leaves no copy of its files in the web app', () => {
        const own = new Set(generated(join(packageDir, 'src')));
        const copies = generated(join(srcDir, 'types')).filter((name) => own.has(name));
        expect(copies).toEqual([]);
    });

    it('is reached by its name and exports, not by a path into it', () => {
        const problems = walk(srcDir).flatMap((file) =>
            specifiersOf(file).flatMap((specifier) => {
                const named = specifier.startsWith('@rag-system/ai-types/');
                if (!named && /(^|\/)ai-types(\/|$)/.test(specifier)) return [`${file.slice(srcDir.length)} imports ${specifier}`];
                if (named && !(`./${specifier.slice('@rag-system/ai-types/'.length)}` in table)) return [`${file.slice(srcDir.length)} imports ${specifier}, which the package does not export`];
                return [];
            }),
        );
        expect(problems).toEqual([]);
    }, 30_000);
});
