import { parseCfb, type CfbFile } from '../cfb/cfbReader';
import { tintForWavelength, CHANNEL_TINTS } from './palette';
import { decodeTiffPlane } from './tiff';
import { MicroscopyError, type InfoRows, type MicroChannel, type MicroFile } from './types';
import { decodeText } from './xml';

// Olympus FluoView .oib: a compound file. `OibInfo.txt` maps the stream names
// (Stream00001) to the file names they stood for (Storage00001/s_C001Z001.tif);
// the main stream is the .oif settings text. Each plane is a TIFF.

type Ini = Map<string, Map<string, string>>;

export function parseIni(text: string): Ini {
    const ini: Ini = new Map();
    let cur = new Map<string, string>();
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith(';')) continue;
        if (line.startsWith('[') && line.endsWith(']')) {
            cur = new Map();
            ini.set(line.slice(1, -1), cur);
            continue;
        }
        const eq = line.indexOf('=');
        if (eq > 0) cur.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1'));
    }
    return ini;
}

/** The channels (dye and emission colour) and the acquisition facts of an .oif settings text. */
export function describeOif(oif: Ini, sizeC: number): { channels: MicroChannel[]; rows: InfoRows; get: (section: string, key: string) => string } {
    const get = (section: string, key: string) => oif.get(section)?.get(key) ?? '';
    const channels = Array.from({ length: sizeC }, (_, c) => {
        const section = `Channel ${c + 1} Parameters`;
        const name = get(section, 'DyeName') || get(section, 'CH Name') || `C${c + 1}`;
        const nm = Number(get(section, 'EmissionWavelength'));
        return { name, color: nm > 0 ? tintForWavelength(nm) : sizeC === 1 ? null : CHANNEL_TINTS[c % CHANNEL_TINTS.length] };
    });
    const rows: InfoRows = [];
    const add = (label: string, value: string) => { if (value) rows.push([label, value]); };
    add('Objective', get('Acquisition Parameters Common', 'ObjectiveLens Name'));
    add('Magnification', get('Acquisition Parameters Common', 'Magnification'));
    add('Observation mode', get('Acquisition Parameters Common', 'Observation Mode'));
    add('Captured', get('Acquisition Parameters Common', 'ImageCaputreDate'));
    for (const section of oif.keys()) {
        const m = /^Axis (\d+) Parameters Common$/.exec(section);
        if (!m) continue;
        const code = get(section, 'AxisCode');
        const max = get(section, 'MaxSize');
        if ((code === 'X' || code === 'Y') && max) add(`Field ${code}`, `${max} px, ${get(section, 'StartPosition')} to ${get(section, 'EndPosition')} ${get(section, 'UnitName')}`);
    }
    return { channels, rows, get };
}

const PLANE_NAME = /s_C(\d+)(?:Z(\d+))?(?:T(\d+))?\.tif$/i;

export function openOib(bytes: Uint8Array): MicroFile {
    const cfb: CfbFile = parseCfb(bytes);
    const infoEntry = cfb.find('OibInfo.txt');
    if (!infoEntry) throw new MicroscopyError('NOT_FORMAT', 'no OibInfo.txt');
    const info = parseIni(decodeText(cfb.read(infoEntry)));
    const save = info.get('OibSaveInfo') ?? new Map();

    // plane (c,z,t) -> compound file path
    const planes = new Map<string, string>();
    let sizeC = 1, sizeZ = 1, sizeT = 1;
    for (const [key, value] of save) {
        const m = PLANE_NAME.exec(value);
        if (!m || !/^Stream\d+$/.test(key)) continue;
        const c = Number(m[1]) - 1, z = Number(m[2] ?? 1) - 1, t = Number(m[3] ?? 1) - 1;
        planes.set(`${c}/${z}/${t}`, `${value.split('/')[0]}/${key}`);
        sizeC = Math.max(sizeC, c + 1);
        sizeZ = Math.max(sizeZ, z + 1);
        sizeT = Math.max(sizeT, t + 1);
    }
    if (planes.size === 0) throw new MicroscopyError('UNSUPPORTED', 'no image planes listed in OibInfo.txt');

    const main = save.get('MainFileName');
    const mainEntry = main ? cfb.find(main) ?? cfb.entries.find((e) => e.kind === 'stream' && e.name === main) ?? null : null;
    const oif: Ini = mainEntry ? parseIni(decodeText(cfb.read(mainEntry))) : new Map();

    const { channels, rows, get } = describeOif(oif, sizeC);
    const add = (label: string, value: string) => { if (value) rows.push([label, value]); };
    add('Version', save.get('Version') ?? '');
    add('Name', save.get('Name') ?? '');

    const first = decodeTiffPlane(cfb.read(cfb.find(planes.values().next().value as string)!));
    const bits = first.data.BYTES_PER_ELEMENT * 8;
    const validBits = get('Reference Image Parameter', 'ValidBitCounts');
    if (validBits) add('Valid bits', validBits);

    return {
        format: 'Olympus FluoView OIB',
        info: [],
        series: [{
            name: save.get('Name') ?? 'OIB',
            width: first.width,
            height: first.height,
            sizeC, sizeZ, sizeT, channels, bits,
            zLabel: 'z',
            info: rows,
            plane: async (c, z, t) => {
                const path = planes.get(`${c}/${z}/${t}`);
                const entry = path ? cfb.find(path) : null;
                if (!entry) throw new MicroscopyError('TRUNCATED', `plane ${c}/${z}/${t} is not in the file`);
                return decodeTiffPlane(cfb.read(entry));
            },
        }],
    };
}
