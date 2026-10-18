import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// architecture-review-stage-hooks-2026-10-18.md: the renderer, its resize,
// the loop, a lost context and the clean-up are made in one place. A viewer
// that builds its own WebGLRenderer brings back the window resize, the
// uncapped pixel ratio and the forgotten context the host replaced.
const src = fileURLToPath(new URL('../../../../../', import.meta.url));

const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) return name === '__tests__' || name === 'node_modules' ? [] : walk(path);
        return /\.(ts|tsx)$/.test(name) ? [path] : [];
    });

describe('three.js viewers', () => {
    it('make their renderer through createThreeHost only', () => {
        const owners = walk(src)
            .filter((path) => /\bWebGLRenderer\s*\(/.test(readFileSync(path, 'utf8')))
            .map((path) => relative(src, path));
        expect(owners).toEqual(['components/FileExplorer/Viewers/Common/threeHost.ts']);
    });
});
