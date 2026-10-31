import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * The chat reaches the app around it only through its `ChatHost`
 * (`components/AIChat/chatHost.ts`, ai-router-2026-11-01.md F1) and the server
 * behind it only through its `ChatTransport` (`chatTransport.ts`, F3).
 *
 * The chat is to be handed to other apps, so nothing under `components/AIChat/`
 * may import the file explorer, the router or the contexts: its file viewer,
 * folder picker, history, signed-in user and jobs come from the host, and only
 * `components/RagSystemChat/` (RAG-System's host) reads the app's own pieces.
 * Nor may it import `lib/api` (the app's routes and client) or the speech
 * API, call `fetch`, or open an `EventSource`: what it asks of a server is a
 * method of the transport, and `RagSystemChat/ragChatTransport.ts` is the one
 * place those routes are read. Tests are held to it too: they give the chat a
 * host (`fakeChatHost`) and a transport (`fakeChatTransport`), not a mock of
 * a module behind it.
 *
 * And the chat is mounted only as `RagSystemChat`: a bare `AIChat` has no host
 * and throws on its first read of it.
 *
 * Imports are read with the TypeScript parser, so a path in a comment or a
 * string is not one; `import()` and the `vi.mock`/`vi.importActual` family are
 * read as imports.
 */

const srcDir = fileURLToPath(new URL('..', import.meta.url));
const chatDir = join(srcDir, 'components', 'AIChat');
const hostDir = join(srcDir, 'components', 'RagSystemChat');

/** Places the chat does not import, relative to `src/` (a folder or a file without its extension). */
const OFF_LIMITS = [
    'components/FileExplorer',
    'router',
    'contexts',
    'components/UserContext',
    'components/UserProvider',
    // The app's routes and client, and the speech engine's own calls (the transport's `speech` is the way in).
    'lib/api',
    'lib/speech/speechApi',
];

/** Packages that make a request: the transport makes them for the chat. */
const OFF_LIMITS_PACKAGES = ['axios'];

/** Globals that make a request. */
const REQUEST_GLOBALS = new Set(['fetch', 'XMLHttpRequest', 'EventSource', 'WebSocket', 'navigator.sendBeacon']);

const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return walk(path);
        return /\.tsx?$/.test(entry.name) ? [path] : [];
    });

const MODULE_CALLEES = new Set(['import', 'require', 'vi.mock', 'vi.doMock', 'vi.importActual', 'vi.importMock']);

/** Every module a file names: static imports, `export … from`, `import()`, `require()` and `vi.mock()`. */
const specifiersOf = (file: string): string[] => {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const found: string[] = [];
    const visit = (node: ts.Node) => {
        if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
            found.push(node.moduleSpecifier.text);
        } else if (ts.isCallExpression(node) && node.arguments.length > 0 && ts.isStringLiteralLike(node.arguments[0])) {
            const callee = node.expression.kind === ts.SyntaxKind.ImportKeyword ? 'import' : node.expression.getText(source);
            if (MODULE_CALLEES.has(callee)) found.push(node.arguments[0].text);
        } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
            found.push(node.argument.literal.text);
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
};

/** The request-making globals a file calls or constructs (`fetch(…)`, `new EventSource(…)`). */
export const requestsMadeIn = (text: string): string[] => {
    const source = ts.createSourceFile('source.ts', text, ts.ScriptTarget.Latest, true);
    const found: string[] = [];
    const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
            const callee = node.expression.getText(source).replace(/^(window|globalThis)\./, '');
            if (REQUEST_GLOBALS.has(callee)) found.push(callee);
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
};

/** The place under `src/` a relative specifier from `file` points at, or null for a package. */
const target = (file: string, specifier: string): string | null => {
    if (!specifier.startsWith('.')) return null;
    return relative(srcDir, resolve(dirname(file), specifier)).split(sep).join('/');
};

const isUnder = (path: string, place: string) => path === place || path.startsWith(`${place}/`);

/** The off-limits place a specifier from `file` reaches, if it reaches one. */
export const offLimitsReached = (file: string, specifier: string): string | undefined => {
    const path = target(file, specifier);
    return path === null ? undefined : OFF_LIMITS.find((place) => isUnder(path, place));
};

describe('the chat reaches the app only through its host', () => {
    it('imports nothing from the explorer, the router or the contexts', () => {
        const files = walk(chatDir);
        expect(files.length).toBeGreaterThan(50);
        const reached = files.flatMap((file) =>
            specifiersOf(file).flatMap((specifier) => {
                const place = offLimitsReached(file, specifier);
                return place ? [`${relative(srcDir, file)} imports ${specifier} (${place})`] : [];
            }),
        );
        expect(reached).toEqual([]);
    });

    it('imports no package that makes requests and makes none of its own', () => {
        const files = walk(chatDir);
        const reached = files.flatMap((file) => [
            ...specifiersOf(file)
                .filter((specifier) => OFF_LIMITS_PACKAGES.includes(specifier))
                .map((specifier) => `${relative(srcDir, file)} imports ${specifier}`),
            ...requestsMadeIn(readFileSync(file, 'utf8')).map((request) => `${relative(srcDir, file)} calls ${request}`),
        ]);
        expect(reached).toEqual([]);
    });

    it('is mounted only through RagSystemChat', () => {
        const chat = join(chatDir, 'AIChat');
        const bare = walk(srcDir)
            .filter((file) => !file.startsWith(chatDir + sep) && !file.startsWith(hostDir + sep))
            // Parsing the whole app is slow; only a file that says "AIChat" can import it.
            .filter((file) => readFileSync(file, 'utf8').includes('AIChat'))
            .flatMap((file) =>
                specifiersOf(file).flatMap((specifier) => {
                    const path = target(file, specifier);
                    return path !== null && join(srcDir, path) === chat ? [relative(srcDir, file)] : [];
                }),
            );
        expect(bare).toEqual([]);
    });

    it('sees a request made without the transport', () => {
        expect(requestsMadeIn('const r = await fetch(url); const s = new EventSource(u);')).toEqual(['fetch', 'EventSource']);
        expect(requestsMadeIn('window.fetch(url); globalThis.fetch(url); new window.XMLHttpRequest();')).toEqual(['fetch', 'fetch', 'XMLHttpRequest']);
        expect(requestsMadeIn('navigator.sendBeacon(u); transport.fetchStatus(); prefetch(x);')).toEqual(['navigator.sendBeacon']);
        expect(requestsMadeIn('// fetch(url)\nconst s = "new EventSource()";')).toEqual([]);
    });

    it('sees the places it keeps out', () => {
        const file = join(chatDir, 'useX.ts');
        expect(offLimitsReached(file, '../FileExplorer/FullPreviewOverlay')).toBe('components/FileExplorer');
        expect(offLimitsReached(file, '../../router')).toBe('router');
        expect(offLimitsReached(file, '../../contexts/UserJobsContext')).toBe('contexts');
        expect(offLimitsReached(file, '../UserContext')).toBe('components/UserContext');
        expect(offLimitsReached(join(chatDir, '__tests__', 'a.test.ts'), '../../../contexts/ConfigContext')).toBe('contexts');
        expect(offLimitsReached(file, '../../lib/api')).toBe('lib/api');
        expect(offLimitsReached(file, '../../lib/api/routes')).toBe('lib/api');
        expect(offLimitsReached(file, '../../lib/speech/speechApi')).toBe('lib/speech/speechApi');
        expect(offLimitsReached(file, '../../lib/speech/speechText')).toBeUndefined();
        expect(offLimitsReached(file, '../../lib/apiary')).toBeUndefined();
        expect(offLimitsReached(file, '../common/PathPickerModal')).toBeUndefined();
        expect(offLimitsReached(file, '../../hooks/useEventCallback')).toBeUndefined();
        expect(offLimitsReached(file, '../../routers')).toBeUndefined();
        expect(offLimitsReached(file, 'react')).toBeUndefined();
    });
});
