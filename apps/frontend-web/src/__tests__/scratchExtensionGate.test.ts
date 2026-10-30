import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

/**
 * public/libs/scratch/extension-gate.js keeps the Scratch editor (same origin,
 * no CSP) from starting a worker that imports a script a project file names.
 */

type Gate = {
    gateScratchExtensions: (vm: { extensionManager: { loadExtensionURL: (id: string) => Promise<void> } }) => unknown;
};
const root: Partial<Gate> = {};
runInNewContext(
    readFileSync(fileURLToPath(new URL('../../public/libs/scratch/extension-gate.js', import.meta.url)), 'utf8'),
    { window: root }
);
const html = readFileSync(fileURLToPath(new URL('../../public/libs/scratch/editor.html', import.meta.url)), 'utf8');

describe('scratch extension gate', () => {
    it('loads the built-in extensions and refuses any other id', async () => {
        const load = vi.fn<(id: string) => Promise<void>>(() => Promise.resolve());
        const vm = { extensionManager: { loadExtensionURL: load } };
        root.gateScratchExtensions!(vm);
        await vm.extensionManager.loadExtensionURL('pen');
        expect(load).toHaveBeenCalledTimes(1);
        for (const id of ['https://other.example/x.js', '//other.example/x.js', 'data:text/javascript,1', '/api/fs/files/x', 'extra', '']) {
            await expect(vm.extensionManager.loadExtensionURL(id), id).rejects.toThrow();
        }
        expect(load).toHaveBeenCalledTimes(1);
    });

    it('is applied by the editor page before any project loads', () => {
        const gate = html.indexOf('extension-gate.js');
        const apply = html.indexOf('window.gateScratchExtensions(');
        const loads = html.indexOf('vm.loadProject');
        expect(gate).toBeGreaterThan(0);
        expect(apply).toBeGreaterThan(gate);
        expect(apply).toBeLessThan(loads);
    });
});
