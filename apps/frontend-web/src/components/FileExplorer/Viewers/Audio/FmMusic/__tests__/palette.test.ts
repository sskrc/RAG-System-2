import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FM_PALETTE, PALETTE_GROUPS, groupInk } from '../palette';
import { PMD_CHANNELS } from '../pmdView';
import { STAGE } from '../../../Common/viewerPalette';

const HERE = fileURLToPath(new URL('..', import.meta.url));

describe('the display\'s palette', () => {
    it('has an ink for every kind of channel a view lists, each its own', () => {
        const groups = new Set(PMD_CHANNELS.map((spec) => spec.group));
        for (const group of groups) expect(PALETTE_GROUPS).toContain(group);
        const lit = PALETTE_GROUPS.map((group) => groupInk(group).on);
        expect(new Set(lit).size).toBe(lit.length);
        for (const group of PALETTE_GROUPS) {
            const ink = groupInk(group);
            expect(ink.on).not.toBe(ink.off);
            expect(ink.peak).not.toBe(ink.on);
        }
    });

    it('sits on the fixed stage ground the viewer\'s other canvases sit on, not on a ground of its own', () => {
        expect(FM_PALETTE.ground).toBe(STAGE.ground);
        expect(FM_PALETTE.text).toBe(STAGE.ink);
    });

    it('is the only file of the viewer that writes a colour: the drawing and the components name palette entries and tokens', () => {
        const COLOR = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(/;
        const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
        const offenders = readdirSync(HERE)
            .filter((name) => /\.(tsx?|css)$/.test(name) && name !== 'palette.ts')
            .filter((name) => COLOR.test(strip(readFileSync(join(HERE, name), 'utf8'))));
        expect(offenders).toEqual([]);
    });

    it('does not tie the display to a theme: no data-theme in the viewer', () => {
        const offenders = readdirSync(HERE).filter((name) => /\.(tsx?|css)$/.test(name)).filter((name) => /data-theme/.test(readFileSync(join(HERE, name), 'utf8')));
        expect(offenders).toEqual([]);
    });
});
