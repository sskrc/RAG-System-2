import { OtoParser } from './OtoParser';
import type { OtoParameter } from './OtoParser';
import { WorldSynth } from './WorldSynth';
import { apiFetchOptional } from '../api';

export class Voicebank {
    private otoMap = new Map<string, OtoParameter>();
    private filenameToOto = new Map<string, OtoParameter>();
    private audioCache = new Map<string, AudioBuffer>();
    private dirUrl: string;
    private synth: WorldSynth;

    constructor(dirUrl: string, synth: WorldSynth) {
        this.dirUrl = dirUrl;
        this.synth = synth;
    }

    async loadOtoFromUrl(otoUrl: string) {
        try {
            const res = await apiFetchOptional(otoUrl);
            if (!res) {
                console.warn(`Voicebank: oto.ini not found at ${otoUrl}. Proceeding without OTO metadata.`);
                return;
            }
            const buffer = await res.arrayBuffer();
            this.otoMap = OtoParser.parse(buffer);

            this.filenameToOto.clear();
            for (const oto of this.otoMap.values()) {
                this.filenameToOto.set(oto.filename, oto);
            }
        } catch (e) {
            console.error("Voicebank: Failed to load OTO", e);
        }
    }

    async getAudioForAlias(alias: string): Promise<{ buffer: AudioBuffer; oto: OtoParameter } | null> {
        let oto = this.otoMap.get(alias);

        if (!oto && alias.startsWith('_')) {
            oto = this.otoMap.get(alias.substring(1));
        }

        if (!oto && !alias.startsWith('_')) {
            oto = this.otoMap.get('_' + alias);
        }

        if (!oto) {
            oto = this.filenameToOto.get(alias) || this.filenameToOto.get(alias + '.wav');
        }
        if (!oto) {
            oto = Array.from(this.otoMap.values()).find(o => o.filename.includes(alias));
        }

        const finalFilename = oto ? oto.filename : (alias.endsWith('.wav') ? alias : `${alias}.wav`);

        let finalOto: OtoParameter;
        if (!oto) {
            finalOto = {
                filename: finalFilename,
                alias: alias,
                offset: 0,
                consonant: 0,
                blank: 0,
                preutterance: 0,
                overlap: 0
            };
        } else {
            finalOto = oto;
        }

        if (this.audioCache.has(finalOto.filename)) {
            return { buffer: this.audioCache.get(finalOto.filename)!, oto: finalOto };
        }

        try {
            // A miss here is expected: the retry below covers voicebanks whose
            // filenames need percent-encoding, so this must not throw.
            const res = await apiFetchOptional(`${this.dirUrl}/${finalFilename}`);
            if (!res) {
                const encodedRes = await apiFetchOptional(`${this.dirUrl}/${encodeURIComponent(finalFilename)}`);
                if (!encodedRes) return null;
                const buffer = await encodedRes.arrayBuffer();
                const audioBuffer = await this.synth.decodeAudioData(buffer);
                this.audioCache.set(finalOto.filename, audioBuffer);
                return { buffer: audioBuffer, oto: finalOto };
            }
            const buffer = await res.arrayBuffer();
            const audioBuffer = await this.synth.decodeAudioData(buffer);
            this.audioCache.set(finalOto.filename, audioBuffer);
            return { buffer: audioBuffer, oto: finalOto };
        } catch {
            return null;
        }
    }
}
