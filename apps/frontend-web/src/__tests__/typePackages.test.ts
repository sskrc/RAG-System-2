import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { packageRoot } from './sourceRoots';
import { specifiersOf, walk } from './sourceImports';

/**
 * The AI's agreements as types: AI-Router's come as the package
 * `@sskrc/ai-router-types` (its settings, the arbiter, the jobs a person waits
 * for), written by its Rust tests in its own repository; the chat's are
 * `src/chat/types/` (what the chat's screen reads of its host, its tools, a
 * turn's events), a part of the app since the chat came back from its own
 * repository. The web app's own `src/types/` holds RAG-System's answers and
 * settings.
 *
 * Held here, of how the web app reads them: AI-Router's by a name its `exports`
 * has, never by a path into the package; no generated file of the same name is
 * left in `src/types/` (a copy would be read by whoever imports it by path, and
 * drift); and a type the chat owns is read from `src/chat/types/`. AI-Router's
 * package still carries frozen copies of three of those (`chatTools`,
 * `hostTools`, `turn`) under the same names, and a value typed by one does not
 * fit the chat.
 */

const srcDir = fileURLToPath(new URL('..', import.meta.url));
const PACKAGES = [{ name: '@sskrc/ai-router-types', exported: 'userJobs' }].map(({ name, exported }) => {
    const dir = packageRoot(name, exported);
    const table = (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { exports: Record<string, string> }).exports;
    return { name, dir, table };
});
const chatTypesDir = join(srcDir, 'chat', 'types');
const chatOwned = readdirSync(chatTypesDir).filter((name) => name.endsWith('.generated.ts')).map((name) => `./${name.replace('.generated.ts', '')}`);
const generated = (dir: string) => readdirSync(dir).filter((name) => name.endsWith('.generated.ts'));

describe('the AI\'s types', () => {
    it('are the package the manifest names, with the files its exports point at, and the chat\'s own', () => {
        expect(PACKAGES.map((entry) => entry.name)).toEqual(['@sskrc/ai-router-types']);
        for (const { name, dir, table } of PACKAGES) {
            expect(Object.keys(table).length, name).toBeGreaterThan(0);
            for (const path of Object.values(table)) expect(existsSync(join(dir, path)), `${name} ${path}`).toBe(true);
        }
        expect(chatOwned.length).toBeGreaterThan(0);
    });

    it('leave no copy of the package\'s files in the web app', () => {
        const own = new Set(PACKAGES.flatMap(({ dir, table }) => Object.values(table).map((path) => basename(join(dir, path)))).filter((name) => name.endsWith('.generated.ts')));
        expect(own.size).toBeGreaterThan(0);
        expect(generated(join(srcDir, 'types')).filter((name) => own.has(name))).toEqual([]);
    });

    it('are reached by their names and exports, not by a path into the package', () => {
        const problems = walk(srcDir).flatMap((file) =>
            specifiersOf(file).flatMap((specifier) => {
                const from = PACKAGES.find(({ name }) => specifier === name || specifier.startsWith(`${name}/`));
                if (!from && /(^|\/)ai-router-types(\/|$)/.test(specifier)) return [`${file.slice(srcDir.length)} imports ${specifier}`];
                if (from && !(`./${specifier.slice(from.name.length + 1)}` in from.table)) return [`${file.slice(srcDir.length)} imports ${specifier}, which the package does not export`];
                return [];
            }),
        );
        expect(problems).toEqual([]);
    }, 30_000);

    it('give a type the chat owns from src/chat/types, not from AI-Router\'s frozen copy of it', () => {
        expect(chatOwned).toEqual(expect.arrayContaining(['./chatTools', './hostTools', './turn']));
        const router = PACKAGES[0].name;
        const problems = walk(srcDir).flatMap((file) =>
            specifiersOf(file)
                .filter((specifier) => specifier.startsWith(`${router}/`) && chatOwned.includes(`./${specifier.slice(router.length + 1)}`))
                .map((specifier) => `${file.slice(srcDir.length)} imports ${specifier}: the chat's is src/chat/types/${specifier.slice(router.length + 1)}.generated`),
        );
        expect(problems).toEqual([]);
    }, 30_000);
});
