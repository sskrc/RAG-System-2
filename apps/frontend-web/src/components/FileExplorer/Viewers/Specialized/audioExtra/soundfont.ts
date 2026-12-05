/**
 * SoundFont 2 / 3 (RIFF `sfbk`).
 *
 *   INFO  names and version        sdta/smpl  16-bit samples (sf3: Ogg Vorbis, per sample)
 *   pdta  phdr pbag pgen  presets  inst ibag igen  instruments  shdr  samples
 *
 * A preset's zones point at instruments (generator 41), an instrument's zones at samples
 * (generator 53); generators 43 and 44 carry the key and velocity ranges.
 * https://www.synthfont.com/sfspec24.pdf
 */

import { FormatError, Rd, cstring, startsWithTag, MAX_ITEMS } from './bytes';
import { type Bank, type BankNode, type BankSample, keyRangeText } from './bankModel';
import { checkSize, decodeWithWebAudio, type PcmClip } from './pcm';
import { riffChunks, type RiffChunk } from './wav';

const GEN_KEY_RANGE = 43, GEN_VEL_RANGE = 44, GEN_INSTRUMENT = 41, GEN_SAMPLE_ID = 53, GEN_ROOT_KEY = 58;

interface Zone { keyLo: number; keyHi: number; velLo: number; velHi: number; ref: number | null; rootKey: number | null }

const INFO_NAMES: Record<string, string> = {
    INAM: 'name', isng: 'engine', IENG: 'engineer', ICRD: 'date', ISFT: 'tool', ICOP: 'copyright', ICMT: 'comment', IPRD: 'product', irom: 'rom',
};

/** Zones of one preset or instrument: its bag range, with the generators that name a range or a reference. */
function zonesOf(
    gens: { oper: number; lo: number; hi: number; amount: number }[], bags: number[], from: number, to: number, refOper: number,
): Zone[] {
    const zones: Zone[] = [];
    for (let b = from; b < to && b + 1 < bags.length; b++) {
        const z: Zone = { keyLo: 0, keyHi: 127, velLo: 0, velHi: 127, ref: null, rootKey: null };
        for (let g = bags[b]; g < bags[b + 1] && g < gens.length; g++) {
            const gen = gens[g];
            if (gen.oper === GEN_KEY_RANGE) { z.keyLo = gen.lo; z.keyHi = gen.hi; }
            else if (gen.oper === GEN_VEL_RANGE) { z.velLo = gen.lo; z.velHi = gen.hi; }
            else if (gen.oper === GEN_ROOT_KEY) z.rootKey = gen.amount;
            else if (gen.oper === refOper) z.ref = gen.amount;
        }
        zones.push(z);
    }
    return zones;
}

export function parseSoundFont(bytes: Uint8Array): Bank {
    if (!startsWithTag(bytes, 'RIFF') || !startsWithTag(bytes, 'sfbk', 8)) throw new FormatError('not a SoundFont');
    const rd = new Rd(bytes, true);
    const top = riffChunks(bytes, 12, bytes.length);
    const find = (form: string) => top.find(c => c.id === 'LIST' && c.form === form);
    const info = find('INFO'), sdta = find('sdta'), pdta = find('pdta');
    if (!pdta) throw new FormatError('no pdta list (file too large to read whole, or damaged)');
    const sub = (list: RiffChunk | undefined) => (list ? riffChunks(bytes, list.start + 4, list.start + list.size) : []);
    const pd = new Map(sub(pdta).map(c => [c.id, c]));
    const need = (id: string) => {
        const c = pd.get(id);
        if (!c) throw new FormatError(`no ${id} chunk`);
        return c;
    };

    const rows = (c: RiffChunk, size: number) => Math.max(0, Math.floor(c.size / size));
    const gensOf = (c: RiffChunk) => {
        const out: { oper: number; lo: number; hi: number; amount: number }[] = [];
        for (let i = 0; i < rows(c, 4); i++) {
            const at = c.start + i * 4;
            out.push({ oper: rd.u16(at), lo: bytes[at + 2], hi: bytes[at + 3], amount: rd.u16(at + 2) });
        }
        return out;
    };
    const bagsOf = (c: RiffChunk) => Array.from({ length: rows(c, 4) }, (_, i) => rd.u16(c.start + i * 4));

    const pgen = gensOf(need('pgen')), pbag = bagsOf(need('pbag'));
    const igen = gensOf(need('igen')), ibag = bagsOf(need('ibag'));
    const phdr = need('phdr'), inst = need('inst'), shdr = need('shdr');

    // The version and the Ogg flag: sf3 sample records carry type bit 0x10.
    const smpl = sdta ? sub(sdta).find(c => c.id === 'smpl') : undefined;
    const infoRows: [string, string][] = [];
    let major = 2, minor = 0;
    for (const c of sub(info)) {
        if (c.id === 'ifil' && c.size >= 4) { major = rd.u16(c.start); minor = rd.u16(c.start + 2); }
        else if (INFO_NAMES[c.id]) infoRows.push([INFO_NAMES[c.id], cstring(bytes, c.start, Math.min(c.size, 4096))]);
    }
    infoRows.unshift(['version', `${major}.${String(minor).padStart(2, '0')}`]);

    // Samples.
    const samples: BankSample[] = [];
    const nSamples = Math.max(0, rows(shdr, 46) - 1); // the last record is the EOS terminator
    for (let i = 0; i < Math.min(nSamples, MAX_ITEMS * 4); i++) {
        const at = shdr.start + i * 46;
        const start = rd.u32(at + 20), end = rd.u32(at + 24), sLoop = rd.u32(at + 28), eLoop = rd.u32(at + 32);
        const rate = rd.u32(at + 36);
        const type = rd.u16(at + 44);
        const ogg = (type & 0x10) !== 0;
        const frames = ogg ? 0 : Math.max(0, end - start);
        const loopRel: [number, number] | undefined = ogg
            ? (eLoop > sLoop ? [sLoop, eLoop] : undefined)
            : (eLoop > sLoop + 1 && sLoop >= start ? [sLoop - start, eLoop - start] : undefined);
        const s: BankSample = {
            id: i, name: cstring(bytes, at, 20), sampleRate: rate, frames,
            codec: ogg ? 'Ogg Vorbis' : (type & 0x8000) ? 'ROM' : '16-bit',
            rootKey: bytes[at + 40] <= 127 ? bytes[at + 40] : undefined, loop: loopRel,
        };
        if (smpl && !(type & 0x8000)) {
            const base = smpl.start;
            s.load = async (): Promise<PcmClip> => {
                if (ogg) {
                    const a = base + start, b = base + end;
                    if (b > bytes.length || b <= a) throw new FormatError('sample out of range');
                    const clip = await decodeWithWebAudio(bytes.subarray(a, b));
                    const k = rate > 0 ? clip.sampleRate / rate : 1;
                    if (loopRel) { clip.loopStart = Math.round(loopRel[0] * k); clip.loopEnd = Math.round(loopRel[1] * k); }
                    return clip;
                }
                const a = base + start * 2, n = Math.min(frames, Math.floor((bytes.length - a) / 2));
                checkSize(n, 1);
                const data = new Float32Array(n);
                for (let k = 0; k < n; k++) data[k] = rd.s16(a + k * 2) / 32768;
                return { sampleRate: rate || 44100, channels: [data], loopStart: loopRel?.[0], loopEnd: loopRel?.[1] };
            };
        }
        samples.push(s);
    }

    // Instruments.
    const nInst = Math.max(0, rows(inst, 22) - 1);
    const instNodes: BankNode[] = [];
    for (let i = 0; i < Math.min(nInst, MAX_ITEMS); i++) {
        const at = inst.start + i * 22;
        const zones = zonesOf(igen, ibag, rd.u16(at + 20), rd.u16(at + 22 + 20), GEN_SAMPLE_ID);
        const kids: BankNode[] = [];
        zones.forEach((z) => {
            if (z.ref === null) return;
            const s = samples[z.ref];
            kids.push({
                label: s?.name ?? `#${z.ref}`,
                meta: `${keyRangeText(z.keyLo, z.keyHi)}${z.velLo > 0 || z.velHi < 127 ? ` v${z.velLo}-${z.velHi}` : ''}`,
                sampleId: s ? z.ref : undefined,
            });
        });
        instNodes.push({ label: cstring(bytes, at, 20), meta: `${kids.length}`, children: kids });
    }

    // Presets.
    const tree: BankNode[] = [];
    const nPresets = Math.max(0, rows(phdr, 38) - 1);
    for (let i = 0; i < Math.min(nPresets, MAX_ITEMS); i++) {
        const at = phdr.start + i * 38;
        const zones = zonesOf(pgen, pbag, rd.u16(at + 24), rd.u16(at + 38 + 24), GEN_INSTRUMENT);
        const kids: BankNode[] = [];
        for (const z of zones) {
            if (z.ref === null || !instNodes[z.ref]) continue;
            const node = instNodes[z.ref];
            kids.push({ ...node, meta: `${keyRangeText(z.keyLo, z.keyHi)} · ${node.meta ?? ''}` });
        }
        tree.push({ label: cstring(bytes, at, 20), meta: `${rd.u16(at + 22)}:${rd.u16(at + 20)}`, children: kids });
    }

    const notes: string[] = [];
    if (!smpl) notes.push('noSampleData');
    if (nSamples > MAX_ITEMS * 4) notes.push('sampleCap');
    return { family: major >= 3 ? 'sf3' : 'sf2', info: infoRows, tree, treeKind: 'presets', samples, notes };
}
