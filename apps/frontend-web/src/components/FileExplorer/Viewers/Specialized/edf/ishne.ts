/**
 * ISHNE Holter ECG (Badilini 1998): `ISHNE1.0`, a 2-byte header CRC, a 512-byte
 * fixed header, a variable-length text block, then 16-bit little-endian samples
 * of all leads interleaved. The header names where the data starts, the lead
 * count, one resolution per lead (nV per bit) and a single sampling rate.
 */

import type { EdfDateTime } from './edfParser';
import {
    badFile, buildBiosignal, dataView, fixedText,
    type ChannelSpec, type OpenContext, type OpenedBiosignal,
} from './biosignal';

const LEADS = [
    'unknown', 'generic', 'X', 'Y', 'Z', 'I', 'II', 'III', 'aVR', 'aVL', 'aVF',
    'V1', 'V2', 'V3', 'V4', 'V5', 'V6', 'ES', 'AS', 'AI',
];
const SEX = ['', 'male', 'female'];

function looksLikeIshne(head: Uint8Array): boolean {
    const magic = 'ISHNE1.0';
    return head.length >= 8 && [...magic].every((c, i) => head[i] === c.charCodeAt(0));
}

export async function openIshne(ctx: OpenContext): Promise<OpenedBiosignal> {
    const bytes = ctx.main.bytes;
    if (!looksLikeIshne(bytes)) throw badFile('missing "ISHNE1.0" signature');
    if (bytes.length < 522) throw badFile('header is cut short');
    const v = dataView(bytes);
    const u16 = (o: number) => v.getUint16(o, true);
    const totalSamples = v.getUint32(14, true);
    const dataOffset = v.getUint32(22, true);
    const nLeads = u16(156);
    const fs = u16(272);
    if (nLeads < 1 || nLeads > 12) throw badFile(`leads = ${nLeads}`);
    if (fs < 1) throw badFile(`sampling rate = ${fs}`);
    if (dataOffset < 522 || dataOffset > bytes.length) throw badFile(`data offset = ${dataOffset}`);

    const first = fixedText(bytes, 28, 40), last = fixedText(bytes, 68, 40), id = fixedText(bytes, 108, 20);
    const sex = SEX[u16(128)] ?? '';
    const date = (o: number) => ({ d: u16(o), m: u16(o + 2), y: u16(o + 4) });
    const rec = date(138);
    const bd = date(132);
    const hms = { h: u16(150), m: u16(152), s: u16(154) };
    const start: EdfDateTime | null = rec.y >= 1900 && rec.m >= 1 && rec.m <= 12 && rec.d >= 1 && rec.d <= 31 && hms.h < 24 && hms.m < 60 && hms.s < 61
        ? { year: rec.y, month: rec.m, day: rec.d, hour: hms.h, minute: hms.m, second: hms.s } : null;

    const availableSamples = Math.floor((bytes.length - dataOffset) / 2);
    const total = totalSamples > 0 ? Math.min(totalSamples, availableSamples) : availableSamples;
    const n = Math.floor(total / nLeads);
    const truncated = ctx.main.truncated || (totalSamples > 0 && availableSamples < totalSamples);
    if (n < 1) throw badFile('no samples');

    const channels: ChannelSpec[] = [];
    for (let c = 0; c < nLeads; c++) {
        const spec = u16(158 + 2 * c);
        const res = u16(206 + 2 * c); // nV per bit
        const gain = res > 0 ? res / 1000 : 1; // µV per bit
        channels.push({
            label: LEADS[spec] ?? `lead ${spec}`, unit: 'µV', fs, n, gain, digMin: -32768, digMax: 32767,
            samples: (i0, i1) => {
                const out = new Float32Array(i1 - i0);
                for (let i = i0, p = dataOffset + (i0 * nLeads + c) * 2, j = 0; i < i1; i++, j++, p += nLeads * 2) out[j] = v.getInt16(p, true) * gain;
                return out;
            },
        });
    }

    const name = [first, last].filter(Boolean).join(' ');
    const born = bd.y >= 1850 && bd.m >= 1 && bd.m <= 12 ? `${bd.y}-${String(bd.m).padStart(2, '0')}-${String(bd.d).padStart(2, '0')}` : '';
    const file = buildBiosignal({
        flavor: 'ishne', version: 'ISHNE 1.0', channels,
        start,
        patientRaw: [name, id && `(${id})`, sex, born && `b. ${born}`].filter(Boolean).join(' '),
        recordingRaw: fixedText(bytes, 232, 40),
        truncated,
        headerBytes: dataOffset,
    });
    return { file, headOnly: ctx.main.truncated };
}
