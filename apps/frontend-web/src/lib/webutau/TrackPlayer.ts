import { Voicebank } from './Voicebank';
import { WorldSynth } from './WorldSynth';
import { lyricToMorae, moraVowelFallback } from './LyricConverter';

export interface NoteRequest {
    lyric: string;
    note: number;
    lengthMs: number;
    /** Sustained vowel of the previous note's last mora ("ー" lyrics continue it) */
    prevVowel?: string | null;
}

/**
 * A rendered note. The audio begins `leadMs` milliseconds BEFORE the note's
 * musical position (UTAU preutterance), so schedule the buffer at
 * (noteStart - leadMs).
 */
export interface RenderedNote {
    buffer: AudioBuffer;
    leadMs: number;
}

export type RenderResult = RenderedNote | 'rest' | null;

const FRAME_PERIOD = 5.0; // ms
const MAX_LEAD_MS = 250;
const TRAIL_MORA_MS = 260; // trailing morae of a multi-mora note ("あい") get at most this
/**
 * Longest note rendered; a longer one sings this long and then rests. The
 * frame arrays are totalFrames x specSize doubles, twice (~3.3 MB per second
 * at 44.1 kHz), so a note as long as the file said - one tick count can make
 * it hours - allocated gigabytes and held the main thread (PA-215).
 */
export const MAX_NOTE_MS = 10_000;

interface MoraAnalysis {
    fs: number;
    f0: Float64Array;
    f0Length: number;
    // stored as f32 to halve cache memory; converted back on synthesis
    spectrogram: Float32Array;
    aperiodicity: Float32Array;
    fftSize: number;
    specSize: number;
    consonantFrames: number;
    preutteranceMs: number;
    overlapMs: number;
}

export class TrackPlayer {
    private voicebank: Voicebank;
    private synth: WorldSynth;
    private analysisCache: Map<string, MoraAnalysis | null> = new Map();
    private renderCache: Map<string, RenderedNote> = new Map();

    constructor(voicebank: Voicebank, synth: WorldSynth) {
        this.voicebank = voicebank;
        this.synth = synth;
    }

    private midiToFreq(note: number): number {
        return 440 * Math.pow(2, (note - 69) / 12);
    }

    /** Analyzes one mora sample, trimmed according to its oto entry. */
    private async getMoraAnalysis(mora: string): Promise<MoraAnalysis | null> {
        if (this.analysisCache.has(mora)) return this.analysisCache.get(mora)!;

        const res = await this.voicebank.getAudioForAlias(mora);
        if (!res) {
            this.analysisCache.set(mora, null);
            return null;
        }
        const { buffer, oto } = res;
        const fs = buffer.sampleRate;
        const raw = buffer.getChannelData(0);

        // oto trimming: offset from the head, blank from the tail
        // (negative blank = region length measured from offset)
        let start = Math.max(0, Math.floor((oto.offset / 1000) * fs));
        let end = oto.blank >= 0
            ? raw.length - Math.floor((oto.blank / 1000) * fs)
            : start + Math.floor((-oto.blank / 1000) * fs);
        end = Math.min(raw.length, Math.max(start, end));
        if (end - start < fs * 0.03) { start = 0; end = raw.length; }

        const xF64 = new Float64Array(end - start);
        for (let i = 0; i < xF64.length; i++) xF64[i] = raw[start + i];

        try {
            const pitch = this.synth.analyzePitchData(xF64, fs, FRAME_PERIOD);
            const spec = this.synth.analyzeSpectrogram(xF64, fs, pitch.temporalPositions, pitch.f0);
            const aper = this.synth.analyzeAperiodicity(xF64, fs, pitch.temporalPositions, pitch.f0);

            const analysis: MoraAnalysis = {
                fs,
                f0: pitch.f0,
                f0Length: pitch.f0Length,
                spectrogram: new Float32Array(spec.spectrogram),
                aperiodicity: new Float32Array(aper.aperiodicity),
                fftSize: spec.fftSize,
                specSize: spec.specSize,
                consonantFrames: Math.max(0, Math.floor((oto.consonant || 0) / FRAME_PERIOD)),
                preutteranceMs: Math.max(0, oto.preutterance || 0),
                overlapMs: Math.max(0, oto.overlap || 0),
            };
            this.analysisCache.set(mora, analysis);
            return analysis;
        } catch (e) {
            console.warn(`TrackPlayer: analysis failed for "${mora}"`, e);
            this.analysisCache.set(mora, null);
            return null;
        }
    }

    /** Source frame index for target frame j of a mora segment. */
    private sourceFrame(a: MoraAnalysis, j: number, segFrames: number): number {
        const consonantF = Math.min(a.consonantFrames, a.f0Length - 1);
        let origI: number;
        if (consonantF >= segFrames) {
            // note shorter than the consonant: compress it linearly
            origI = (j / Math.max(1, segFrames - 1)) * consonantF;
        } else if (j < consonantF) {
            origI = j; // consonant region plays back 1:1
        } else {
            // vowel region is time-stretched to fill the remaining length
            const progress = (j - consonantF) / Math.max(1, segFrames - consonantF);
            origI = consonantF + progress * (a.f0Length - 1 - consonantF);
        }
        return Math.max(0, Math.min(a.f0Length - 1, origI));
    }

    async renderNote(req: NoteRequest): Promise<RenderResult> {
        const lengthMs = Math.min(req.lengthMs, MAX_NOTE_MS);
        const renderKey = `${req.lyric}|${req.prevVowel ?? ''}_${req.note}_${Math.round(lengthMs)}`;
        if (this.renderCache.has(renderKey)) return this.renderCache.get(renderKey)!;

        const { morae, isRest } = lyricToMorae(req.lyric, req.prevVowel ?? null);
        if (isRest) return 'rest';
        // `!(>=)` also turns a NaN length away.
        if (morae.length === 0 || !(lengthMs >= 15)) return null;

        // Resolve analyses (falling back to the sustained vowel: "きゃ" -> "あ")
        const analyses: MoraAnalysis[] = [];
        for (const mora of morae) {
            let a = await this.getMoraAnalysis(mora);
            if (!a) {
                const fallback = moraVowelFallback(mora);
                if (fallback) a = await this.getMoraAnalysis(fallback);
            }
            if (a) analyses.push(a);
        }
        if (analyses.length === 0) {
            console.warn(`TrackPlayer: no singable morae for lyric "${req.lyric}"`);
            return null;
        }

        const fs = analyses[0].fs;
        const specSize = analyses[0].specSize;
        const fftSize = analyses[0].fftSize;
        const usable = analyses.filter(a => a.fs === fs && a.specSize === specSize);

        // Duration split: the first mora sustains, trailing morae are short
        const n = usable.length;
        const per = lengthMs / n;
        const durs = new Array<number>(n).fill(per);
        if (n > 1 && per > TRAIL_MORA_MS) {
            durs.fill(TRAIL_MORA_MS);
            durs[0] = lengthMs - TRAIL_MORA_MS * (n - 1);
        }

        const leadMs = Math.min(usable[0].preutteranceMs, MAX_LEAD_MS);
        const totalFrames = Math.max(2, Math.floor((leadMs + lengthMs) / FRAME_PERIOD) + 1);

        const f0 = new Float64Array(totalFrames);
        const spec = new Float64Array(totalFrames * specSize);
        const aper = new Float64Array(totalFrames * specSize);
        const targetFreq = this.midiToFreq(req.note);

        let filledFrames = 0;
        let posMs = 0;
        for (let m = 0; m < n; m++) {
            const a = usable[m];
            const preutt = m === 0 ? leadMs : Math.min(a.preutteranceMs, MAX_LEAD_MS, leadMs + posMs);
            const startMs = leadMs + posMs - preutt;
            const segMs = preutt + durs[m];
            const segFrames = Math.max(2, Math.floor(segMs / FRAME_PERIOD) + 1);
            const startF = Math.max(0, Math.round(startMs / FRAME_PERIOD));
            const xfEnd = Math.max(startF, filledFrames); // crossfade over the overlapped region

            for (let j = 0; j < segFrames; j++) {
                const f = startF + j;
                if (f >= totalFrames) break;

                const origI = this.sourceFrame(a, j, segFrames);
                const i0 = Math.floor(origI);
                const i1 = Math.min(a.f0Length - 1, i0 + 1);
                const alpha = origI - i0;

                const w = f >= xfEnd ? 1 : (f - startF + 1) / (xfEnd - startF + 1);
                const dst = f * specSize;
                const s0 = i0 * specSize;
                const s1 = i1 * specSize;

                for (let s = 0; s < specSize; s++) {
                    const sv = (1 - alpha) * a.spectrogram[s0 + s] + alpha * a.spectrogram[s1 + s];
                    const av = (1 - alpha) * a.aperiodicity[s0 + s] + alpha * a.aperiodicity[s1 + s];
                    if (w >= 1) {
                        spec[dst + s] = sv;
                        aper[dst + s] = av;
                    } else {
                        spec[dst + s] = spec[dst + s] * (1 - w) + sv * w;
                        aper[dst + s] = aper[dst + s] * (1 - w) + av * w;
                    }
                }

                const voiced = a.f0[i0] > 0 || a.f0[i1] > 0;
                if (w >= 0.5 || f >= filledFrames) {
                    f0[f] = voiced ? targetFreq : 0;
                }
            }

            filledFrames = Math.min(totalFrames, startF + segFrames);
            posMs += durs[m];
        }

        // Safety: fill any trailing frames left empty by rounding
        for (let f = filledFrames; f < totalFrames; f++) {
            const src = (Math.max(0, filledFrames - 1)) * specSize;
            spec.copyWithin(f * specSize, src, src + specSize);
            aper.copyWithin(f * specSize, src, src + specSize);
            f0[f] = f0[Math.max(0, filledFrames - 1)];
        }

        let buffer: AudioBuffer | null = null;
        try {
            buffer = this.synth.synthesize(f0, spec, aper, fftSize, FRAME_PERIOD, fs);
        } catch (e) {
            console.warn(`TrackPlayer: synthesis failed for lyric "${req.lyric}"`, e);
            return null;
        }
        if (!buffer) return null;

        this.normalize(buffer.getChannelData(0));

        const result: RenderedNote = { buffer, leadMs };
        this.renderCache.set(renderKey, result);
        return result;
    }

    private normalize(data: Float32Array) {
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
        const rms = data.length > 0 ? Math.sqrt(sum / data.length) : 0;
        if (rms <= 0.001) return;

        const gain = Math.min(0.15 / rms, 4.0);
        const fadeSamples = Math.min(Math.floor(data.length / 4), 256);
        for (let i = 0; i < data.length; i++) {
            let v = data[i] * gain;
            // short edge fades to avoid clicks between adjacent notes
            if (i < fadeSamples) v *= i / fadeSamples;
            else if (i >= data.length - fadeSamples) v *= (data.length - 1 - i) / fadeSamples;
            data[i] = Math.max(-1, Math.min(1, v));
        }
    }
}
