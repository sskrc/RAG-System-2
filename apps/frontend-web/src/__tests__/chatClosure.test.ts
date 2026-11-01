import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { chainTo, closureOf, workspaceFile, readFromDisk, requestsMadeIn, walk, type ReadSource } from './chatSourceGraph';

/**
 * What the chat carries with it (ai-router-2026-11-01.md F6a).
 *
 * `chatHostBoundary.test.ts` holds what `components/AIChat/` itself imports.
 * The chat is to become a package of its own, and a package carries every file
 * its files import, and theirs, and so on. So the files it reaches (the
 * closure of its imports, type-only imports and `import()` included) must not
 * include the app's routes and client (`lib/api`), its services, its
 * settings, its contexts, its router, the file explorer or RAG-System's own
 * host. Nor may any file in the closure make a request or import a package
 * that does (`axios`): how the chat asks a server is `ChatTransport`'s, and
 * what a shared piece (Markdown, the speech player) needs of the app is
 * handed in (`PlantUmlServerContext`, `SpeechSource`).
 *
 * When this fails it names the chain from the chat to the file: cut it at the
 * app's end, by a type or a pure function moved out, or an opening on
 * `ChatHost`/`ChatTransport`.
 */

const srcDir = fileURLToPath(new URL('..', import.meta.url));
const chatDir = join(srcDir, 'components', 'AIChat');

/** Where the closure may not reach, relative to `src/` (a folder, or a file without its extension). */
const OUT_OF_THE_CHAT = [
    'lib/api',
    'lib/speech/speechApi',
    'lib/speech/ragSpeech',
    'services',
    'config',
    'contexts',
    'router',
    'components/FileExplorer',
    'components/RagSystemChat',
    'components/UserContext',
    'components/UserProvider',
];

/** Packages that make a request. */
const REQUEST_PACKAGES = ['axios'];

const isUnder = (path: string, place: string) => path === place || path.startsWith(`${place}/`);
const withoutExtension = (path: string) => path.replace(/\.tsx?$/, '');
const isTest = (path: string) => /(^|\/)__tests__\//.test(path) || /\.test\.tsx?$/.test(path);

/** What the closure reaches that it may not: files in the places above, packages that make requests, and requests. */
export const leaksOf = (roots: string[], read: ReadSource, resolveBare?: (specifier: string) => string | undefined): string[] => {
    const closure = closureOf(roots, read, undefined, resolveBare);
    const rel = (file: string) => relative(srcDir, file).split(sep).join('/');
    const leaks: string[] = [];
    for (const file of closure.files.keys()) {
        const place = OUT_OF_THE_CHAT.find((p) => isUnder(withoutExtension(rel(file)), p));
        if (place) leaks.push(`reaches ${place}: ${chainTo(closure, file, srcDir)}`);
        for (const request of requestsMadeIn(read(file) ?? '')) leaks.push(`${rel(file)} calls ${request}`);
    }
    for (const name of REQUEST_PACKAGES) {
        for (const file of closure.packages.get(name) ?? []) leaks.push(`reaches ${name}: ${chainTo(closure, file, srcDir)}`);
    }
    return leaks;
};

describe('what the chat carries with it', () => {
    it('reaches no routes, client, service, setting, context, router or explorer, and makes no request', () => {
        const roots = walk(chatDir).filter((file) => !isTest(relative(srcDir, file)));
        expect(roots.length).toBeGreaterThan(50);
        // The workspace packages' files (the kit, the AI types) are part of what the chat carries: they are followed
        // through the packages' exports, and they may leak no more than the chat's.
        expect(leaksOf(roots, readFromDisk, workspaceFile)).toEqual([]);
    });

    describe('sees a leak', () => {
        // A tiny app: the root is a chat file, and the rest stand where the app's files stand.
        const at = (path: string) => join(srcDir, path);
        const app = (files: Record<string, string>): ReadSource => (path) => files[relative(srcDir, path).split(sep).join('/')];
        const roots = [at('components/AIChat/Thing.tsx')];

        it('passes a closure of the chat\'s own files and shared pieces', () => {
            const read = app({
                'components/AIChat/Thing.tsx': "import { a } from '../../hooks/useA';",
                'hooks/useA.ts': "import { b } from '../utils/b'; import React from 'react';",
                'utils/b.ts': 'export const b = 1;',
            });
            expect(leaksOf(roots, read)).toEqual([]);
        });

        it('names the chain to a file in the app that is two steps away', () => {
            const read = app({
                'components/AIChat/Thing.tsx': "import { a } from '../../hooks/useA';",
                'hooks/useA.ts': "import { api } from '../lib/api';",
                'lib/api/index.ts': "import axios from 'axios';",
            });
            expect(leaksOf(roots, read)).toEqual([
                'reaches lib/api: lib/api/index.ts <- hooks/useA.ts <- components/AIChat/Thing.tsx',
                'reaches axios: lib/api/index.ts <- hooks/useA.ts <- components/AIChat/Thing.tsx',
            ]);
        });

        it('sees a service reached by a type-only import, a re-export and import()', () => {
            for (const line of [
                "import type { UserJob } from '../../services/UserJobService';",
                "export { isActiveState } from '../../services/UserJobService';",
                "const later = () => import('../../services/UserJobService');",
            ]) {
                const read = app({ 'components/AIChat/Thing.tsx': line, 'services/UserJobService.ts': '' });
                expect(leaksOf(roots, read), line).toEqual(['reaches services: services/UserJobService.ts <- components/AIChat/Thing.tsx']);
            }
        });

        it('sees the app\'s settings and an index that stands for a folder', () => {
            const read = app({
                'components/AIChat/Thing.tsx': "import { useExternalService } from '../../config';",
                'config/index.ts': '',
            });
            expect(leaksOf(roots, read)).toEqual(['reaches config: config/index.ts <- components/AIChat/Thing.tsx']);
        });

        it('sees a request made in a shared piece, and axios named there', () => {
            const read = app({
                'components/AIChat/Thing.tsx': "import { load } from '../common/Load';",
                'components/common/Load.ts': "import axios from 'axios'; export const load = () => fetch('/x');",
            });
            expect(leaksOf(roots, read)).toEqual([
                'components/common/Load.ts calls fetch',
                'reaches axios: components/common/Load.ts <- components/AIChat/Thing.tsx',
            ]);
        });

        it('does not take a place for a name that only starts like it', () => {
            const read = app({
                'components/AIChat/Thing.tsx': "import { a } from '../../services-like/a'; import { b } from '../../configs/b';",
                'services-like/a.ts': '',
                'configs/b.ts': '',
            });
            expect(leaksOf(roots, read)).toEqual([]);
        });
    });
});
