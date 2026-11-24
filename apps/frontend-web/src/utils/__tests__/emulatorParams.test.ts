import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { ROM_SYSTEMS } from '../fileUtils';

/**
 * public/emulator-params.js decides what emulator.html hands EmulatorJS
 * (security-review-2026-10-06.md SR-1). It is a plain script, so it runs here
 * in a context of its own with only what a browser gives it.
 */

const ORIGIN = 'https://rag.example';

type Resolved = { romUrl: string; system: string; coreOverride: string | null } | null;

const script = readFileSync(
    fileURLToPath(new URL('../../../public/emulator-params.js', import.meta.url)),
    'utf8'
);
const page = readFileSync(fileURLToPath(new URL('../../../public/emulator.html', import.meta.url)), 'utf8');

const sandbox: {
    window: {
        resolveEmulatorParams?: (search: string, origin: string) => Resolved;
        resolveContentUrl?: (url: string | null, origin: string) => string | null;
    };
} = {
    window: {},
};
runInNewContext(script, { ...sandbox, URL, URLSearchParams });
const resolve = (rom: string, system: string): Resolved =>
    sandbox.window.resolveEmulatorParams!(
        `?rom=${encodeURIComponent(rom)}&system=${encodeURIComponent(system)}`,
        ORIGIN
    );

const ROM = '/api/fs/files/0b3c7d1e-0000-4000-8000-000000000000/Game%20One.nes';

describe('emulator.html query check', () => {
    it('starts every core the app opens a ROM with', () => {
        const systems = new Set([...Object.values(ROM_SYSTEMS), 'mame2003_plus']);
        for (const system of systems) {
            expect(resolve(ROM, system), system).not.toBeNull();
        }
    });

    it('maps the EmulatorJS system names to their core', () => {
        expect(resolve(ROM, 'nes')).toEqual({ romUrl: ROM, system: 'fceumm', coreOverride: null });
        expect(resolve(ROM, 'fbneo')).toEqual({ romUrl: ROM, system: 'arcade', coreOverride: 'fbneo' });
    });

    it('refuses a system that would climb out of the cores folder', () => {
        for (const system of ['../../api/v1/public/shares/x/content#', '../x', 'fceumm/../../x', 'unknown']) {
            expect(resolve(ROM, system), system).toBeNull();
        }
    });

    it('refuses names that only exist on Object.prototype', () => {
        for (const system of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
            expect(resolve(ROM, system), system).toBeNull();
        }
    });

    it('refuses a missing value', () => {
        expect(sandbox.window.resolveEmulatorParams!('?system=nes', ORIGIN)).toBeNull();
        expect(sandbox.window.resolveEmulatorParams!(`?rom=${encodeURIComponent(ROM)}`, ORIGIN)).toBeNull();
    });

    it('accepts a share link content URL', () => {
        const share = '/api/v1/public/shares/tok123/content?uuid=0b3c7d1e';
        expect(resolve(share, 'gambatte')?.romUrl).toBe(share);
    });

    it('refuses a ROM from another origin or outside the content routes', () => {
        for (const rom of [
            'https://evil.example/api/fs/files/x/a.nes',
            '//evil.example/api/fs/files/x/a.nes',
            'javascript:alert(1)',
            '/pages/slug',
            '/emulatorjs/data/loader.js',
            '/api/fs/files/../../pages/slug',
            '/api/fs/files/%2e%2e/%2e%2e/pages/slug',
        ]) {
            expect(resolve(rom, 'fceumm'), rom).toBeNull();
        }
    });

    it('hands EmulatorJS the parsed path, not the raw value', () => {
        expect(resolve(`${ROM}#frag`, 'fceumm')?.romUrl).toBe(ROM);
        expect(resolve(`${ORIGIN}${ROM}`, 'fceumm')?.romUrl).toBe(ROM);
    });

    it('is what emulator.html reads the query through', () => {
        const paramsScript = page.indexOf('<script src="/emulator-params.js"></script>');
        const inline = page.indexOf('<script>');
        expect(paramsScript).toBeGreaterThan(-1);
        expect(paramsScript).toBeLessThan(inline);
        expect(page).toContain('window.resolveEmulatorParams(window.location.search');
        expect(page).not.toMatch(/params\.get\(/);
    });
});

describe('v86.html disk image check', () => {
    const v86 = readFileSync(fileURLToPath(new URL('../../../public/v86.html', import.meta.url)), 'utf8');

    it('takes only the app content routes of its own origin', () => {
        const check = sandbox.window.resolveContentUrl!;
        expect(check(`${ORIGIN}${ROM}`, ORIGIN)).toBe(ROM);
        expect(check('/api/v1/public/shares/tok/files/x.img', ORIGIN)).toBe('/api/v1/public/shares/tok/files/x.img');
        for (const url of ['https://evil.example/disk.img', '//evil.example/disk.img', '/lib/v86/x.img', '/api/fs/files/../../x', null, '']) {
            expect(check(url, ORIGIN), String(url)).toBeNull();
        }
    });

    it('runs the check before its own script', () => {
        const check = v86.indexOf('<script src="/emulator-params.js"></script>');
        expect(check).toBeGreaterThan(-1);
        expect(v86.indexOf('resolveContentUrl(params.get(\'url\')')).toBeGreaterThan(check);
    });
});
