import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { packageRoot } from './sourceRoots';
import { specifiersOf, walk } from './sourceImports';

/**
 * The AI's agreements as types come with the packages of the products that own
 * them (ai-assets-s2-rn12-2026-11-13.md): `@sskrc/ai-router-types` (AI-Router's:
 * its settings, the arbiter, the jobs a person waits for) and `@sskrc/chat-types`
 * (the chat's: what its screen reads of its host, its tools, a turn's events).
 * Their Rust tests write them in their own repositories; the web app's own
 * `src/types/` holds RAG-System's answers and settings.
 *
 * Held here, of how the web app reads them: by a name each package's `exports`
 * has, never by a path into one; no generated file of the same name is left in
 * the web app (a copy would be read by whoever imports it by path, and drift);
 * and a type the chat owns is read from the chat's package, which is what the
 * chat's screen (`@sskrc/chat-ui`) is typed by. AI-Router's package still carries
 * frozen copies of three of those (`chatTools`, `hostTools`, `turn`) under the same
 * names, and a value typed by one does not fit the chat.
 */

const srcDir = fileURLToPath(new URL('..', import.meta.url));
const PACKAGES = [
    { name: '@sskrc/ai-router-types', exported: 'userJobs' },
    { name: '@sskrc/chat-types', exported: 'chatApi' },
].map(({ name, exported }) => {
    const dir = packageRoot(name, exported);
    const table = (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { exports: Record<string, string> }).exports;
    return { name, dir, table };
});
const chatOwned = Object.keys(PACKAGES[1].table);
const generated = (dir: string) => readdirSync(dir).filter((name) => name.endsWith('.generated.ts'));

describe('the packages of the AI\'s types', () => {
    it('are the two the manifests name, each with the files its exports point at', () => {
        expect(PACKAGES.map((entry) => entry.name)).toEqual(['@sskrc/ai-router-types', '@sskrc/chat-types']);
        for (const { name, dir, table } of PACKAGES) {
            expect(Object.keys(table).length, name).toBeGreaterThan(0);
            for (const path of Object.values(table)) expect(existsSync(join(dir, path)), `${name} ${path}`).toBe(true);
        }
    });

    it('leave no copy of their files in the web app', () => {
        const own = new Set(PACKAGES.flatMap(({ dir, table }) => Object.values(table).map((path) => basename(join(dir, path)))).filter((name) => name.endsWith('.generated.ts')));
        expect(own.size).toBeGreaterThan(0);
        expect(generated(join(srcDir, 'types')).filter((name) => own.has(name))).toEqual([]);
    });

    it('are reached by their names and exports, not by a path into one', () => {
        const problems = walk(srcDir).flatMap((file) =>
            specifiersOf(file).flatMap((specifier) => {
                const from = PACKAGES.find(({ name }) => specifier === name || specifier.startsWith(`${name}/`));
                if (!from && /(^|\/)(ai-router-types|chat-types)(\/|$)/.test(specifier)) return [`${file.slice(srcDir.length)} imports ${specifier}`];
                if (from && !(`./${specifier.slice(from.name.length + 1)}` in from.table)) return [`${file.slice(srcDir.length)} imports ${specifier}, which the package does not export`];
                return [];
            }),
        );
        expect(problems).toEqual([]);
    }, 30_000);

    it('give a type the chat owns from the chat\'s package, not from AI-Router\'s frozen copy of it', () => {
        expect(chatOwned).toEqual(expect.arrayContaining(['./chatTools', './hostTools', './turn']));
        const router = PACKAGES[0].name;
        const problems = walk(srcDir).flatMap((file) =>
            specifiersOf(file)
                .filter((specifier) => specifier.startsWith(`${router}/`) && chatOwned.includes(`./${specifier.slice(router.length + 1)}`))
                .map((specifier) => `${file.slice(srcDir.length)} imports ${specifier}: the chat's is @sskrc/chat-types/${specifier.slice(router.length + 1)}`),
        );
        expect(problems).toEqual([]);
    }, 30_000);
});
