import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { COMPACT_QUERY, NARROW_QUERY } from '../viewport';

const sourceDir = fileURLToPath(new URL('../..', import.meta.url));
const stylesheets = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : stylesheets(path);
    return name.endsWith('.css') ? [path] : [];
});

describe('the widths the chat changes at', () => {
    it('are the ones the stylesheets\' media queries say', () => {
        // CSS cannot read a variable inside `@media`, so the numbers exist twice; this holds the copies together.
        const queries = stylesheets(sourceDir).flatMap((path) => [...readFileSync(path, 'utf8').matchAll(/@media\s+([^{]+)\{/g)].map((match) => ({ path, query: match[1].trim() })));
        expect(queries.length).toBeGreaterThan(5);
        for (const { path, query } of queries) {
            if (!/768px|480px/.test(query)) continue;
            expect([NARROW_QUERY, COMPACT_QUERY], `${path}: ${query}`).toContain(query);
        }
    });
});
