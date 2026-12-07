/**
 * Audiokinetic Wwise: `.wem` (a RIFF/WAVE whose codec is PCM (tag 0x0001 or 0xFFFE), Wwise IMA ADPCM
 * (0x0002 / 0x0069, not the Microsoft ADPCM those tags mean in a plain .wav), or Wwise's own
 * Vorbis / Opus) and `.bnk` (a sound bank: `BKHD` header, `DIDX` + `DATA` embedded wems,
 * `HIRC` object hierarchy). Vorbis is rebuilt into Ogg Vorbis and decoded by the browser
 * (wwiseVorbis.ts); Opus and IMA ADPCM are described, not decoded.
 */

import { FormatError, Rd, startsWithTag, MAX_ITEMS } from './bytes';
import type { ContainerItem, DecodedAudio } from './decoded';
import { checkSize, decodeWithWebAudio, type PcmClip } from './pcm';
import { codecName, decodeWav, parseFmt, riffChunks } from './wav';
import { wemLoop, wemOggCandidates } from './wwiseVorbis';

interface WemInfo { codec: string; tag: number; rate: number; channels: number; frames: number | null; playable: boolean; vorbis: boolean }

function wemInfo(bytes: Uint8Array): WemInfo {
    if (!startsWithTag(bytes, 'RIFF') || !startsWithTag(bytes, 'WAVE', 8)) throw new FormatError('not a WEM');
    const rd = new Rd(bytes, true);
    const chunks = riffChunks(bytes, 12, bytes.length);
    const fc = chunks.find(c => c.id === 'fmt ');
    if (!fc) throw new FormatError('no fmt chunk');
    const fmt = parseFmt(bytes, fc.start, fc.size);
    const data = chunks.find(c => c.id === 'data');
    let frames: number | null = null;
    const pcm = fmt.tag === 1 || fmt.tag === 0xfffe;
    const fact = chunks.find(c => c.id === 'fact');
    if (pcm && data && fmt.blockAlign > 0) frames = Math.floor(data.size / fmt.blockAlign);
    else if (fact && fact.size >= 4) frames = rd.u32(fact.start);
    else if (fmt.tag === 0xffff || fmt.tag === 0x3039 || fmt.tag === 0x3040) {
        const vorb = chunks.find(c => c.id === 'vorb');
        const at = vorb ? vorb.start : fc.start + 0x18;
        if (at + 4 <= bytes.length) {
            const n = rd.u32(at);
            if (n > 0 && n / fmt.sampleRate < 86400) frames = n;
        }
    }
    return {
        codec: fmt.tag === 2 || fmt.tag === 0x69 ? 'Wwise IMA ADPCM' : codecName(fmt.tag), tag: fmt.tag, rate: fmt.sampleRate, channels: fmt.channels, frames,
        playable: pcm, vorbis: fmt.tag === 0xffff,
    };
}

/**
 * Wwise Vorbis to PCM: the stream is rebuilt as Ogg Vorbis in more than one way (which codebook
 * library, whether the packets were modified) and the first rebuild the browser's decoder accepts wins.
 */
async function decodeWemVorbis(bytes: Uint8Array): Promise<PcmClip> {
    let lastError: unknown = new FormatError('no decodable rebuild');
    for await (const ogg of wemOggCandidates(bytes)) {
        try {
            const clip = await decodeWithWebAudio(ogg);
            checkSize(clip.channels[0]?.length ?? 0, clip.channels.length);
            const loop = wemLoop(bytes);
            if (loop) {
                // The browser resamples to its own rate; the loop points follow.
                const k = clip.sampleRate / loop.sampleRate;
                clip.loopStart = Math.round(loop.start * k);
                clip.loopEnd = Math.round(loop.end * k);
            }
            return clip;
        } catch (e) { lastError = e; }
    }
    throw lastError;
}

export function describeWem(bytes: Uint8Array): DecodedAudio {
    const w = wemInfo(bytes);
    const info: [string, string][] = [['codec', w.codec], ['sampleRate', `${w.rate} Hz`], ['channels', String(w.channels)]];
    if (w.frames !== null) info.push(['frames', String(w.frames)]);
    if (w.vorbis) return { format: 'Wwise WEM', info, loadClip: () => decodeWemVorbis(bytes), notes: ['wwiseVorbisRebuilt'] };
    if (!w.playable) return { format: 'Wwise WEM', info, notes: ['wwiseNotDecoded'] };
    return { format: 'Wwise WEM', info, clip: decodeWav(bytes).clip, notes: [] };
}

const HIRC_TYPES: Record<number, string> = {
    1: 'Settings', 2: 'Sound', 3: 'Action', 4: 'Event', 5: 'Random/Sequence container', 6: 'Switch container', 7: 'Actor-mixer', 8: 'Bus',
    9: 'Blend container', 10: 'Music segment', 11: 'Music track', 12: 'Music switch', 13: 'Music playlist', 14: 'Attenuation', 15: 'DialogueEvent',
    16: 'Motion bus', 17: 'Motion FX', 18: 'Effect', 19: 'Aux bus', 20: 'LFO', 21: 'Envelope', 22: 'Audio device', 23: 'Time modulator',
};

export function describeBnk(bytes: Uint8Array): DecodedAudio {
    if (!startsWithTag(bytes, 'BKHD')) throw new FormatError('not a Wwise SoundBank');
    const rd = new Rd(bytes, true);
    const info: [string, string][] = [];
    const items: ContainerItem[] = [];
    const chunks: { id: string; start: number; size: number }[] = [];
    for (let p = 0; p + 8 <= bytes.length && chunks.length < 64;) {
        const id = rd.tag(p), size = rd.u32(p + 4);
        chunks.push({ id, start: p + 8, size: Math.min(size, Math.max(0, bytes.length - p - 8)) });
        p += 8 + size;
    }
    const bkhd = chunks.find(c => c.id === 'BKHD');
    if (bkhd && bkhd.size >= 8) { info.push(['bankVersion', String(rd.u32(bkhd.start))], ['bankId', String(rd.u32(bkhd.start + 4))]); }
    info.push(['chunks', chunks.map(c => c.id).join(' ')]);
    const didx = chunks.find(c => c.id === 'DIDX'), data = chunks.find(c => c.id === 'DATA');
    if (didx && data) {
        const n = Math.min(Math.floor(didx.size / 12), MAX_ITEMS * 4);
        for (let i = 0; i < n; i++) {
            const at = didx.start + i * 12;
            const id = rd.u32(at), off = rd.u32(at + 4), size = rd.u32(at + 8);
            const from = data.start + off, to = Math.min(bytes.length, from + size);
            if (from >= to) continue;
            const part = bytes.subarray(from, to);
            try {
                const w = wemInfo(part);
                items.push({
                    id: String(id), name: String(id), codec: w.codec, sampleRate: w.rate, channels: w.channels, size: part.length,
                    seconds: w.frames !== null ? w.frames / w.rate : null,
                    decode: w.playable ? () => decodeWav(part).clip : w.vorbis ? () => decodeWemVorbis(part) : undefined,
                });
            } catch {
                items.push({ id: String(id), name: String(id), codec: '?', sampleRate: 0, channels: 0, seconds: null, size: part.length });
            }
        }
    }
    const hirc = chunks.find(c => c.id === 'HIRC');
    if (hirc && hirc.size >= 4) {
        const count = rd.u32(hirc.start);
        const tally = new Map<number, number>();
        let p = hirc.start + 4;
        for (let i = 0; i < Math.min(count, 200000) && p + 5 <= hirc.start + hirc.size; i++) {
            const type = rd.u8(p), size = rd.u32(p + 1);
            tally.set(type, (tally.get(type) ?? 0) + 1);
            p += 5 + size;
        }
        info.push(['objects', String(count)]);
        for (const [t, n] of [...tally].sort((a, b) => a[0] - b[0])) info.push([`  ${HIRC_TYPES[t] ?? `type ${t}`}`, String(n)]);
    }
    return { format: 'Wwise SoundBank', info, items, notes: [] };
}
