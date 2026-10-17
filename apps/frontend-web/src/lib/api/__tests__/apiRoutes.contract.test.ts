import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The routes the frontend calls, held to the routes the backend declares.
// A path the backend has no route for used to fail only in the browser's
// console: the settings screen reloaded a root ACL from `files/1/metadata`,
// which the router took for `files/:uuid/:filename` (AR-83). The Rust router
// writes every route as one string literal (`.route("/api/...", ...)`, no
// `nest`), so reading the source finds them all.

const here = fileURLToPath(new URL('.', import.meta.url));
const backendSrc = join(here, '../../../../../backend-rs/src');
const frontendSrc = join(here, '../../..');

const walk = (dir: string, keep: (path: string) => boolean): string[] =>
    readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) return walk(path, keep);
        return keep(path) ? [path] : [];
    });

const backendSources = walk(backendSrc, (path) => path.endsWith('.rs')).map((path) => readFileSync(path, 'utf8'));

/**
 * Routes written once and mounted under each prefix they are called with:
 * a file's (`file_routes` in api/mod.rs, under `files/:uuid`), the
 * gallery's (`photo_routes`, under `photos`) and the downloads'
 * (`download_routes`, under `download`). Each writes its sub-routes as
 * `&path("/sub")` and is called as `file_routes("/api/fs", ...)` and with a
 * share's root: every prefix with every sub-route.
 */
const mountedRoutes = (fn: string, under: string): string[] => {
    const all = backendSources.join('\n');
    const body = new RegExp(`fn ${fn}\\([\\s\\S]*?\\n\\}\\n`).exec(all)?.[0] ?? '';
    const subs = [...body.matchAll(/&path\("([^"]*)"\)/g)].map((m) => m[1]);
    const prefixes = [...all.matchAll(new RegExp(`${fn}\\("(\\/api\\/[^"]+)"`, 'g'))].map((m) => m[1]);
    return prefixes.flatMap((prefix) => subs.map((sub) => `${prefix}/${under}${sub}`));
};

/** Every `.route("/api/...")` of the backend, as its path segments. */
const backendRoutes: string[][] = [
    ...backendSources.flatMap((text) => [...text.matchAll(/\.route\(\s*"(\/api\/[^"]+)"/g)].map((m) => m[1])),
    ...mountedRoutes('file_routes', 'files/:uuid'),
    ...mountedRoutes('photo_routes', 'photos'),
    ...mountedRoutes('download_routes', 'download'),
].map((route) => route.split('/').filter(Boolean));

/** Where each frontend root lands on the backend: under the same path (the backend serves /api/fs itself). */
const ROOTS: Record<string, string> = {
    'api.fsBase': '/api/fs',
    'api.publicBase': '/api/v1/public',
    'api.fs': '/api/fs',
    fsPath: '/api/fs',
    'api.public': '/api/v1/public',
    publicPath: '/api/v1/public',
    'api.setup': '/api/setup',
    setupPath: '/api/setup',
};

interface Call {
    file: string;
    path: string;
    /** Built with `api.fsBase` / `api.publicBase`: a prefix, not a route. */
    base: boolean;
}

/**
 * The calls whose first argument is a string or template literal. Anything
 * else (a variable, a concatenation) cannot be checked here and is counted
 * instead.
 */
const collect = () => {
    const calls: Call[] = [];
    const unchecked: string[] = [];
    const sources = walk(
        frontendSrc,
        (path) => /\.(ts|tsx)$/.test(path) && !/\.test\.tsx?$/.test(path) && !path.includes('__tests__'),
    );
    for (const file of sources) {
        const text = readFileSync(file, 'utf8');
        // `api.file(uuid, 'sub', token)`: the file's sub-route, the same under
        // the owner's root and a share's.
        for (const match of text.matchAll(/\bapi\.file\(\s*[^,()]+(?:\([^()]*\))?[^,()]*,\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g)) {
            const sub = match[2].split('?')[0];
            calls.push({ file: relative(frontendSrc, file), path: `/api/fs/files/\${uuid}${sub ? `/${sub}` : ''}`, base: false });
        }
        // `api.download(token?, uuid?)`: the downloads, under the owner's root
        // and a share's alike.
        for (let n = text.match(/\bapi\.download\(/g)?.length ?? 0; n > 0; n -= 1) {
            calls.push({ file: relative(frontendSrc, file), path: '/api/fs/download', base: false });
        }
        for (const match of text.matchAll(/\b(api\.fsBase|api\.publicBase|api\.fs|api\.public|api\.setup|fsPath|publicPath|setupPath)\(\s*([^)]?)/g)) {
            const root = ROOTS[match[1]];
            const rest = text.slice((match.index ?? 0) + match[0].length - match[2].length);
            if (rest.startsWith(')')) {
                calls.push({ file: relative(frontendSrc, file), path: root, base: false });
                continue;
            }
            const literal = /^(['"`])((?:\\.|(?!\1)[^\\])*)\1\s*[),]/.exec(rest);
            if (!literal) {
                // `fsPath(suffix)` inside paths.ts itself, and calls built from a variable.
                if (!file.endsWith('paths.ts')) unchecked.push(relative(frontendSrc, file));
                continue;
            }
            const suffix = literal[2].split('?')[0].replace(/^\/+/, '');
            calls.push({ file: relative(frontendSrc, file), path: `${root}/${suffix}`, base: match[1].endsWith('Base') });
        }
    }
    return { calls, unchecked };
};

/**
 * Whether one segment of a call can be one segment of a route. A literal
 * word must meet the same literal: meeting a `:param` is how `files/1/metadata`
 * passed for `files/:uuid/:filename`. Anything dynamic (`${...}`, a number)
 * may be a param or a literal, since its value is not known here.
 */
const segmentMatches = (part: string, segment: string): boolean => {
    // A number or a file name is a value, as `${...}` is.
    const dynamic = part.includes('${') || /^\d+$/.test(part) || /\.\w+$/.test(part);
    if (segment.startsWith(':')) return dynamic;
    return dynamic || part === segment;
};

/** The call is the whole route. */
const matches = (call: string[], route: string[]): boolean => {
    if (route[route.length - 1]?.startsWith('*')) {
        return call.length >= route.length - 1
            && route.slice(0, -1).every((segment, index) => segmentMatches(call[index], segment));
    }
    return call.length === route.length && call.every((part, index) => segmentMatches(part, route[index]));
};

/** A base (`api.fsBase('photos')`) is the beginning of a route at least. */
const isBase = (call: string[]): boolean =>
    backendRoutes.some((route) =>
        call.length < route.length && call.every((part, index) => segmentMatches(part, route[index])),
    );

describe('frontend API paths against the backend routes', () => {
    const { calls, unchecked } = collect();

    it('reads both sides (parser health)', () => {
        // A parser that silently finds nothing would make the next test pass on nothing.
        expect(backendRoutes.length).toBeGreaterThan(200);
        expect(calls.length).toBeGreaterThan(100);
    });

    it('tells a wrong path from a route that takes a parameter there', () => {
        const known = (path: string) => backendRoutes.some((route) => matches(path.split('/').filter(Boolean), route));
        // The settings screen's old reload: `metadata` is not a file name.
        expect(known('/api/fs/files/1/metadata')).toBe(false);
        expect(known('/api/fs/metadata/1')).toBe(true);
        expect(known('/api/fs/files/${uuid}/thumbnail')).toBe(true);
        // The workers' routes are not the browser's.
        expect(known('/api/fs/tasks/claim')).toBe(false);
        expect(known('/api/v1/public/branding/favicon.ico')).toBe(true);
    });

    it('calls only routes the backend has', () => {
        const unknown = calls
            .filter((call) => {
                const segments = call.path.split('/').filter(Boolean);
                return call.base ? !isBase(segments) : !backendRoutes.some((route) => matches(segments, route));
            })
            .map((call) => `${call.file}: ${call.path}`);
        expect(unknown).toEqual([]);
    });

    it('keeps the calls it cannot read few', () => {
        // Calls whose path is not a literal are not checked. Raise this only
        // with a reason; better, make the call a literal.
        expect(unchecked).toEqual(UNCHECKED_CALLS);
    });
});

/** The files whose calls build their path from something other than a literal, one entry per call. */
const UNCHECKED_CALLS: string[] = [];
