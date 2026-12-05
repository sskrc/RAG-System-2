/**
 * EEGLAB `.set` / `.fdt`: the `.set` is a MATLAB Level 5 file holding an `EEG`
 * struct (channel count, points, rate, channel locations, events) and either
 * the data themselves or the name of the `.fdt`, a raw float32 file with the
 * channels of one sample next to each other. Epoched data are shown as one
 * stretch of epochs with a marker at each epoch's start. EEGLAB can also save
 * `.set` as HDF5 (MATLAB v7.3), which is not read.
 */

import {
    badFile, buildBiosignal, unsupported, missing, dataView, extensionOf, stemOf,
    MAX_ANNOTATIONS, type ChannelSpec, type LoadedBytes, type OpenContext, type OpenedBiosignal,
} from './biosignal';
import type { EdfAnnotation } from './edfParser';
import { isMatV5, matNumber, matText, readMatV5, structField, type MatFile, type MatValue } from '../matFile/matV5';

const SET_LIMIT = 256 * 1024 * 1024;

function findStruct(mat: MatFile): { get: (name: string, element?: number) => MatValue | undefined; raw: (name: string) => MatValue | undefined } {
    const eeg = mat.variables.find(x => x.name === 'EEG')?.value;
    const raw = (name: string) => (eeg ? structField(eeg, name) : mat.variables.find(x => x.name === name)?.value);
    return { get: (name, element = 0) => (eeg ? structField(eeg, name, element) : raw(name)), raw };
}

export async function openEeglab(ctx: OpenContext): Promise<OpenedBiosignal> {
    const ext = extensionOf(ctx.filename);
    let setFile: LoadedBytes;
    let fdt: LoadedBytes | null = null;
    let fdtName = '';
    if (ext === 'fdt') {
        const stem = stemOf(ctx.filename);
        const s = (await ctx.sibling(`${stem}.set`, SET_LIMIT)) ?? (await ctx.sibling(`${stem}.SET`, SET_LIMIT));
        if (!s) throw missing(`${stem}.set (the .fdt file holds only the samples; the channel count comes from the .set file)`);
        setFile = s;
        fdt = ctx.main;
        fdtName = ctx.filename;
    } else {
        setFile = ctx.main;
    }
    if (setFile.bytes.length >= 19 && new TextDecoder('latin1').decode(setFile.bytes.subarray(0, 19)) === 'MATLAB 7.3 MAT-file') {
        throw unsupported('this .set is saved as HDF5 (MATLAB v7.3), which is not read');
    }
    if (!isMatV5(setFile.bytes)) throw badFile('not a MATLAB Level 5 file');
    const mat = readMatV5(setFile.bytes);
    const eeg = findStruct(mat);
    const nbchan = matNumber(eeg.get('nbchan')) ?? 0;
    const pnts = matNumber(eeg.get('pnts')) ?? 0;
    const trials = Math.max(1, matNumber(eeg.get('trials')) ?? 1);
    const srate = matNumber(eeg.get('srate')) ?? 0;
    if (nbchan < 1 || nbchan > 4096 || pnts < 1 || !(srate > 0)) throw badFile(`channels ${nbchan}, points ${pnts}, rate ${srate}: no EEG structure in this file`);
    const total = pnts * trials;

    const dataField = eeg.get('data');
    let read: (index: number) => number;
    let samplesAvailable: number;
    if (dataField?.kind === 'numeric') {
        const arr = dataField.re;
        read = i => arr[i];
        samplesAvailable = Math.floor(arr.length / nbchan);
    } else {
        // The samples are in a .fdt: the file the struct names, else the .set's own stem.
        if (!fdt) {
            const named = matText(dataField);
            const candidates = [named, `${stemOf(ctx.filename)}.fdt`, `${stemOf(ctx.filename)}.FDT`].filter((n): n is string => Boolean(n));
            for (const name of candidates) {
                fdt = await ctx.sibling(name, ctx.maxBytes);
                if (fdt) { fdtName = name; break; }
            }
        }
        if (!fdt) throw missing(`${matText(dataField) ?? `${stemOf(ctx.filename)}.fdt`} (the samples of this .set)`);
        const v = dataView(fdt.bytes);
        read = i => v.getFloat32(i * 4, true);
        samplesAvailable = Math.floor(fdt.bytes.length / 4 / nbchan);
    }
    const n = Math.min(total, samplesAvailable);
    if (n < 1) throw badFile('no samples');

    const locs = eeg.get('chanlocs');
    const channels: ChannelSpec[] = [];
    for (let c = 0; c < nbchan; c++) {
        const label = locs?.kind === 'struct' ? matText(structField(locs, 'labels', c)) : undefined;
        channels.push({
            label: label || `ch${c + 1}`, unit: 'µV', fs: srate, n, digMin: -1, digMax: 1,
            samples: (i0, i1) => {
                const out = new Float32Array(i1 - i0);
                for (let i = i0; i < i1; i++) out[i - i0] = read(i * nbchan + c);
                return out;
            },
        });
    }

    const annotations: EdfAnnotation[] = [];
    let capped = false;
    const events = eeg.get('event');
    if (events?.kind === 'struct') {
        for (let i = 0; i < events.elements.length; i++) {
            if (annotations.length >= MAX_ANNOTATIONS) { capped = true; break; }
            const type = structField(events, 'type', i);
            const latency = matNumber(structField(events, 'latency', i));
            if (latency === undefined) continue;
            const dur = matNumber(structField(events, 'duration', i));
            annotations.push({
                onset: Math.max(0, (latency - 1) / srate), duration: dur && dur > 1 ? dur / srate : null, record: 0,
                text: type?.kind === 'char' ? type.rows.join(' ') : type?.kind === 'numeric' && type.re.length ? String(type.re[0]) : 'event',
            });
        }
    }
    if (trials > 1) {
        for (let k = 0; k < trials && annotations.length < MAX_ANNOTATIONS; k++) {
            annotations.push({ onset: (k * pnts) / srate, duration: pnts / srate, record: 0, text: `epoch ${k + 1}` });
        }
    }

    const file = buildBiosignal({
        flavor: 'eeglab', version: `EEGLAB (${trials > 1 ? `${trials} epochs` : 'continuous'})`, channels, annotations, annotationsCapped: capped,
        patientRaw: matText(eeg.get('subject')) ?? '',
        recordingRaw: [matText(eeg.get('setname')), fdtName].filter(Boolean).join(' · '),
        truncated: ctx.main.truncated || n < total,
    });
    return { file, headOnly: ctx.main.truncated };
}
