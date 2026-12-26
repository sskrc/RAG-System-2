import { apiFetchOptional } from '../../../../../lib/api';
import { describeOif, parseIni } from './oib';
import { decodeTiffPlane } from './tiff';
import { MicroscopyError, type MicroFile } from './types';
import { decodeText } from './xml';

// Olympus FluoView .oif: the same settings text as inside an .oib, but the
// planes are loose TIFFs in the folder `<name>.oif.files` beside it
// (`s_C001Z001T001.tif`: only the axes longer than one appear in the name).
// The sizes come from the axis sections of the settings.

const MAX_PLANE_FILE = 512 * 1024 * 1024;

const pad = (n: number) => String(n + 1).padStart(3, '0');

/** The names a plane may have, most likely first. */
function planeNames(c: number, z: number, t: number, sizeZ: number, sizeT: number): string[] {
    const withZ = `s_C${pad(c)}Z${pad(z)}`;
    const forms = [
        `${withZ}T${pad(t)}`,
        withZ,
        `s_C${pad(c)}T${pad(t)}`,
        `s_C${pad(c)}`,
    ];
    // the form that matches the sizes first
    const best = `s_C${pad(c)}${sizeZ > 1 ? `Z${pad(z)}` : ''}${sizeT > 1 ? `T${pad(t)}` : ''}`;
    return [best, ...forms.filter((f) => f !== best)].map((n) => `${n}.tif`);
}

export async function openOif(bytes: Uint8Array, filename: string, siblingUrl: (relativePath: string) => string, signal?: AbortSignal): Promise<MicroFile> {
    const text = decodeText(bytes);
    const oif = parseIni(text);
    if (!oif.has('Version Info') && ![...oif.keys()].some((k) => /^Axis \d+ Parameters Common$/.test(k))) {
        throw new MicroscopyError('NOT_FORMAT', 'not an Olympus .oif settings file');
    }
    const get = (section: string, key: string) => oif.get(section)?.get(key) ?? '';
    const sizes: Record<string, number> = {};
    for (const section of oif.keys()) {
        if (!/^Axis \d+ Parameters Common$/.test(section)) continue;
        const code = get(section, 'AxisCode');
        const max = Number(get(section, 'MaxSize').replace(/,/g, ''));
        if (code && max > 0) sizes[code] = max;
    }
    const sizeC = sizes.C ?? 1, sizeZ = sizes.Z ?? 1, sizeT = sizes.T ?? 1;
    const folder = `${filename}.files`;
    const fetchTiff = async (name: string) => {
        const res = await apiFetchOptional(siblingUrl(`${folder}/${name}`), { signal });
        if (!res || !res.ok) return null;
        if (Number(res.headers.get('content-length')) > MAX_PLANE_FILE) throw new MicroscopyError('TOO_LARGE', name);
        return new Uint8Array(await res.arrayBuffer());
    };
    const planeBytes = async (c: number, z: number, t: number) => {
        for (const name of planeNames(c, z, t, sizeZ, sizeT)) {
            const got = await fetchTiff(name);
            if (got) return got;
        }
        throw new MicroscopyError('TRUNCATED', `${folder}/${planeNames(c, z, t, sizeZ, sizeT)[0]} is not beside the .oif file`);
    };

    const first = decodeTiffPlane(await planeBytes(0, 0, 0));
    const { channels, rows } = describeOif(oif, sizeC);
    const add = (label: string, value: string) => { if (value) rows.push([label, value]); };
    add('Version', get('Version Info', 'FileVersion'));
    add('System', [get('Version Info', 'SystemName'), get('Version Info', 'SystemVersion')].filter(Boolean).join(' '));
    add('Valid bits', get('Reference Image Parameter', 'ValidBitCounts'));
    return {
        format: 'Olympus FluoView OIF',
        info: [],
        series: [{
            name: filename.replace(/\.oif$/i, ''),
            width: first.width,
            height: first.height,
            sizeC, sizeZ, sizeT, channels,
            bits: first.data.BYTES_PER_ELEMENT * 8,
            zLabel: 'z',
            info: rows,
            plane: async (c, z, t) => (c === 0 && z === 0 && t === 0 ? first : decodeTiffPlane(await planeBytes(c, z, t))),
        }],
    };
}
