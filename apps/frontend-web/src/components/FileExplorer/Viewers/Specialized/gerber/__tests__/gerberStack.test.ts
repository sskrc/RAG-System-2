import { describe, expect, it } from 'vitest';
import {
    type ConverterLike,
    type StackLayerLike,
    DEFAULT_HIDDEN_ROLES,
    canRenderBoard,
    colorSilkscreenRole,
    isEncryptedColorLayer,
    isIgnoredEntry,
    isRenderable,
    layerRoleKey,
    looksLikeExcellon,
    looksLikeGerberText,
    needsExcellonSniff,
    overlayTransform,
    sortForOverlay,
    stepRepeatFits,
    unitScale,
} from '../gerberStack';

const converter = (over: Partial<ConverterLike> = {}): ConverterLike => ({
    units: 'mm',
    viewBox: [0, 0, 40000, 25000],
    layer: ['<path/>'],
    ...over,
});

describe('isIgnoredEntry', () => {
    it('drops the AppleDouble forks macOS zips beside every file', () => {
        // These keep the original extension, so a layer-type guess made from
        // the name alone calls them copper.
        expect(isIgnoredEntry('__MACOSX/._Gerber_TopLayer.GTL')).toBe(true);
        expect(isIgnoredEntry('board/__MACOSX/._Gerber_BottomLayer.GBL')).toBe(true);
        expect(isIgnoredEntry('gerber/._board-F_Cu.gbr')).toBe(true);
    });

    it('drops directory entries and desktop cruft', () => {
        expect(isIgnoredEntry('gerber/')).toBe(true);
        expect(isIgnoredEntry('.DS_Store')).toBe(true);
        expect(isIgnoredEntry('gerber/Thumbs.db')).toBe(true);
    });

    it('keeps real layers, including ones in a subdirectory', () => {
        expect(isIgnoredEntry('board-F_Cu.gbr')).toBe(false);
        expect(isIgnoredEntry('gerber/board-F_Cu.gbr')).toBe(false);
    });
});

describe('JLCPCB multi-colour silkscreen', () => {
    /**
     * These must never reach the parser. whats-that-gerber types them from
     * the name and gets it dangerously wrong - FCTS/FCBS come out as `drill`
     * (punched through the board) and FCBO as `outline` (which CLIPS it) -
     * and the ciphertext then throws out of gerber-parser's stream, where it
     * escapes the promise and hangs the load.
     */
    it('recognises the encrypted artwork layers', () => {
        expect(isEncryptedColorLayer('Fabrication_ColorfulTopSilkscreen.FCTS')).toBe(true);
        expect(isEncryptedColorLayer('Fabrication_ColorfulBottomSilkscreen.FCBS')).toBe(true);
        expect(isEncryptedColorLayer('Fabrication_ColorfulBoardOutlineLayer.FCBO')).toBe(true);
    });

    it('leaves FCBM alone, which is ordinary Gerber despite the prefix', () => {
        expect(isEncryptedColorLayer('Fabrication_ColorfulBoardOutlineMark.FCBM')).toBe(false);
        expect(isEncryptedColorLayer('Gerber_TopSilkscreenLayer.GTO')).toBe(false);
    });

    it('names the slot each one fills', () => {
        expect(colorSilkscreenRole('Fabrication_ColorfulTopSilkscreen.FCTS')).toBe('top');
        expect(colorSilkscreenRole('Fabrication_ColorfulBottomSilkscreen.FCBS')).toBe('bottom');
        expect(colorSilkscreenRole('Fabrication_ColorfulBoardOutlineLayer.FCBO')).toBe('outline');
        expect(colorSilkscreenRole('Gerber_TopLayer.GTL')).toBeNull();
    });
});

describe('looksLikeGerberText', () => {
    it('accepts RS-274X and Excellon', () => {
        expect(looksLikeGerberText('G04 Layer: DocumentLayer*\n%FSLAX46Y46*%\n%MOMM*%\n')).toBe(true);
        expect(looksLikeGerberText('M48\nMETRIC,TZ\nT1C0.800\n%\n')).toBe(true);
    });

    /**
     * `response.text()` decodes as UTF-8, so ciphertext arrives as a run of
     * U+FFFD. This is the backstop that keeps any binary - not just the
     * colour layers - out of the parser.
     */
    it('rejects binary decoded as UTF-8', () => {
        expect(looksLikeGerberText('\uFFFD'.repeat(400))).toBe(false);
        expect(looksLikeGerberText('G04 ok*\n' + '\uFFFD'.repeat(400))).toBe(false);
        expect(looksLikeGerberText('\u0000\u0001\u0002'.repeat(200))).toBe(false);
    });

    it('rejects an empty body', () => {
        expect(looksLikeGerberText('')).toBe(false);
    });
});

describe('looksLikeExcellon', () => {
    it('accepts an M48 drill file', () => {
        expect(looksLikeExcellon('M48\nMETRIC,TZ\nT1C0.800\n%\nG90\nX10.0Y10.0\nM30\n')).toBe(true);
    });

    it('accepts the header-less dialect', () => {
        // Unit-less integers and decimals are both Excellon coordinates.
        expect(looksLikeExcellon('T01\nX0039370Y0039370\nX0196850Y0039370\nM30\n')).toBe(true);
        expect(looksLikeExcellon('T01\nX3.9370Y3.9370\nX19.6850Y3.9370\nM30\n')).toBe(true);
        // A tool select on its own is not enough.
        expect(looksLikeExcellon('T01 is the 0.8mm bit we used.\n')).toBe(false);
    });

    it('rejects fab notes, which share the .txt extension', () => {
        // This is the whole reason the check exists: whats-that-gerber types
        // any .txt as a drill file, because Altium's Excellon output is one.
        expect(looksLikeExcellon('Fab notes\n=========\n1.6mm FR4, 1oz copper, HASL.\nPanelize 2x2.\n')).toBe(false);
        expect(looksLikeExcellon('Please build 10 boards. Contact X Y Z.\n')).toBe(false);
    });

    it('only asks about .txt', () => {
        expect(needsExcellonSniff('board.txt')).toBe(true);
        expect(needsExcellonSniff('board.TXT')).toBe(true);
        expect(needsExcellonSniff('board.drl')).toBe(false);
    });
});

describe('unitScale', () => {
    it('is the identity when the units already agree', () => {
        expect(unitScale('mm', 'mm')).toBe(1);
        expect(unitScale('in', 'in')).toBe(1);
    });

    it('converts between inches and millimetres', () => {
        expect(unitScale('mm', 'in')).toBe(25.4);
        expect(unitScale('in', 'mm')).toBeCloseTo(1 / 25.4, 12);
    });
});

describe('overlayTransform', () => {
    const board = [0, 0, 40000, 25000];

    it('needs nothing when a layer already spans the board', () => {
        expect(overlayTransform(converter(), 'mm', board)).toBe('');
    });

    /**
     * The check that matters. gerber-to-svg flips each layer about ITS OWN
     * box, so a layer smaller than the board comes out flipped about the
     * wrong axis; this is the offset that puts it back.
     */
    it('re-flips a layer that is smaller than the board', () => {
        const small = converter({ viewBox: [4000, 6000, 26000, 13000] });
        // boardFlip = 25000 + 0; layerFlip = 13000 + 12000 = 25000 -> equal.
        expect(overlayTransform(small, 'mm', board)).toBe('');

        const offset = converter({ viewBox: [4000, 6000, 26000, 12000] });
        // layerFlip = 12000 + 12000 = 24000, so the layer needs +1000.
        expect(overlayTransform(offset, 'mm', board)).toBe('translate(0 1000)');
    });

    /**
     * An inch drill file against millimetre copper - the Altium and Eagle
     * default, and what used to leave the holes in a 1/25.4 scale clump in
     * the corner of the board.
     */
    it('scales an inch layer onto a millimetre board and flips it there', () => {
        const drill = converter({ units: 'in', viewBox: [177.2, 255.9, 1003.9, 472.5] });
        const out = overlayTransform(drill, 'mm', board);
        expect(out).toMatch(/^translate\(0 -?[\d.]+\) scale\(25\.4\)$/);

        // The offset must be the board's flip constant minus the layer's own,
        // taken in board units: 25000 - 25.4 * (472.5 + 2 * 255.9).
        const expected = 25000 - 25.4 * (472.5 + 2 * 255.9);
        expect(Number(/translate\(0 ([-\d.]+)\)/.exec(out!)![1])).toBeCloseTo(expected, 6);
    });

    it('declines a layer that plotted nothing', () => {
        expect(overlayTransform(converter({ units: '', viewBox: [0, 0, 0, 0] }), 'mm', board)).toBeNull();
    });
});

describe('isRenderable', () => {
    /**
     * gerber-to-svg does not fail on a file it cannot read; it returns empty
     * units and a zero box. Folding that box into the board's extents drags
     * them to the origin, which shrinks a board laid out away from the origin
     * into one corner.
     */
    it('rejects a file that produced no image', () => {
        expect(isRenderable({ type: 'drill', side: 'all', converter: converter({ units: '', layer: [] }) })).toBe(false);
        expect(isRenderable({ type: 'drill', side: 'all', converter: converter({ layer: [] }) })).toBe(false);
        expect(isRenderable({ type: 'copper', side: 'top' })).toBe(false);
    });

    it('accepts a layer that drew something', () => {
        expect(isRenderable({ type: 'copper', side: 'top', converter: converter() })).toBe(true);
    });
});

describe('sortForOverlay', () => {
    const layer = (type: StackLayerLike['type'], side: StackLayerLike['side']): StackLayerLike =>
        ({ type, side, converter: converter() });

    it('puts the outline on top and the back of the board underneath', () => {
        const sorted = sortForOverlay([
            layer('outline', 'all'),
            layer('copper', 'top'),
            layer('silkscreen', 'top'),
            layer('copper', 'bottom'),
            layer('soldermask', 'top'),
        ]);
        expect(sorted.map((l) => `${l.type}.${l.side}`)).toEqual([
            'soldermask.top',
            'copper.bottom',
            'copper.top',
            'silkscreen.top',
            'outline.all',
        ]);
    });
});

describe('layerRoleKey', () => {
    it('keys a sided layer by type and side', () => {
        expect(layerRoleKey('copper', 'top')).toBe('copper.top');
        expect(layerRoleKey('silkscreen', 'bottom')).toBe('silkscreen.bottom');
        expect(layerRoleKey('copper', 'inner')).toBe('copper.inner');
    });

    it('keys the layers that have no side by type alone', () => {
        expect(layerRoleKey('outline', 'all')).toBe('outline');
        expect(layerRoleKey('drill', 'all')).toBe('drill');
    });

    it('falls back for a file it could not type', () => {
        expect(layerRoleKey(null, null)).toBe('unknown');
        expect(layerRoleKey(null, null, 'FlyingProbe.xyz')).toBe('unknown');
    });

    /**
     * whats-that-gerber returns null for EasyEDA Pro's annotation layers, so
     * four rows of the real UNO export all read "other" until the extension
     * is consulted.
     */
    it('names EasyEDA Pro annotation layers from the extension', () => {
        expect(layerRoleKey(null, null, 'Gerber_DocumentLayer.GDL')).toBe('document');
        expect(layerRoleKey(null, null, 'Gerber_DrillDrawingLayer.GDD')).toBe('drilldrawing');
        expect(layerRoleKey(null, null, 'Gerber_CustomLayer14.GCL')).toBe('custom');
    });

    it('starts the annotation layers hidden and the board layers shown', () => {
        for (const role of ['document', 'drilldrawing', 'custom']) {
            expect(DEFAULT_HIDDEN_ROLES.has(role)).toBe(true);
        }
        for (const role of ['copper.top', 'silkscreen.top', 'outline', 'drill']) {
            expect(DEFAULT_HIDDEN_ROLES.has(role)).toBe(false);
        }
    });
});

describe('canRenderBoard', () => {
    it('needs a solder mask, because that is what makes a board look like one', () => {
        expect(canRenderBoard([{ type: 'copper', side: 'top', converter: converter() }])).toBe(false);
        expect(canRenderBoard([
            { type: 'copper', side: 'top', converter: converter() },
            { type: 'soldermask', side: 'top', converter: converter() },
        ])).toBe(true);
    });

    it('does not count a solder mask that plotted nothing', () => {
        expect(canRenderBoard([
            { type: 'soldermask', side: 'top', converter: converter({ units: '', layer: [] }) },
        ])).toBe(false);
    });
});

describe('stepRepeatFits (PA-227)', () => {
    const layer = (sr: string) => [
        '%FSLAX24Y24*%', '%MOMM*%', '%ADD10C,0.5*%', sr, 'D10*', 'X0Y0D03*', '%SR*%', 'M02*',
    ].join('\n');

    it('lets an ordinary panel through', () => {
        expect(stepRepeatFits(layer('%SRX10Y10I20.0J20.0*%'))).toBe(true);
        expect(stepRepeatFits(layer(''))).toBe(true);
    });

    it('refuses a block that asks for billions of copies, before the parser sees it', () => {
        const started = Date.now();
        expect(stepRepeatFits(layer('%SRX99999Y99999I1.0J1.0*%'))).toBe(false);
        expect(Date.now() - started).toBeLessThan(50);
    });

    it('adds up the blocks of one layer', () => {
        const blocks = Array.from({ length: 3 }, () => `%SRX100Y100I1.0J1.0*%\nX0Y0D03*\n%SR*%`).join('\n');
        expect(stepRepeatFits(blocks)).toBe(false);
        expect(stepRepeatFits(blocks.split('\n').slice(0, 6).join('\n'))).toBe(true);
    });

    it('reads a count split by a line break, as the parser does', () => {
        // gerber-parser keeps only printable ASCII, so this is X99999.
        expect(stepRepeatFits('%SRX999\n99Y99\r\n999I1.0J1.0*%')).toBe(false);
    });

    it('refuses a count too large to be a number', () => {
        expect(stepRepeatFits(`%SRX${'9'.repeat(400)}Y1I1.0J1.0*%`)).toBe(false);
    });

    it('agrees with gerber-to-svg on what a block repeats', async () => {
        const { default: gerberToSvg } = await import('gerber-to-svg');
        const svg = await new Promise<string>((resolve, reject) => {
            gerberToSvg(layer('%SRX2Y3I2.0J2.0*%'), { id: 'sr' }, (err: Error | null, out: string) => (err ? reject(err) : resolve(out)));
        });
        // One <use> per copy of the block (the pad itself is one more <use>).
        expect(svg.match(/<use [^>]*_block-/g)).toHaveLength(6);
    });
});
