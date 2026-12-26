import { afterEach, describe, expect, it } from 'vitest';
import { parseIni } from '../folderData/slide';

// project-review-fixes-2026-12-26.md: the section and key names come from the file,
// and the reader runs in the app's own page.

const PROBE = 'slideIniProbe';

afterEach(() => {
    for (const shared of [Object.prototype, Object, Function.prototype]) Reflect.deleteProperty(shared, PROBE);
});

describe('parseIni of the slide readers', () => {
    it.each(['__proto__', 'constructor', 'toString', 'hasOwnProperty'])('keeps a section named %s to itself', (name) => {
        const ini = parseIni(`[${name}]\n${PROBE}=1\n`);
        expect(({} as Record<string, unknown>)[PROBE]).toBeUndefined();
        expect((Object as unknown as Record<string, unknown>)[PROBE]).toBeUndefined();
        expect((() => 0) as unknown as Record<string, unknown>).not.toHaveProperty(PROBE);
        expect(ini[name][PROBE]).toBe('1');
    });

    it('keeps a key named __proto__ as text', () => {
        const ini = parseIni('[A]\n__proto__=x\nb=2\n');
        expect(ini.A.__proto__).toBe('x');
        expect(ini.A.b).toBe('2');
    });

    it('reads sections, keys outside one, comments and a byte order mark', () => {
        const ini = parseIni(`${String.fromCharCode(0xfeff)}top=0\n; note\n[Virtual Microscope Specimen]\nNoLayers = 1\n[A]\nk=v=w\n`);
        expect(ini[''].top).toBe('0');
        expect(ini['Virtual Microscope Specimen'].NoLayers).toBe('1');
        expect(ini.A.k).toBe('v=w');
        expect(ini.Missing).toBeUndefined();
    });
});
