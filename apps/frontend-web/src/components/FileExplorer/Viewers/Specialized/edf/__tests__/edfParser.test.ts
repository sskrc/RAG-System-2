import { describe, expect, it } from 'vitest';
import {
    EdfError, decodeWindow, formatClock, gapsInWindow, openEdf, parseHeader, parsePatient, parseStart, parseTals,
    prettyUnit, sniffEdf, startSecondOfDay,
} from '../edfParser';
import { decodeVisible, trimBefore } from '../edfWindow';
import { applyChain, designBiquad, filterChain } from '../filters';
import { autoScale, formatScale, ticksIn, tickStep, valueAt } from '../edfDraw';
import { signalKind } from '../palette';
import { buildEdf } from './edfBuilder';

const enc = (s: string) => new TextEncoder().encode(s);

/** Two signals at different rates: 4 and 2 samples per 1-s record, values encode (record, k). */
const mixed = () => buildEdf({
    records: 3,
    duration: 1,
    signals: [
        { label: 'EEG Fp1', spr: 4, sample: (r, k) => r * 100 + k },
        { label: 'ECG', spr: 2, sample: (r, k) => -(r * 10 + k) },
    ],
});

describe('sniff', () => {
    it('tells EDF, BioSemi BDF and a BDF font apart', () => {
        expect(sniffEdf(mixed())).toBe('edf');
        expect(sniffEdf(buildEdf({ flavor: 'bdf', records: 1, duration: 1, signals: [{ label: 'A1', spr: 1 }] }))).toBe('bdf');
        expect(sniffEdf(enc('STARTFONT 2.1\nFONT -misc-fixed-medium\n'))).toBe('bdf-font');
        expect(sniffEdf(enc('﻿\nSTARTFONT 2.1\n'))).toBe('bdf-font');
        expect(sniffEdf(enc('hello world, not a recording'))).toBe('unknown');
    });

    it('raises a dedicated error for a font', () => {
        try {
            openEdf(enc('STARTFONT 2.1\nENDFONT\n'));
            throw new Error('should have thrown');
        } catch (e) {
            expect(e).toBeInstanceOf(EdfError);
            expect((e as EdfError).code).toBe('BDF_FONT');
        }
        expect(() => openEdf(enc('PK\x03\x04 zip'))).toThrow(/NOT_EDF/);
        expect(() => openEdf(enc('0       short'))).toThrow(/TRUNCATED_HEADER/);
    });
});

describe('header', () => {
    it('reads the fixed and per-signal fields', () => {
        const b = buildEdf({
            records: 2, duration: 0.5, startDate: '24.12.99', startTime: '23.59.58',
            signals: [
                { label: 'EEG C3-A2', transducer: 'AgAgCl electrode', dim: 'uV', physMin: -500, physMax: 500, digMin: -2048, digMax: 2047, prefilter: 'HP:0.1Hz LP:75Hz', spr: 128 },
                { label: 'SaO2', dim: '%', physMin: 0, physMax: 100, digMin: 0, digMax: 1000, spr: 1 },
            ],
        });
        const h = parseHeader(b);
        expect(h.flavor).toBe('edf');
        expect(h.plus).toBeNull();
        expect(h.ns).toBe(2);
        expect(h.headerBytes).toBe(768);
        expect(h.numRecords).toBe(2);
        expect(h.recordDuration).toBe(0.5);
        expect(h.start).toEqual({ year: 1999, month: 12, day: 24, hour: 23, minute: 59, second: 58 });
        const [a, s] = h.signals;
        expect(a.label).toBe('EEG C3-A2');
        expect(a.transducer).toBe('AgAgCl electrode');
        expect(a.prefilter).toBe('HP:0.1Hz LP:75Hz');
        expect(a.fs).toBe(256);
        expect(s.fs).toBe(2);
        expect(a.recordOffset).toBe(0);
        expect(s.recordOffset).toBe(256);
        expect(h.recordBytes).toBe(258);
        expect(startSecondOfDay(h)).toBe(23 * 3600 + 59 * 60 + 58);
        expect(prettyUnit(a.physDim)).toBe('µV');
    });

    it('applies the 1985 clipping rule', () => {
        expect(parseStart('01.01.85', '00.00.00', null)?.year).toBe(1985);
        expect(parseStart('01.01.84', '00.00.00', null)?.year).toBe(2084);
        expect(parseStart('31.12.00', '12.00.00', null)?.year).toBe(2000);
        // EDF+ after 2084 writes "yy" and puts the real year in the recording field.
        expect(parseStart('02.03.yy', '01.02.03', { startdate: '02-MAR-2091', adminCode: '', technician: '', equipment: '', extra: '' })?.year).toBe(2091);
    });

    it('derives the record count from the size when it is -1, and flags truncation', () => {
        const sig = [{ label: 'X', spr: 10 }];
        const unknown = parseHeader(buildEdf({ records: 5, declaredRecords: -1, duration: 1, signals: sig }));
        expect(unknown.numRecordsDeclared).toBe(-1);
        expect(unknown.numRecords).toBe(5);
        expect(unknown.truncated).toBe(false);
        const short = parseHeader(buildEdf({ records: 5, duration: 1, signals: sig, chop: 25 }));
        expect(short.numRecords).toBe(3);
        expect(short.truncated).toBe(true);
    });

    it('rejects nonsense numeric fields', () => {
        const b = buildEdf({ records: 1, duration: 1, signals: [{ label: 'X', spr: 1 }] });
        b.set(enc('abc '), 252);
        expect(() => parseHeader(b)).toThrow(/BAD_HEADER/);
    });

    it('parses EDF+ patient and recording subfields', () => {
        expect(parsePatient('MCH-0234567 F 02-MAY-1951 Haagse_Harry')).toEqual({
            code: 'MCH-0234567', sex: 'F', birthdate: '02-MAY-1951', name: 'Haagse Harry', extra: '',
        });
        const h = parseHeader(buildEdf({
            reserved: 'EDF+C',
            patient: 'X M X Jane_Doe',
            recording: 'Startdate 02-MAR-2002 PSG-1234/2002 NN Telemetry03',
            records: 1, duration: 1,
            signals: [{ label: 'EEG Fpz-Cz', spr: 2 }, { label: 'EDF Annotations', spr: 8, tal: () => '+0\x14\x14\x00' }],
        }));
        expect(h.plus).toBe('C');
        expect(h.patient).toEqual({ code: '', sex: 'M', birthdate: '', name: 'Jane Doe', extra: '' });
        expect(h.recording).toMatchObject({ startdate: '02-MAR-2002', adminCode: 'PSG-1234/2002', technician: 'NN', equipment: 'Telemetry03' });
        expect(h.start?.year).toBe(2002);
        expect(h.start?.month).toBe(3);
        expect(h.signals[1].isAnnotation).toBe(true);
    });
});

describe('scaling', () => {
    it('maps digital to physical with the per-signal gain and offset', () => {
        const b = buildEdf({
            records: 1, duration: 1,
            signals: [{ label: 'T', dim: 'degC', physMin: 30, physMax: 40, digMin: 0, digMax: 1000, spr: 3, sample: (_r, k) => [0, 500, 1000][k] }],
        });
        const f = openEdf(b);
        const [seg] = decodeWindow(f, f.dataSignals[0], 0, 1);
        expect(Array.from(seg.data)).toEqual([30, 35, 40]);
    });

    it('reads negative 16-bit samples as two\'s complement', () => {
        const b = buildEdf({ records: 1, duration: 1, signals: [{ label: 'X', physMin: -32768, physMax: 32767, spr: 3, sample: (_r, k) => [-1, -32768, 32767][k] }] });
        const f = openEdf(b);
        expect(Array.from(decodeWindow(f, f.dataSignals[0], 0, 1)[0].data)).toEqual([-1, -32768, 32767]);
    });

    it('reads 24-bit BioSemi samples', () => {
        const b = buildEdf({
            flavor: 'bdf', records: 2, duration: 1,
            signals: [{ label: 'A1', physMin: -8388608, physMax: 8388607, spr: 3, sample: (r, k) => [-1, -8388608, 8388607, 123456, -654321, 0][r * 3 + k] }],
        });
        const f = openEdf(b);
        expect(f.header.flavor).toBe('bdf');
        expect(f.header.bytesPerSample).toBe(3);
        expect(f.header.reserved).toBe('24BIT');
        expect(Array.from(decodeWindow(f, f.dataSignals[0], 0, 2)[0].data)).toEqual([-1, -8388608, 8388607, 123456, -654321, 0]);
    });
});

describe('window decode', () => {
    const f = openEdf(mixed());
    const phys = (d: Float32Array) => Array.from(d, v => Math.round(v * 10));

    it('crosses record boundaries at each signal\'s own rate', () => {
        // gain is 0.1 with the default ranges, so ×10 recovers the digital values.
        const [eeg] = decodeWindow(f, f.dataSignals[0], 0.5, 1.75);
        expect(eeg.fs).toBe(4);
        expect(eeg.t0).toBeCloseTo(0.5);
        expect(phys(eeg.data)).toEqual([2, 3, 100, 101, 102]);
        const [ecg] = decodeWindow(f, f.dataSignals[1], 0.5, 1.75);
        expect(ecg.fs).toBe(2);
        expect(phys(ecg.data)).toEqual([-1, -10, -11]);
    });

    it('clips to the recording and returns nothing outside it', () => {
        expect(decodeWindow(f, f.dataSignals[0], 2.5, 10)[0].data.length).toBe(2);
        expect(decodeWindow(f, f.dataSignals[0], 3, 4)).toEqual([]);
        expect(decodeWindow(f, f.dataSignals[0], -5, 0.3)[0].data.length).toBe(2);
    });

    it('decodes every visible channel and trims filter padding', () => {
        const rows = decodeVisible(f, f.dataSignals, 1, 1, { highpass: 0, lowpass: 0, notch: 0 });
        expect(rows.map(r => r[0].data.length)).toEqual([4, 2]);
        const trimmed = trimBefore([{ t0: 0, fs: 4, data: new Float32Array([0, 1, 2, 3, 4, 5]) }], 0.5);
        expect(trimmed[0].t0).toBeCloseTo(0.5);
        expect(Array.from(trimmed[0].data)).toEqual([2, 3, 4, 5]);
        expect(valueAt(trimmed, 1.0)).toBe(4);
    });
});

describe('EDF+ annotations', () => {
    it('parses TALs: onset, duration, several texts, padding', () => {
        const block = enc('+0\x14\x14\x00+12.5\x152\x14Apnea\x14Desat\x14\x00-0.25\x14Lights off\x14\x00\x00\x00\x00');
        const tals = parseTals(block);
        expect(tals).toEqual([
            { onset: 0, duration: null, texts: [''] },
            { onset: 12.5, duration: 2, texts: ['Apnea', 'Desat'] },
            { onset: -0.25, duration: null, texts: ['Lights off'] },
        ]);
        expect(parseTals(enc('+3\x14日本語の注釈\x14\x00'))[0].texts).toEqual(['日本語の注釈']);
    });

    it('collects annotations across records (continuous)', () => {
        const f = openEdf(buildEdf({
            reserved: 'EDF+C', records: 3, duration: 2,
            signals: [
                { label: 'EEG Cz', spr: 4 },
                {
                    label: 'EDF Annotations', spr: 24,
                    tal: r => [
                        '+0\x14\x14Recording starts\x14\x00',
                        '+2\x14\x14\x00+3.5\x151.5\x14Arousal\x14\x00',
                        '+4\x14\x14\x00',
                    ][r],
                },
            ],
        }));
        expect(f.dataSignals.map(s => s.label)).toEqual(['EEG Cz']);
        expect(f.annotations).toEqual([
            { onset: 0, duration: null, text: 'Recording starts', record: 0 },
            { onset: 3.5, duration: 1.5, text: 'Arousal', record: 1 },
        ]);
        expect(Array.from(f.recordStarts)).toEqual([0, 2, 4]);
        expect(f.duration).toBe(6);
    });

    it('uses the time-keeping TAL for record starts in EDF+D', () => {
        const f = openEdf(buildEdf({
            reserved: 'EDF+D', records: 3, duration: 1,
            signals: [
                { label: 'ECG', spr: 2, sample: (r, k) => r * 10 + k },
                { label: 'EDF Annotations', spr: 16, tal: r => [`+0\x14\x14\x00`, `+1\x14\x14\x00`, `+10\x14\x14Resume\x14\x00`][r] },
            ],
        }));
        expect(f.header.plus).toBe('D');
        expect(Array.from(f.recordStarts)).toEqual([0, 1, 10]);
        expect(f.duration).toBe(11);
        expect(f.annotations).toEqual([{ onset: 10, duration: null, text: 'Resume', record: 2 }]);
        const segs = decodeWindow(f, f.dataSignals[0], 0, 11);
        expect(segs.map(s => [s.t0, Math.round(s.data.length)])).toEqual([[0, 4], [10, 2]]);
        expect(Array.from(segs[1].data, v => Math.round(v * 10))).toEqual([20, 21]);
        expect(decodeWindow(f, f.dataSignals[0], 3, 9)).toEqual([]);
        expect(gapsInWindow(f, 0, 11)).toEqual([[2, 10]]);
        expect(gapsInWindow(f, 5, 7)).toEqual([[5, 7]]);
    });

    it('falls back to contiguous starts when the time-keeping goes backwards', () => {
        const f = openEdf(buildEdf({
            reserved: 'EDF+D', records: 2, duration: 1,
            signals: [{ label: 'X', spr: 1 }, { label: 'EDF Annotations', spr: 8, tal: r => [`+5\x14\x14\x00`, `+1\x14\x14\x00`][r] }],
        }));
        expect(Array.from(f.recordStarts)).toEqual([0, 1]);
    });

    it('supports BDF+ with "BDF Annotations"', () => {
        const f = openEdf(buildEdf({
            flavor: 'bdf', reserved: 'BDF+C', records: 1, duration: 1,
            signals: [{ label: 'Fp1', spr: 2 }, { label: 'BDF Annotations', spr: 6, tal: () => '+0\x14\x14\x00+0.5\x14Stim\x14\x00' }],
        }));
        expect(f.header.plus).toBe('C');
        expect(f.annotations.map(a => a.text)).toEqual(['Stim']);
    });
});

describe('filters', () => {
    it('removes a DC offset with the high-pass and passes it with the low-pass', () => {
        const fs = 100;
        const x = new Float32Array(2000).fill(50);
        const hp = new Float32Array(x);
        applyChain(hp, filterChain({ highpass: 0.5, lowpass: 0, notch: 0 }, fs));
        expect(Math.abs(hp[1999])).toBeLessThan(1e-3);
        const lp = new Float32Array(x);
        applyChain(lp, filterChain({ highpass: 0, lowpass: 35, notch: 0 }, fs));
        expect(lp[1999]).toBeCloseTo(50, 3);
    });

    it('notches mains hum', () => {
        const fs = 500;
        const x = new Float32Array(5000).map((_, i) => Math.sin((2 * Math.PI * 50 * i) / fs));
        applyChain(x, filterChain({ highpass: 0, lowpass: 0, notch: 50 }, fs));
        let peak = 0;
        for (let i = 4000; i < 5000; i++) peak = Math.max(peak, Math.abs(x[i]));
        expect(peak).toBeLessThan(0.05);
    });

    it('drops a filter the sample rate cannot carry', () => {
        expect(designBiquad('lowpass', 70, 100)).toBeNull();
        expect(filterChain({ highpass: 0.5, lowpass: 70, notch: 60 }, 100)).toHaveLength(1);
    });
});

describe('drawing helpers', () => {
    it('picks tick steps and aligned ticks', () => {
        expect(tickStep(10, 1000)).toBe(1);
        expect(tickStep(60, 800)).toBe(10);
        expect(ticksIn(0.5, 3, 1)).toEqual([1, 2, 3]);
    });

    it('auto-scales on the 99th percentile', () => {
        const d = new Float32Array(1000).map((_, i) => 10 * Math.sin(i / 5));
        d[3] = 10000; // one artefact
        const s = autoScale([{ t0: 0, fs: 1, data: d }], 1);
        expect(s.halfRange).toBeGreaterThan(10);
        expect(s.halfRange).toBeLessThan(20);
        expect(formatScale(50, 'µV')).toBe('±50 µV');
        expect(formatScale(2.5, 'mV')).toBe('±2.5 mV');
    });

    it('formats clock times and wraps past midnight', () => {
        expect(formatClock(23 * 3600 + 59 * 60 + 59 + 2)).toBe('00:00:01');
        expect(formatClock(3725.5, 1, false)).toBe('01:02:05.5');
    });

    it('classifies channels for colour', () => {
        expect(signalKind('EEG Fpz-Cz')).toBe('eeg');
        expect(signalKind('C3-A2')).toBe('eeg');
        expect(signalKind('ECG II')).toBe('ecg');
        expect(signalKind('EOG horizontal')).toBe('eog');
        expect(signalKind('EMG submental')).toBe('emg');
        expect(signalKind('SpO2')).toBe('spo2');
        expect(signalKind('Resp oro-nasal')).toBe('resp');
        expect(signalKind('Temp rectal')).toBe('other');
    });
});
