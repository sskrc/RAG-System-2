import { describe, expect, it } from 'vitest';
import {
    type ConverterLike,
    type StackLayerLike,
    DEFAULT_HIDDEN_ROLES,
    canRenderBoard,
    closeOutlineLayer,
    closeOutlineLoops,
    colorSilkscreenRole,
    isEncryptedColorLayer,
    isIgnoredEntry,
    isRenderable,
    layerRoleKey,
    looksLikeExcellon,
    looksLikeGerberText,
    needsExcellonSniff,
    overlayTransform,
    parseOutlinePath,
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

/**
 * The board outline of Piano.zip (EasyEDA Pro v3.2), as gerber-plotter hands
 * it back: the edge in seven loose pieces with gaps up to 0.0125 mm and one
 * line that runs 0.178 mm past the arc after it, plus two cutouts that are
 * already closed. 1000x mm.
 */
const PIANO_OUTLINE_D = 'M 59500.47 62915.8 90603.55 41683.08 A 20429.6030539 20429.6030539 0 0 0 99811.54 27449.17 L 99822 26162 99821.64 1908.51 A 1905.0000059 1905.0000059 0 0 0 97916.8 0 M 0 38000.94 0 54736.9 M 1905 0 98094.8 0 M 0 37999.92 0 1905 M -0.03 1904.97 A 1905.0000059 1905.0000059 0 0 1 1908.48 0.13 M 59509.18 62907.42 A 42115.2789688 42115.2789688 0 0 1 1222.12 57832.4 M 1222.81 57826.58 A 5004.840113 5004.840113 0 0 1 -0.76 54749.42 M 18266.01 45150.87 18266.01 42737.9 A 4999.99 4999.99 0 0 0 13266.02 37737.91 4999.99 4999.99 0 0 0 8266.03 42737.9 L 8266 45150.87 18266.01 45150.87 M 18265.98 49595.87 18265.98 47118.32 8372.75 47118.32 8266.03 47225.05 8266.03 49595.87 A 4999.99 4999.99 0 0 0 13266.02 54595.86 4999.97 4999.97 0 0 0 18265.98 49595.87';

/** A d's subpaths, each as the list of points it passes through. */
const loopsOf = (d: string) => (parseOutlinePath(d) ?? []).map((p) => [p.start, ...p.segs.map((s) => s.to)]);

describe('parseOutlinePath', () => {
    it('reads the implicit repeats after M and A', () => {
        const paths = parseOutlinePath('M 0 0 10 0 A 5 5 0 0 1 20 0 5 5 0 0 1 30 0')!;
        expect(paths).toHaveLength(1);
        expect(paths[0].segs.map((s) => s.kind)).toEqual(['L', 'A', 'A']);
        expect(paths[0].segs[2].to).toEqual([30, 0]);
    });

    it('gives up on commands gerber-to-svg does not write', () => {
        expect(parseOutlinePath('M 0 0 l 10 0')).toBeNull();
        expect(parseOutlinePath('M 0 0 C 1 1 2 2 3 3')).toBeNull();
    });
});

describe('closeOutlineLoops', () => {
    it('joins the Piano edge into one loop and keeps both cutouts', () => {
        const d = closeOutlineLoops(PIANO_OUTLINE_D, 300)!;
        expect(d).not.toBeNull();
        const loops = loopsOf(d);
        expect(loops).toHaveLength(3);
        expect(d.match(/Z/g)).toHaveLength(3);
        // Every loop ends where it began (Z draws the last hair of a gap).
        for (const pts of loops) {
            const [a, b] = [pts[0], pts[pts.length - 1]];
            expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeLessThanOrEqual(300);
        }
        // The edge loop goes all the way round the board.
        const edge = loops.find((pts) => pts.length > 10)!;
        const xs = edge.map((p) => p[0]);
        const ys = edge.map((p) => p[1]);
        expect(Math.min(...xs)).toBeLessThan(1);
        expect(Math.max(...xs)).toBeGreaterThan(99800);
        expect(Math.min(...ys)).toBeLessThan(1);
        expect(Math.max(...ys)).toBeGreaterThan(62900);
        // The 0.151 mm chamfer on the lower cutout is shorter than the
        // overshoot that had to be bridged, and must survive.
        expect(d).toContain('8372.75 47118.32 L 8266.03 47225.05');
    });

    it('leaves an outline that already closes alone', () => {
        expect(closeOutlineLoops('M 0 0 10 0 10 10 0 10 0 0 M 2 2 4 2 4 4 2 2', 300)).toBeNull();
    });

    it('turns a piece round, arcs included, to fit it in', () => {
        // Top edge drawn right to left as an arc, the rest left to right.
        const d = closeOutlineLoops('M 0 0 100 0 100 100 M 0 100 A 50 50 0 0 1 100 100 M 0 0 0 100', 1)!;
        expect(d).not.toBeNull();
        expect(loopsOf(d)).toHaveLength(1);
        // Walked from (100,100) back to (0,100), the arc turns the other way.
        expect(d).toContain('A 50 50 0 0 0 0 100');
    });

    it('drops a piece that never closes, rather than letting the clip close it', () => {
        // A stroke inside the board, such as a dimension line.
        const d = closeOutlineLoops('M 0 0 100 0 100 100 M 100 100 0 100 0 0 M 50 50 60 60', 1)!;
        expect(loopsOf(d)).toHaveLength(1);
        expect(d).not.toContain('50 50');
    });

    it('gives up when the edge itself will not close, rather than keep only a cutout', () => {
        // A 100 x 100 edge with a 5-unit gap (tolerance 1) and a closed cutout inside it.
        const d = 'M 0 0 100 0 100 100 0 100 0 5 M 40 40 60 40 60 60 40 40';
        expect(closeOutlineLoops(d, 1)).toBeNull();
    });

    it('returns null when nothing can be closed', () => {
        expect(closeOutlineLoops('M 0 0 10 0 M 50 0 60 0', 1)).toBeNull();
    });
});

describe('closeOutlineLayer', () => {
    it('replaces the paths and keeps the other elements', () => {
        const layer = closeOutlineLayer(converter({
            layer: ['<use xlink:href="#p"/>', `<path d="${PIANO_OUTLINE_D}" fill="none" stroke-width="254"/>`],
        }))!;
        expect(layer).toHaveLength(2);
        expect(layer[0]).toBe('<use xlink:href="#p"/>');
        expect(layer[1]).toMatch(/^<path d="M [^"]+ Z" fill="none"\/>$/);
    });

    it('measures the gap in the layer\'s own unit', () => {
        // Two halves of a 1 x 1 in square, 0.2 mm (7.87 thou) apart at one
        // corner: joined in an inch file, and the same numbers in a mm file
        // are 0.00787 mm - joined too. A 0.5 mm gap in inches is not.
        const halves = (gap: number) => `<path d="M 0 0 1000 0 1000 1000 M 1000 ${1000 + gap} 0 1000 0 0"/>`;
        expect(closeOutlineLayer(converter({ units: 'in', layer: [halves(7.87)] }))).not.toBeNull();
        expect(closeOutlineLayer(converter({ units: 'in', layer: [halves(19.7)] }))).toBeNull();
        expect(closeOutlineLayer(converter({ units: 'mm', layer: [halves(299)] }))).not.toBeNull();
        expect(closeOutlineLayer(converter({ units: 'mm', layer: [halves(301)] }))).toBeNull();
    });

    it('does nothing for a layer that plotted nothing', () => {
        expect(closeOutlineLayer(converter({ units: '', layer: [] }))).toBeNull();
    });
});
