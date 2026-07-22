import { Voicebank } from './Voicebank';
import { WorldSynth } from './WorldSynth';

export interface Note {
    lyric: string;
    note: number;
    lengthMs: number;
}

interface AnalysisCacheEntry {
    pitchData: any;
    specData: any;
    aperData: any;
}

export class TrackPlayer {
    private voicebank: Voicebank;
    private synth: WorldSynth;
    private analysisCache: Map<string, AnalysisCacheEntry> = new Map();
    private renderCache: Map<string, AudioBuffer> = new Map();

    constructor(voicebank: Voicebank, synth: WorldSynth) {
        this.voicebank = voicebank;
        this.synth = synth;
    }

    private midiToFreq(note: number): number {
        return 440 * Math.pow(2, (note - 69) / 12);
    }

    async renderNote(noteRaw: Note): Promise<AudioBuffer | null> {
        const renderKey = `${noteRaw.lyric}_${noteRaw.note}_${noteRaw.lengthMs}`;
        if (this.renderCache.has(renderKey)) {
            return this.renderCache.get(renderKey)!;
        }

        const res = await this.voicebank.getAudioForAlias(noteRaw.lyric);
        if (!res) {
            console.warn(`Lyric not found: ${noteRaw.lyric}`);
            return null;
        }
        const { buffer, oto } = res;

        const framePeriod = 5.0;
        const targetFreq = this.midiToFreq(noteRaw.note);

        let pitchData, specData, aperData;

        if (this.analysisCache.has(noteRaw.lyric)) {
            const cached = this.analysisCache.get(noteRaw.lyric)!;
            pitchData = cached.pitchData;
            specData = cached.specData;
            aperData = cached.aperData;
        } else {
            pitchData = this.synth.analyzePitch(buffer, framePeriod);
            specData = this.synth.analyzeSpectrogram(
                pitchData.xF64,
                pitchData.fs,
                pitchData.temporalPositions,
                pitchData.f0
            );
            aperData = this.synth.analyzeAperiodicity(
                pitchData.xF64,
                pitchData.fs,
                pitchData.temporalPositions,
                pitchData.f0
            );
            this.analysisCache.set(noteRaw.lyric, { pitchData, specData, aperData });
        }

        const originalFrames = pitchData.f0Length;
        const targetFrames = Math.floor(noteRaw.lengthMs / framePeriod) + 1;
        const specSize = specData.specSize;

        const newF0 = new Float64Array(targetFrames);
        const newSpec = new Float64Array(targetFrames * specSize);
        const newAper = new Float64Array(targetFrames * specSize);

        const consonantFrames = Math.floor((oto.consonant || 0) / framePeriod);
        const vowelOrigStart = consonantFrames;
        const vowelOrigLength = originalFrames - vowelOrigStart;

        const vowelTargetStart = Math.min(consonantFrames, targetFrames);
        const vowelTargetLength = targetFrames - vowelTargetStart;

        for (let i = 0; i < targetFrames; i++) {
            let origI = 0;
            if (i < vowelTargetStart) {
                origI = i;
            } else {
                const progress = (i - vowelTargetStart) / Math.max(1, vowelTargetLength);
                origI = vowelOrigStart + progress * vowelOrigLength;
            }

            origI = Math.max(0, Math.min(originalFrames - 1, origI));
            const frameIdx = Math.floor(origI);
            const nextFrameIdx = Math.min(originalFrames - 1, frameIdx + 1);
            const alpha = origI - frameIdx;

            newF0[i] = pitchData.f0[frameIdx] > 0 ? targetFreq : 0;

            const sOffsetNew = i * specSize;
            const sOffsetOrig = frameIdx * specSize;
            const sOffsetNext = nextFrameIdx * specSize;

            if (alpha === 0) {
                newSpec.set(specData.spectrogram.subarray(sOffsetOrig, sOffsetOrig + specSize), sOffsetNew);
                newAper.set(aperData.aperiodicity.subarray(sOffsetOrig, sOffsetOrig + specSize), sOffsetNew);
            } else {
                for (let s = 0; s < specSize; s++) {
                    newSpec[sOffsetNew + s] = (1 - alpha) * specData.spectrogram[sOffsetOrig + s] +
                        alpha * specData.spectrogram[sOffsetNext + s];
                    newAper[sOffsetNew + s] = (1 - alpha) * aperData.aperiodicity[sOffsetOrig + s] +
                        alpha * aperData.aperiodicity[sOffsetNext + s];
                }
            }
        }

        const synthesizedBuffer = this.synth.synthesize(
            newF0,
            newSpec,
            newAper,
            specData.fftSize,
            framePeriod,
            pitchData.fs
        );

        if (synthesizedBuffer) {
            const resultData = synthesizedBuffer.getChannelData(0);
            const resRMS = this.calculateRMS(resultData);
            const targetRMS = 0.15;

            if (resRMS > 0.001) {
                const gain = targetRMS / resRMS;
                const clampedGain = Math.min(gain, 4.0);
                for (let i = 0; i < resultData.length; i++) {
                    resultData[i] *= clampedGain;
                    if (resultData[i] > 1.0) resultData[i] = 1.0;
                    if (resultData[i] < -1.0) resultData[i] = -1.0;
                }
            }
        }

        if (synthesizedBuffer) {
            this.renderCache.set(renderKey, synthesizedBuffer);
        }

        return synthesizedBuffer;
    }

    private calculateRMS(data: Float32Array): number {
        let sum = 0;
        if (data.length === 0) return 0;
        for (let i = 0; i < data.length; i++) {
            sum += data[i] * data[i];
        }
        return Math.sqrt(sum / data.length);
    }
}
