/**
 * DLS (Downloadable Sounds, RIFF `DLS `) and GigaStudio `.gig` (the same RIFF with its own
 * extensions). `lins` holds the instruments, each with regions (key/velocity range and a wave
 * link); `wvpl` holds the waves; `ptbl` maps a link's index to an offset in the wave pool.
 * A .gig's waves may be stored in GigaStudio's compressed form (gig.ts decodes it); its regions
 * split into dimension regions (velocity, layer, ...), one wave each.
 */

import { FormatError, Rd, cstring, startsWithTag, MAX_ITEMS } from './bytes';
import { type Bank, type BankNode, type BankSample, type BankZone, keyRangeText } from './bankModel';
import { decodeGigWave, readGigDimensions } from './gig';
import { checkSize, deinterleave, type PcmClip } from './pcm';
import { parseFmt, riffChunks, codecName, type RiffChunk } from './wav';

interface Wave { name: string; offset: number; fmt: ReturnType<typeof parseFmt> | null; data: RiffChunk | null; ewav: RiffChunk | null; loop?: [number, number]; unity?: number }

function infoName(bytes: Uint8Array, list: RiffChunk): string {
    for (const c of riffChunks(bytes, list.start + 4, list.start + list.size)) {
        if (c.id === 'LIST' && c.form === 'INFO') {
            for (const k of riffChunks(bytes, c.start + 4, c.start + c.size)) if (k.id === 'INAM') return cstring(bytes, k.start, k.size);
        }
    }
    return '';
}

/** A wave's `smpl` chunk: unity note and the first loop (end is inclusive). */
function readSmpl(rd: Rd, c: RiffChunk): { unity: number; loop?: [number, number] } {
    if (c.size < 36) return { unity: 60 };
    const unity = rd.u32(c.start + 12);
    if (rd.u32(c.start + 28) > 0 && c.size >= 60) {
        const a = rd.u32(c.start + 44), b = rd.u32(c.start + 48);
        return { unity, loop: b > a ? [a, b + 1] : undefined };
    }
    return { unity };
}

/** `wsmp`: unity note and the first loop (start, length). */
function readWsmp(rd: Rd, c: RiffChunk): { unity: number; loop?: [number, number] } {
    const cb = rd.u32(c.start);
    const unity = rd.u16(c.start + 4);
    const loops = rd.u32(c.start + 16);
    if (loops > 0 && c.size >= cb + 16) {
        const l = c.start + cb;
        const start = rd.u32(l + 8), len = rd.u32(l + 12);
        return { unity, loop: len > 1 ? [start, start + len] : undefined };
    }
    return { unity };
}

export function parseDls(bytes: Uint8Array, family: 'dls' | 'gig'): Bank {
    if (!startsWithTag(bytes, 'RIFF') || !startsWithTag(bytes, 'DLS ', 8)) throw new FormatError('not a DLS file');
    const rd = new Rd(bytes, true);
    const top = riffChunks(bytes, 12, bytes.length);
    const lins = top.find(c => c.id === 'LIST' && c.form === 'lins');
    const wvpl = top.find(c => c.id === 'LIST' && c.form === 'wvpl');
    const ptbl = top.find(c => c.id === 'ptbl');
    const vers = top.find(c => c.id === 'vers');
    const info: [string, string][] = [];
    const rootInfo = top.find(c => c.id === 'LIST' && c.form === 'INFO');
    if (rootInfo) {
        const keys: Record<string, string> = { INAM: 'name', ICOP: 'copyright', IENG: 'engineer', ISFT: 'tool', ICMT: 'comment', ICRD: 'date' };
        for (const k of riffChunks(bytes, rootInfo.start + 4, rootInfo.start + rootInfo.size)) {
            if (keys[k.id]) info.push([keys[k.id], cstring(bytes, k.start, Math.min(k.size, 4096))]);
        }
    }
    if (vers && vers.size >= 8) info.push(['version', `${rd.u16(vers.start + 2)}.${rd.u16(vers.start)}.${rd.u16(vers.start + 6)}.${rd.u16(vers.start + 4)}`]);

    // Waves, keyed by their offset from the first byte after `wvpl`'s form type.
    const waves: Wave[] = [];
    const waveByOffset = new Map<number, number>();
    if (wvpl) {
        const base = wvpl.start + 4;
        for (const c of riffChunks(bytes, base, wvpl.start + wvpl.size)) {
            if (c.id !== 'LIST' || c.form !== 'wave' || waves.length >= MAX_ITEMS * 4) continue;
            const w: Wave = { name: infoName(bytes, c), offset: c.start - 8 - base, fmt: null, data: null, ewav: null };
            for (const k of riffChunks(bytes, c.start + 4, c.start + c.size)) {
                if (k.id === 'fmt ') w.fmt = parseFmt(bytes, k.start, k.size);
                else if (k.id === 'data') w.data = k;
                else if (k.id === 'eWAV') w.ewav = k;
                else if (k.id === 'smpl' && family === 'gig' && !w.loop) { const m = readSmpl(rd, k); w.unity = m.unity; w.loop = m.loop; }
                else if (k.id === 'wsmp' && k.size >= 20) { const s = readWsmp(rd, k); w.unity = s.unity; w.loop = s.loop; }
            }
            waveByOffset.set(w.offset, waves.length);
            waves.push(w);
        }
    }
    // The cue table lists the same offsets in link order.
    const cues: number[] = [];
    if (ptbl && ptbl.size >= 8) {
        const cb = rd.u32(ptbl.start), n = rd.u32(ptbl.start + 4);
        for (let i = 0; i < Math.min(n, 100000) && ptbl.start + cb + i * 4 + 4 <= ptbl.start + ptbl.size; i++) cues.push(rd.u32(ptbl.start + cb + i * 4));
    }

    const samples: BankSample[] = waves.map((w, i) => {
        const f = w.fmt;
        const bits = f?.bits ?? 0;
        const pcm = !!f && f.tag === 1 && (bits === 8 || bits === 16 || bits === 24) && !!w.data;
        const gigPacked = family === 'gig' && !!w.ewav && !!w.data && !!f && (bits === 16 || bits === 24) && f.channels >= 1 && f.channels <= 2;
        const playable = family === 'dls' ? pcm : gigPacked || (pcm && bits !== 8);
        const frames = f && w.data && !w.ewav && f.blockAlign > 0 ? Math.floor(w.data.size / f.blockAlign) : 0;
        const s: BankSample = {
            id: i, name: w.name || `wave ${i}`, sampleRate: f?.sampleRate ?? 0, frames,
            codec: f ? `${codecName(f.tag)}${f.tag === 1 ? ` ${bits}-bit` : ''}${f.channels > 1 ? ` x${f.channels}` : ''}${w.ewav ? ' (gig packed)' : ''}` : '?',
            rootKey: w.unity, loop: w.loop,
        };
        if (playable && f && w.data) {
            const data = w.data;
            s.load = async (): Promise<PcmClip> => {
                if (gigPacked && w.ewav) return decodeGigWave(bytes, data, w.ewav, f, w.loop);
                const enc = bits === 8 ? 'u8' : bits === 16 ? 's16' : 's24';
                const ch = deinterleave(bytes, data.start, data.start + data.size, enc, f.channels, true);
                checkSize(ch[0]?.length ?? 0, ch.length);
                return { sampleRate: f.sampleRate, channels: ch, loopStart: w.loop?.[0], loopEnd: w.loop?.[1] };
            };
        }
        return s;
    });

    // Instruments and their regions.
    const tree: BankNode[] = [];
    const zones: BankZone[] = [];
    const major = vers && vers.size >= 8 ? rd.u16(vers.start + 2) : 3;
    if (lins) {
        for (const ins of riffChunks(bytes, lins.start + 4, lins.start + lins.size)) {
            if (ins.id !== 'LIST' || ins.form !== 'ins ' || tree.length >= MAX_ITEMS) continue;
            const parts = riffChunks(bytes, ins.start + 4, ins.start + ins.size);
            const insh = parts.find(c => c.id === 'insh');
            const bank = insh && insh.size >= 12 ? rd.u32(insh.start + 4) : 0;
            const program = insh && insh.size >= 12 ? rd.u32(insh.start + 8) : 0;
            const kids: BankNode[] = [];
            const lrgn = parts.find(c => c.id === 'LIST' && c.form === 'lrgn');
            if (lrgn) {
                for (const rgn of riffChunks(bytes, lrgn.start + 4, lrgn.start + lrgn.size)) {
                    if (rgn.id !== 'LIST' || (rgn.form !== 'rgn ' && rgn.form !== 'rgn2')) continue;
                    const rp = riffChunks(bytes, rgn.start + 4, rgn.start + rgn.size);
                    const h = rp.find(c => c.id === 'rgnh');
                    const link = rp.find(c => c.id === 'wlnk');
                    let sid: number | undefined;
                    if (link && link.size >= 12) {
                        const idx = rd.u32(link.start + 8);
                        const off = cues[idx];
                        sid = off === undefined ? undefined : waveByOffset.get(off);
                    }
                    const lo = h && h.size >= 4 ? rd.u16(h.start) : 0, hi = h && h.size >= 4 ? rd.u16(h.start + 2) : 127;
                    const vlo = h && h.size >= 8 ? rd.u16(h.start + 4) : 0, vhi = h && h.size >= 8 ? rd.u16(h.start + 6) : 127;
                    const keyText = keyRangeText(Math.min(127, lo), Math.min(127, hi));
                    const k0 = Math.min(127, lo), k1 = Math.min(127, hi);
                    const lnk = family === 'gig' ? rp.find(c => c.id === '3lnk') : undefined;
                    const dr = lnk ? readGigDimensions(rd, lnk.start, lnk.size, major) : null;
                    if (dr && dr.regions.length) {
                        // The unity note of each dimension region sits in its own `wsmp` (3prg > 3ewl).
                        const roots: (number | undefined)[] = [];
                        const prg = rp.find(c => c.id === 'LIST' && c.form === '3prg');
                        if (prg) {
                            for (const ewl of riffChunks(bytes, prg.start + 4, prg.start + prg.size)) {
                                if (ewl.id !== 'LIST' || ewl.form !== '3ewl') continue;
                                const ws = riffChunks(bytes, ewl.start + 4, ewl.start + ewl.size).find(c => c.id === 'wsmp' && c.size >= 20);
                                roots.push(ws ? readWsmp(rd, ws).unity : undefined);
                            }
                        }
                        const children: BankNode[] = [];
                        dr.regions.forEach((d, i) => {
                            if (d.zones.some(z => z.zone >= z.zones)) return;
                            const off = cues[d.poolIndex];
                            const id = off === undefined ? undefined : waveByOffset.get(off);
                            const vel = dr.dims.some(x => x.id === 0x82);
                            children.push({
                                label: id !== undefined ? samples[id].name : '(no wave)',
                                meta: d.zones.map(z => `${z.dim} ${z.zone + 1}/${z.zones}`).join(' · ') + (vel ? ` · v${d.velocity[0]}-${d.velocity[1]}` : ''),
                                sampleId: id,
                            });
                            if (id !== undefined) zones.push({ lo: k0, hi: k1, vlo: d.velocity[0], vhi: d.velocity[1], sampleId: id, rootKey: roots[i] });
                        });
                        kids.push({ label: keyText, meta: dr.dims.map(x => `${x.name}×${x.zones}`).join(' · '), children });
                        continue;
                    }
                    kids.push({
                        label: sid !== undefined ? samples[sid].name : '(no wave)',
                        meta: `${keyText}${vlo > 0 || vhi < 127 ? ` v${vlo}-${vhi}` : ''}`,
                        sampleId: sid,
                    });
                    if (sid !== undefined) zones.push({ lo: k0, hi: k1, vlo: Math.min(127, vlo), vhi: Math.min(127, vhi), sampleId: sid });
                }
            }
            const drum = (bank & 0x80000000) !== 0;
            tree.push({
                label: infoName(bytes, ins) || `instrument ${tree.length}`,
                meta: `${drum ? 'drum ' : ''}${(bank >>> 8) & 0x7f}:${program & 0x7f} · ${kids.length}`,
                children: kids,
            });
        }
    }
    info.push(['instruments', String(tree.length)], ['waves', String(waves.length)]);
    const notes = family === 'gig' ? ['gigPlain'] : [];
    return { family, info, tree, treeKind: 'instruments', samples, notes, zones };
}
