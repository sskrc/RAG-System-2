import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { routes, type Method, type Route } from '../routes';

// The routes the frontend calls, held to the routes the backend declares
// (architecture-review-api-routes-2026-10-18.md). Every URL is built from a
// row of `routes` (routes.ts), so the rows are what is checked: each one is a
// `.route(...)` of the Rust router with the same path, parameter names and
// all, and the methods the row says it calls. A path the backend had no route
// for used to fail only in the browser's console: the settings screen
// reloaded a root ACL from `files/1/metadata`, which the router took for
// `files/:uuid/:filename` (AR-83). The Rust router writes every route as one
// string literal (`.route("/api/...", ...)`, no `nest`), or once in a
// function mounted under several prefixes, so reading the source finds them all.

const here = fileURLToPath(new URL('.', import.meta.url));
const backendSrc = join(here, '../../../../../backend-rs/src');
const frontendSrc = join(here, '../../..');

const walk = (dir: string, keep: (path: string) => boolean): string[] =>
    readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) return name === '__tests__' ? [] : walk(path, keep);
        return keep(path) ? [path] : [];
    });

const backend = walk(backendSrc, (path) => path.endsWith('.rs')).map((path) => readFileSync(path, 'utf8')).join('\n');
const frontend = walk(frontendSrc, (path) => /\.(ts|tsx)$/.test(path) && !path.endsWith('routes.ts'))
    .map((path) => readFileSync(path, 'utf8')).join('\n');

/** The handler expression of a `.route(path, <expr>)` call, up to its closing parenthesis. */
const handlerAt = (text: string, start: number): string => {
    let depth = 1;
    let index = start;
    while (index < text.length && depth > 0) {
        if (text[index] === '(') depth += 1;
        else if (text[index] === ')') depth -= 1;
        index += 1;
    }
    return text.slice(start, index - 1);
};

/**
 * The methods an axum handler expression routes: `get(a).post(b)`, or a
 * variable the function chose earlier (`content`, `people`), whose
 * definitions are read from the function's body.
 */
const methodsOf = (expression: string, body: string): Method[] => {
    let text = expression;
    const variable = /^\s*(\w+)\s*$/.exec(expression);
    if (variable) {
        const definition = new RegExp(`let ${variable[1]} = ([\\s\\S]*?);\\n`).exec(body);
        text = definition?.[1] ?? '';
    }
    return [...new Set([...text.matchAll(/\b(get|post|put|patch|delete)\s*\(/g)].map((m) => m[1].toUpperCase() as Method))];
};

/** Every route of the backend, as path → methods. */
const backendRoutes = (() => {
    const found = new Map<string, Set<Method>>();
    const add = (path: string, methods: Method[]) => {
        const known = found.get(path) ?? new Set<Method>();
        methods.forEach((method) => known.add(method));
        found.set(path, known);
    };
    for (const match of backend.matchAll(/\.route\(\s*"(\/api\/[^"]+)"\s*,/g)) {
        add(match[1], methodsOf(handlerAt(backend, (match.index ?? 0) + match[0].length), ''));
    }
    // Routes written once and mounted under each prefix they are called
    // with: a file's (`file_routes`, under `files/:uuid`), the gallery's
    // (`photo_routes`, under `photos`) and the downloads' (`download_routes`,
    // under `download`): `.route(&path("/sub"), ...)`, called as
    // `file_routes("/api/fs", ...)` and with a share's root.
    for (const [fn, under] of [['file_routes', 'files/:uuid'], ['photo_routes', 'photos'], ['download_routes', 'download']]) {
        const body = new RegExp(`fn ${fn}\\([\\s\\S]*?\\n\\}\\n`).exec(backend)?.[0] ?? '';
        const prefixes = [...backend.matchAll(new RegExp(`${fn}\\("(\\/api\\/[^"]+)"`, 'g'))].map((m) => m[1]);
        for (const sub of body.matchAll(/\.route\(\s*&path\("([^"]*)"\)\s*,/g)) {
            const methods = methodsOf(handlerAt(body, (sub.index ?? 0) + sub[0].length), body);
            for (const prefix of prefixes) add(`${prefix}/${under}${sub[1]}`, methods);
        }
    }
    return found;
})();

const MOUNT_ROOTS: Record<Route['mount'], string[]> = {
    fs: ['/api/fs'],
    // The owner's root and a share's: a shared row is checked under both.
    shared: ['/api/fs', '/api/v1/public/shares/:token'],
    public: ['/api/v1/public'],
    setup: ['/api/setup'],
    root: ['/api'],
};

const rows = Object.entries(routes) as [string, Route][];

describe('the route table against the backend routes', () => {
    it('reads both sides (parser health)', () => {
        // A parser that silently finds nothing would make the next tests pass on nothing.
        expect(backendRoutes.size).toBeGreaterThan(180);
        expect(rows.length).toBeGreaterThan(120);
        expect(backendRoutes.get('/api/fs/files/:uuid')).toEqual(new Set(['GET', 'PUT']));
        expect(backendRoutes.has('/api/v1/public/shares/:token/files/:uuid')).toBe(true);
        expect(backendRoutes.get('/api/fs/photos/people')).toEqual(new Set(['GET', 'POST']));
        expect(backendRoutes.get('/api/fs/download')).toEqual(new Set(['GET', 'POST']));
    });

    it('has a backend route for every row, under every root the row is built for', () => {
        const missing = rows.flatMap(([name, route]) => MOUNT_ROOTS[route.mount]
            .map((root) => (route.path ? `${root}/${route.path}` : root))
            .filter((path) => !backendRoutes.has(path))
            .map((path) => `${name}: ${path}`));
        expect(missing).toEqual([]);
    });

    it('calls each route only with methods the backend routes', () => {
        // Under the owner's root: a share reads the same routes, and writes none of them.
        const wrong = rows.flatMap(([name, route]) => {
            const path = `${MOUNT_ROOTS[route.mount][0]}${route.path ? `/${route.path}` : ''}`;
            const methods = backendRoutes.get(path) ?? new Set();
            return route.methods.filter((method) => !methods.has(method)).map((method) => `${name}: ${method} ${path}`);
        });
        expect(wrong).toEqual([]);
    });

    it('names each route once', () => {
        const seen = new Map<string, string>();
        const twice = rows.flatMap(([name, route]) => {
            const key = `${route.mount} ${route.path}`;
            const first = seen.get(key);
            seen.set(key, name);
            return first ? [`${first} and ${name}: ${key}`] : [];
        });
        expect(twice).toEqual([]);
    });

    it('has no row nothing calls', () => {
        const unused = rows.map(([name]) => name).filter((name) => !new RegExp(`\\broutes\\.${name}\\b`).test(frontend));
        expect(unused).toEqual([]);
    });
});
