import { attr, child, find, kids, parseXml, textOf, type XmlNode } from '../projectTimeline/xml';

// ASC CDL: Slope / Offset / Power per channel and one Saturation, written in
// <ColorCorrection> blocks (.cdl, .ccc) that may sit in a ColorDecisionList or
// a ColorCorrectionCollection, or stand alone.

export type Rgb = [number, number, number];

export interface CdlCorrection {
    id: string;
    descriptions: string[];
    slope: Rgb;
    offset: Rgb;
    power: Rgb;
    saturation: number;
}

export interface CdlFile {
    kind: string;
    corrections: CdlCorrection[];
}

const triple = (n: XmlNode | undefined, fallback: number): Rgb => {
    const v = textOf(n).split(/\s+/).map(Number.parseFloat);
    return [0, 1, 2].map((i) => (Number.isFinite(v[i]) ? v[i] : fallback)) as Rgb;
};

function correctionOf(cc: XmlNode): CdlCorrection {
    const sop = find(cc, 'SOPNode')[0];
    const sat = find(cc, 'SATNode')[0];
    const satValue = Number.parseFloat(textOf(child(sat, 'Saturation')));
    return {
        id: attr(cc, 'id') || attr(cc, 'Id') || '',
        descriptions: [...kids(cc, 'Description'), ...kids(sop, 'Description'), ...kids(sat, 'Description')].map(textOf).filter(Boolean),
        slope: triple(child(sop, 'Slope'), 1),
        offset: triple(child(sop, 'Offset'), 0),
        power: triple(child(sop, 'Power'), 1),
        saturation: Number.isFinite(satValue) ? satValue : 1,
    };
}

export function parseCdl(text: string): CdlFile {
    const root = parseXml(text);
    const ccs = root.name === 'ColorCorrection' ? [root] : find(root, 'ColorCorrection', false);
    return { kind: root.name, corrections: ccs.slice(0, 500).map(correctionOf) };
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** The CDL transfer: out = clamp(in * slope + offset) ^ power, then saturation around Rec.709 luma. */
export function applyCdl(c: CdlCorrection, input: Rgb): Rgb {
    const sop = input.map((v, i) => {
        const x = Math.max(0, v * c.slope[i] + c.offset[i]);
        return c.power[i] === 1 ? x : x ** c.power[i];
    });
    const luma = 0.2126 * sop[0] + 0.7152 * sop[1] + 0.0722 * sop[2];
    return sop.map((v) => clamp01(luma + c.saturation * (v - luma))) as Rgb;
}
