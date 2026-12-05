/**
 * Homer `.nirs` (fNIRS): a MATLAB Level 5 file with `d` (samples x channels
 * of light intensity or optical density), `t` (the time of each sample), `SD`
 * (the probe: wavelengths, source and detector positions, and `MeasList`, one
 * row of [source, detector, 1, wavelength index] per channel) and `s`
 * (stimulus marks per condition). SNIRF, the HDF5 form, is not read.
 */

import {
    MAX_ANNOTATIONS, badFile, buildBiosignal, unsupported, type ChannelSpec, type OpenContext, type OpenedBiosignal,
} from './biosignal';
import type { EdfAnnotation } from './edfParser';
import { isMatV5, matText, readMatV5, structField, type MatNumeric, type MatValue } from '../matFile/matV5';

const numeric = (v: MatValue | undefined): MatNumeric | null => (v?.kind === 'numeric' ? v : null);

export async function openNirs(ctx: OpenContext): Promise<OpenedBiosignal> {
    const bytes = ctx.main.bytes;
    if (bytes.length >= 19 && new TextDecoder('latin1').decode(bytes.subarray(0, 19)) === 'MATLAB 7.3 MAT-file') {
        throw unsupported('this .nirs is saved as HDF5 (MATLAB v7.3), which is not read');
    }
    if (!isMatV5(bytes)) throw badFile('not a MATLAB Level 5 file');
    const mat = readMatV5(bytes);
    const get = (name: string) => mat.variables.find(x => x.name === name)?.value;
    const d = numeric(get('d')), t = numeric(get('t'));
    if (!d || d.dims.length !== 2) throw badFile('no data matrix "d"');
    const [rows, cols] = d.dims;
    if (rows < 2 || cols < 1) throw badFile(`data matrix ${rows} x ${cols}`);
    let dt = 0;
    if (t && t.re.length >= 2) dt = (t.re[t.re.length - 1] - t.re[0]) / (t.re.length - 1);
    if (!(dt > 0)) throw badFile('the time vector "t" is missing or not increasing');
    const fs = 1 / dt;

    const sd = get('SD');
    const lambda = numeric(structField(sd, 'Lambda'));
    const ml = numeric(structField(sd, 'MeasList'));
    const unit = matText(structField(sd, 'SpatialUnit'));
    const channels: ChannelSpec[] = [];
    const arr = d.re;
    for (let c = 0; c < cols; c++) {
        let label = `ch${c + 1}`;
        if (ml && ml.dims[0] === cols && ml.dims[1] >= 4) {
            const src = ml.re[c], det = ml.re[c + cols], wl = ml.re[c + 3 * cols];
            const nm = lambda?.re[wl - 1];
            label = `S${src}-D${det}${nm ? ` ${nm}nm` : ''}`;
        }
        channels.push({
            label, unit: '', fs, n: rows, digMin: -1, digMax: 1,
            samples: (i0, i1) => {
                const out = new Float32Array(i1 - i0);
                for (let i = i0; i < i1; i++) out[i - i0] = arr[c * rows + i];
                return out;
            },
        });
    }

    const annotations: EdfAnnotation[] = [];
    let capped = false;
    const s = numeric(get('s'));
    if (s && s.dims[0] === rows && t) {
        for (let k = 0; k < s.dims[1]; k++) {
            for (let i = 0; i < rows; i++) {
                if (s.re[k * rows + i] === 0) continue;
                if (annotations.length >= MAX_ANNOTATIONS) { capped = true; break; }
                annotations.push({ onset: t.re[i] - t.re[0], duration: null, record: 0, text: `stim ${k + 1}` });
            }
        }
    }
    const file = buildBiosignal({
        flavor: 'nirs', version: 'Homer NIRS', channels, annotations, annotationsCapped: capped,
        recordingRaw: [lambda ? `${Array.from(lambda.re, x => `${x} nm`).join(', ')}` : '', unit ? `positions in ${unit}` : ''].filter(Boolean).join(' · '),
        truncated: ctx.main.truncated,
    });
    return { file, headOnly: ctx.main.truncated };
}
