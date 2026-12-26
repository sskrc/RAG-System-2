import { afterEach, describe, expect, it, vi } from 'vitest';
import { DefaultLoadingManager, FileLoader } from 'three';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assetLoadingManager } from '../assetLoadingManager';

afterEach(() => vi.unstubAllGlobals());

describe('assetLoadingManager', () => {
    it('stops what is being read when the viewer closes, and starts nothing after it', async () => {
        const asked: Request[] = [];
        vi.stubGlobal('fetch', (request: Request) => new Promise((_, reject) => {
            asked.push(request);
            request.signal.addEventListener('abort', () => reject(request.signal.reason));
        }));
        const controller = new AbortController();
        const manager = assetLoadingManager(controller.signal, (requested) => `http://localhost/${requested}`);
        const failed = new Promise((resolve) => {
            new FileLoader(manager).load('model.bin', () => resolve('loaded'), undefined, resolve);
        });
        expect(asked.map((request) => request.url)).toEqual(['http://localhost/model.bin']);
        expect(asked[0].signal.aborted).toBe(false);

        controller.abort();
        expect(asked[0].signal.aborted).toBe(true);
        expect(await failed).not.toBe('loaded');

        expect(() => new FileLoader(manager).load('next.bin', () => undefined)).toThrow();
        expect(asked).toHaveLength(1);
    });

    it('leaves the manager the other loaders share alone', () => {
        assetLoadingManager(new AbortController().signal, () => 'changed');
        expect(DefaultLoadingManager.resolveURL('as-written.png')).toBe('as-written.png');
    });

    it('is what every viewer sets a URL modifier through', () => {
        const src = fileURLToPath(new URL('../../../../../', import.meta.url));
        const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
            const path = join(dir, name);
            if (statSync(path).isDirectory()) return name === '__tests__' ? [] : walk(path);
            return /\.(ts|tsx)$/.test(name) ? [path] : [];
        });
        const owners = walk(join(src, 'components'))
            .filter((path) => /\.setURLModifier\(/.test(readFileSync(path, 'utf8')))
            .map((path) => relative(src, path))
            .sort();
        expect(owners).toEqual([
            'components/FileExplorer/Viewers/Common/assetLoadingManager.ts',
            // Its own manager too; it lets nothing be read at all.
            'components/FileExplorer/Viewers/Specialized/dcc/lightwave.ts',
        ]);
    });
});
