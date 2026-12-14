import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, URL as NodeURL } from 'node:url';

/**
 * RAG-System's backend source, for the tests that hold a number, a list or a
 * route of this app to the one the server has: `path` is under
 * `apps/backend-rs` (`src/api/files/crud.rs`, `core/src/media_types.rs`). The
 * backend is several crates, and a file moves between them; a test that reads
 * one fails by naming the path, not by finding nothing to compare and passing.
 *
 * Only RAG-System's Rust is read here. The AI-Router is another repository's
 * (its screens' tests read it through their own `routerSource`), and a test
 * that holds this app to a file of the router's would not run beside RAG-System
 * alone.
 *
 * Where the sources are is decided here and nowhere else: `apps/backend-rs`
 * beside the app, which is RAG-System's workspace before and after the
 * AI-Router left it; `RAG_BACKEND_SOURCE_DIR` names another directory.
 *
 * Not a test file: the tests import it.
 */

const backendDir = (process.env.RAG_BACKEND_SOURCE_DIR ?? fileURLToPath(new NodeURL('../../../backend-rs/', import.meta.url))).replace(/\/?$/, '/');

export const backendSource = (path: string): string => {
    let text: string;
    try {
        text = readFileSync(`${backendDir}${path}`, 'utf8');
    } catch {
        throw new Error(`${backendDir}${path} is not there: it has moved, and the test that reads it has to follow`);
    }
    if (!text.trim()) throw new Error(`${backendDir}${path} is empty`);
    return text;
};

/** A file of the backend's tests as bytes (`core/tests/fixtures/webm/opus-only.webm`): for a test that reads the same file the server's does. */
export const backendBytes = (path: string): Uint8Array => {
    try {
        return new Uint8Array(readFileSync(`${backendDir}${path}`));
    } catch {
        throw new Error(`${backendDir}${path} is not there: it has moved, and the test that reads it has to follow`);
    }
};

/** Every `.rs` file under a directory of the backend (`src`), joined: for a test that looks for a line anywhere in it. */
export const backendSources = (dir: string): string => {
    const walk = (current: string): string[] =>
        readdirSync(current).flatMap((name) => {
            const path = join(current, name);
            return statSync(path).isDirectory() ? walk(path) : path.endsWith('.rs') ? [path] : [];
        });
    const root = join(backendDir, dir);
    const files = walk(root);
    if (files.length === 0) throw new Error(`${root} has no Rust source: it has moved, and the test that reads it has to follow`);
    return files.map((path) => readFileSync(path, 'utf8')).join('\n');
};
