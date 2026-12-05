import { strFromU8, unzipSync } from 'fflate';
import type { InfoGroup, SliceModel } from './types';

// PrusaSlicer SL1 / SL1S: a zip of config.ini, thumbnails and one PNG per layer.

const KEEP = /\.(png|ini)$/i;
const LAYER = /(\d+)\.png$/i;

const parseIni = (text: string): [string, string][] =>
    text.split(/\r?\n/).flatMap((line): [string, string][] => {
        const m = /^\s*([^=#;]+?)\s*=\s*(.*?)\s*$/.exec(line);
        return m ? [[m[1], m[2]]] : [];
    });

export const parseSl1 = (b: Uint8Array): SliceModel => {
    const files = unzipSync(b, { filter: (f) => KEEP.test(f.name) && f.originalSize <= 64 * 1024 * 1024 });
    const names = Object.keys(files);
    const layers = names
        .filter((n) => !/^thumbnail\//i.test(n) && LAYER.test(n))
        .sort((a, c) => Number(LAYER.exec(a)?.[1]) - Number(LAYER.exec(c)?.[1]));
    if (!layers.length) throw new Error('the archive has no layer images');
    const ini = names.find((n) => /(^|\/)config\.ini$/i.test(n));
    const groups: InfoGroup[] = [];
    if (ini) groups.push({ title: 'config', rows: parseIni(strFromU8(files[ini])) });
    return {
        format: 'SL1',
        groups,
        layerCount: layers.length,
        layer: (i) => (layers[i] ? { kind: 'encoded', bytes: files[layers[i]], mime: 'image/png' } : null),
        previews: names.filter((n) => /^thumbnail\/.*\.png$/i.test(n)).map((n) => ({ name: n.replace(/^thumbnail\//i, ''), picture: { kind: 'encoded', bytes: files[n], mime: 'image/png' } })),
        notes: [],
    };
};
