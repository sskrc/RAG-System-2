/* The PMD engine as the Worker runs it: the real WASM (apps/fm-audio/pmd's build) under PmdCore and
   EngineSession, in Node. The bundle is built, not committed (public/libs/fm-audio/ is git-ignored,
   docs/fm-audio.md): where it has not been built these are skipped, and the Python test that runs
   scripts/fm-audio/pmd-test/ says the same for the engine itself. The songs are the CC0 ones of
   scripts/fm-audio/pmd-test/fixtures/. */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { EngineSession } from '../engineSession';
import { PmdCore, type PmdModule } from '../pmdCore';
import { PMD_TRACK, decodePmdState, decodePmdTone } from '../pmdState';
import { BLOCK_FRAMES, type PcmMessage, type WorkerEvent } from '../engine-protocol';
import { FmEngineError } from '../engineCore';

const here = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const ENGINE_DIR = here('../../../../../../../public/libs/fm-audio/engines/pmd/');
const FIXTURES = here('../../../../../../../../../scripts/fm-audio/pmd-test/fixtures/');
/** The hashes of the cores: golden.json is libopna's (98fmplayer's own chip), golden-ymfm.json has the ymfm cores (the default is "ymfm"). */
const GOLDEN = here('../../../../../../../../../scripts/fm-audio/pmd-test/golden.json');
const GOLDEN_YMFM = here('../../../../../../../../../scripts/fm-audio/pmd-test/golden-ymfm.json');
const BUILT = fs.existsSync(path.join(ENGINE_DIR, 'pmd.wasm')) && fs.existsSync(path.join(FIXTURES, 'LOFI3.M2'));

const song = (name: string) => new Uint8Array(fs.readFileSync(path.join(FIXTURES, name)));
const RATE = 55467;

/** A new instance of the module as a Worker has it, in Node: the glue is built for the browser, so Node is made to look like a
    worker (as pmd-client.mjs does). One core takes five of the module's eight buffers, so each test has an instance of its own,
    as each Worker has. */
async function newCore(): Promise<PmdCore> {
    const g = globalThis as Record<string, unknown>;
    g.WorkerGlobalScope ??= class {};
    g.self ??= globalThis;
    g.location ??= { href: pathToFileURL(ENGINE_DIR).href };
    const glue = (await import(/* @vite-ignore */ pathToFileURL(path.join(ENGINE_DIR, 'pmd.mjs')).href)) as { default: (o: object) => Promise<PmdModule> };
    return new PmdCore(await glue.default({ wasmBinary: fs.readFileSync(path.join(ENGINE_DIR, 'pmd.wasm')) }));
}

function harness(core: PmdCore) {
    const events: WorkerEvent[] = [];
    const pcm: Extract<PcmMessage, { type: 'pcm' }>[] = [];
    // as postMessage does: what carries a transfer list is received as a copy, and the sender's buffers are detached
    const received = <T>(message: T, transfer?: Transferable[]): T => (transfer?.length ? structuredClone(message, { transfer }) : message);
    const session = new EngineSession(core, { post: (e, transfer) => events.push(received(e, transfer)) });
    session.setPcm({ post: (m, transfer) => { const got = received(m, transfer); if (got.type === 'pcm') pcm.push(got); } });
    const drain = () => { let n = 0; while (session.step()) if (++n > 100000) throw new Error('never idle'); };
    /** Plays as it makes: credits what was made, until `frames` frames of the current epoch exist. */
    const play = (epoch: number, frames: number) => {
        for (let guard = 0; guard < 300; guard++) {
            drain();
            const made = pcm.filter((m) => m.epoch === epoch).reduce((n, m) => n + m.frames, 0);
            if (made >= frames || events.some((e) => e.type === 'error' || e.type === 'end' || e.type === 'load-failed')) return;
            session.handleConsumed({ type: 'consumed', epoch, frame: pcm.filter((m) => m.epoch === epoch).at(-1)!.startFrame + BLOCK_FRAMES });
        }
    };
    const pcmOf = (epoch: number): Int16Array => {
        const blocks = pcm.filter((m) => m.epoch === epoch);
        const out = new Int16Array(blocks.reduce((n, m) => n + m.frames, 0) * 2);
        let at = 0;
        for (const b of blocks) { out.set(new Int16Array(b.pcm), at); at += b.frames * 2; }
        return out;
    };
    return { events, pcm, session, drain, play, pcmOf };
}

const sha = (samples: Int16Array) => crypto.createHash('sha256').update(Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength)).digest('hex');

describe.skipIf(!BUILT)('the PMD engine under the session (the real WASM)', () => {
    let whole: Int16Array;
    beforeAll(async () => {
        // 30 s of LOFI3, as the stream makes it
        const h = harness(await newCore());
        h.session.handle({ type: 'load', epoch: 1, song: song('LOFI3.M2'), files: [], loops: 100 });
        h.play(1, Math.round(30 * RATE));
        whole = h.pcmOf(1).subarray(0, Math.round(30 * RATE) * 2);
    }, 60000);

    it('makes the sound the engine\'s golden is, on the default core (ymfm; the blocks of the stream add up to the continuous render)', async () => {
        const golden = JSON.parse(fs.readFileSync(GOLDEN_YMFM, 'utf8')) as Record<string, Record<string, string>>;
        expect(whole.length).toBe(Math.round(30 * RATE) * 2);
        expect(sha(whole)).toBe(golden.ymfm['lofi3-30s']);
    });

    it('plays on the core the load asks for: libopna\'s bytes are the reference port\'s golden, and the song says what it plays on', async () => {
        const h = harness(await newCore());
        h.session.handle({ type: 'load', epoch: 1, song: song('LOFI3.M2'), files: [], core: { chip: 'libopna' }, loops: 100 });
        h.play(1, Math.round(30 * RATE));
        const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8')) as Record<string, string>;
        expect(sha(h.pcmOf(1).subarray(0, Math.round(30 * RATE) * 2))).toBe(golden['lofi3-30s']);
        const loaded = h.events.find((e) => e.type === 'loaded') as Extract<WorkerEvent, { type: 'loaded' }>;
        expect(loaded.info.core).toEqual({ chip: 'libopna', ssg: 'libopna' });
    }, 60000);

    it('says the core a song plays on (the default is ymfm with libopna\'s SSG), asks for another, and keeps it for the loads after', async () => {
        const core = await newCore();
        expect(core.load(song('LOFI3.M2'), [], undefined).core).toEqual({ chip: 'ymfm', ssg: 'libopna' });
        expect(core.load(song('LOFI3.M2'), [], undefined, { ssg: 'ymfm' }).core).toEqual({ chip: 'ymfm', ssg: 'ymfm' });
        // a load that names no core leaves what is set: the loads of a seek and of a file that came late do not name one
        expect(core.load(song('LOFI3.M2'), [], undefined).core).toEqual({ chip: 'ymfm', ssg: 'ymfm' });
        // libopna's chip takes libopna's SSG whatever the SSG was
        expect(core.load(song('LOFI3.M2'), [], undefined, { chip: 'libopna' }).core).toEqual({ chip: 'libopna', ssg: 'libopna' });
        expect(core.load(song('LOFI3.M2'), [], undefined, { chip: 'ymfm', ssg: 'libopna' }).core).toEqual({ chip: 'ymfm', ssg: 'libopna' });
        // ymfm's SSG on libopna's chip is no core: the engine refuses it, and the load is refused with it
        try {
            core.load(song('LOFI3.M2'), [], undefined, { chip: 'libopna', ssg: 'ymfm' });
            expect.unreachable();
        } catch (error) {
            expect((error as FmEngineError).code).toBe('arg');
        }
        // and the state of the engine is the one it had: a song loads again, on the core of the last good ask
        expect(core.load(song('LOFI3.M2'), [], undefined).core).toEqual({ chip: 'ymfm', ssg: 'libopna' });
    });

    it('the first load of a song names the core, the ones after it (a seek back reloads) do not, and the song plays on', async () => {
        const h = harness(await newCore());
        h.session.handle({ type: 'load', epoch: 1, song: song('LOFI3.M2'), files: [], core: { chip: 'libopna' }, loops: 100 });
        h.play(1, 3 * RATE);
        h.session.handle({ type: 'seek', epoch: 2, sec: 1 });
        h.play(2, BLOCK_FRAMES * 2);
        const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8')) as Record<string, string>;
        expect(golden['lofi3-30s']).toBeDefined();
        // the seek went back and loaded again with no core named: the sound there is still libopna's, the one of the load
        const at = RATE;
        const first = Array.from(h.pcmOf(2).subarray(0, BLOCK_FRAMES * 2));
        const again = harness(await newCore());
        again.session.handle({ type: 'load', epoch: 1, song: song('LOFI3.M2'), files: [], core: { chip: 'libopna' }, loops: 100 });
        again.play(1, 3 * RATE);
        expect(first).toEqual(Array.from(again.pcmOf(1).subarray(at * 2, (at + BLOCK_FRAMES) * 2)));
    }, 60000);

    it('reads the song: its text, its tones, the length it is measured at', async () => {
        const core = await newCore();
        const h = harness(core);
        h.session.handle({ type: 'load', epoch: 1, song: song('LOFI3.M2'), files: [], loops: 1 });
        h.drain();
        const loaded = h.events.find((e) => e.type === 'loaded') as Extract<WorkerEvent, { type: 'loaded' }>;
        expect(new TextDecoder('latin1').decode(loaded.info.text[0]!)).toBe('A Day at the Beach');
        expect(loaded.info.tones).toHaveLength(3);
        // @0 of LOFI3.MML: algorithm 0, feedback 7 (fm-music-viewer-f2a-2026-11-14.md)
        expect(decodePmdTone(loaded.info.tones[0])).toMatchObject({ alg: 0, fb: 7 });
        expect(loaded.info.companions).toEqual([]);
        expect(loaded.measure.result).toBe('loops');
        expect(loaded.measure.frames / RATE).toBeGreaterThan(102);
        expect(loaded.measure.frames / RATE).toBeLessThan(103.5);
    });

    it('seeks forward to the sound the continuous render has there, to the sample', async () => {
        const h = harness(await newCore());
        h.session.handle({ type: 'load', epoch: 1, song: song('LOFI3.M2'), files: [], loops: 100 });
        h.drain();
        const t0 = performance.now();
        h.session.handle({ type: 'seek', epoch: 2, sec: 20 });
        h.drain();
        const seekMs = performance.now() - t0;
        h.play(2, BLOCK_FRAMES * 3);
        const at = 20 * RATE;
        const got = h.pcmOf(2).subarray(0, BLOCK_FRAMES * 2);
        expect(Array.from(got)).toEqual(Array.from(whole.subarray(at * 2, (at + BLOCK_FRAMES) * 2)));
        expect(seekMs).toBeLessThan(10000);
    });

    it('seeks back to the sound the continuous render has there, to the sample', async () => {
        const h = harness(await newCore());
        h.session.handle({ type: 'load', epoch: 1, song: song('LOFI3.M2'), files: [], loops: 100 });
        h.play(1, 25 * RATE);
        h.session.handle({ type: 'seek', epoch: 2, sec: 4.5 });
        h.play(2, BLOCK_FRAMES * 3);
        const at = Math.round(4.5 * RATE);
        expect(Array.from(h.pcmOf(2).subarray(0, BLOCK_FRAMES * 2))).toEqual(Array.from(whole.subarray(at * 2, (at + BLOCK_FRAMES) * 2)));
    });

    it('gives the state of a block as objects: the tracks that play, the tempo, the loop count', async () => {
        const core = await newCore();
        const h = harness(core);
        h.session.handle({ type: 'load', epoch: 1, song: song('LOFI3.M2'), files: [], loops: 100 });
        h.play(1, 5 * RATE);
        const blocks = h.events.filter((e): e is Extract<WorkerEvent, { type: 'block' }> => e.type === 'block');
        const state = decodePmdState(blocks[Math.floor(blocks.length / 2)].state, core.layout);
        expect(state.playing).toBe(true);
        expect(state.tempo).toBe(40);
        expect(state.loopCount).toBe(0);
        expect(state.tracks.filter((t) => t.playing).length).toBe(7);
        expect(state.tracks[PMD_TRACK.FM1].tone).toBeGreaterThanOrEqual(0);
        expect(Math.max(...state.tracks.map((t) => t.level))).toBeGreaterThan(0);
        expect(state.fm).toHaveLength(6);
        expect(state.frames).toBeGreaterThan(0);
    });

    it('stops at the loop count the measure found, within a block', async () => {
        const core = await newCore();
        const h = harness(core);
        h.session.handle({ type: 'load', epoch: 1, song: song('LOFI3.M2'), files: [], loops: 1 });
        h.drain();
        const loaded = h.events.find((e) => e.type === 'loaded') as Extract<WorkerEvent, { type: 'loaded' }>;
        h.play(1, 10 ** 9);
        const end = h.events.find((e) => e.type === 'end') as Extract<WorkerEvent, { type: 'end' }>;
        expect(end).toBeDefined();
        // the measure is the length the song has at its first return to the loop point: within a tick or two, and the block
        expect(Math.abs(end.frame - loaded.measure.frames)).toBeLessThan(BLOCK_FRAMES + 2000);
    }, 60000);

    it('refuses what is not a song of the engine, and what is empty', async () => {
        const core = await newCore();
        expect(() => core.load(new Uint8Array([1, 2, 3, 4]), [], undefined)).toThrow(FmEngineError);
        expect(() => core.load(new Uint8Array(0), [], undefined)).toThrow(/size|-2/);
        try {
            core.load(song('CC0-FMP.OZI'), [], undefined);
        } catch (error) {
            expect((error as FmEngineError).code).toBe('format');
        }
    });

    it('refuses a call bigger than the engine takes', async () => {
        const core = await newCore();
        core.load(song('LOFI3.M2'), [], undefined);
        expect(() => core.render(core.renderMaxFrames + 1)).toThrow(FmEngineError);
        expect(() => core.skip(core.skipMaxFrames + 1)).toThrow(FmEngineError);
        expect(core.render(core.renderMaxFrames).length).toBe(core.renderMaxFrames * 2);
    });

    it('gives the names of the files a song asks for, and passes the files it is given (the ADPCM of the PPC is heard)', async () => {
        const core = await newCore();
        const without = core.load(ADPCM_SONG, [], undefined);
        expect(without.companions).toHaveLength(1);
        expect(without.companions[0]).toMatchObject({ slot: 0, status: 'needed' });
        expect(new TextDecoder('latin1').decode(without.companions[0].nameBytes)).toBe('TESTPPC');
        const quiet = Math.max(...Array.from(core.render(8192)).map(Math.abs));
        const withFile = core.load(ADPCM_SONG, [{ slot: 0, bytes: song('TESTPPC.PPC') }], undefined);
        expect(withFile.companions[0]).toMatchObject({ slot: 0, status: 'loaded' });
        const loud = Math.max(...Array.from(core.render(8192)).map(Math.abs));
        expect(loud).toBeGreaterThan(quiet * 3);
        // a file that is not what the slot takes is a status, not a failure of the song
        const broken = core.load(ADPCM_SONG, [{ slot: 0, bytes: new Uint8Array(2000) }], undefined);
        expect(broken.companions[0].status).toBe('broken');
    });
});

describe.skipIf(!BUILT)('what a song names besides a PPC, and the voice file (F2e-2)', () => {
    const named = (info: { companions: { slot: number; status: string; nameBytes: Uint8Array }[] }) => info.companions.map((c) => [c.slot, c.status, new TextDecoder('latin1').decode(c.nameBytes)]);
    /** ADPCM_SONG with the name of its file as the test says, of the same 7 bytes (the table of strings stays right). */
    const withName = (name: string) => {
        const bytes = Uint8Array.from(ADPCM_SONG);
        const start = Array.from(bytes).findIndex((_, i) => String.fromCharCode(...bytes.subarray(i, i + 7)) === 'TESTPPC');
        expect(start).toBeGreaterThan(0);
        for (let i = 0; i < 7; i++) bytes[start + i] = name.charCodeAt(i);
        return bytes;
    };

    it('says a P86 is named and not played, and takes no file for it', async () => {
        const core = await newCore();
        const info = core.load(withName('X.P86'.padEnd(7, ' ')), [{ slot: 0, bytes: song('TESTPPC.PPC') }], undefined);
        expect(named(info)).toEqual([[0, 'unsupported', 'X.P86']]);
        const plain = core.load(withName('XYZ.PPC'), [], undefined);
        expect(named(plain)).toEqual([[0, 'needed', 'XYZ']]);
    });

    it('says a song with notes in an FM part and no tone table has a voice file it cannot load: slot 4, unsupported, FF', async () => {
        const core = await newCore();
        // song-builder.mjs's buildToneless: the parts begin at 0x18; part A is a tempo, tone 1, a volume, a loop mark, a note, a rest and an end
        const toneless = hex('00180024002400240024002400240024002400240024002400fcc0ff01fd64f640180f188080');
        const info = core.load(toneless, [], undefined);
        expect(named(info)).toEqual([[4, 'unsupported', 'FF']]);
        expect(info.tones).toEqual([]);
    });
});

/** A song for the ADPCM channel that names a PPC (song-builder.mjs: part J, text.ppc 'TESTPPC'). */
const ADPCM_SONG = Uint8Array.from(Buffer.from('001a001a001a001a001a001a001a001a001a001b001a001a002b0080fcc0ff00fdc8f640180f18803d0040fe00ff5445535450504300616470636d0000002d0035003b003c000000', 'hex'));

/** A song of 480 tone sets and a one-tick note in a loop (scripts/fm-audio/pmd-test/hostile-worker.mjs, toneFlood): the driver does
    all the work it is allowed to in every tick, and the song never comes round, so the engine's own limit is what ends it. */
const FLOOD_PREFIX = '001b00e1031a001a001a001a001a001a001a001a001a001a00760580f6fcfa';
const FLOOD_TAIL = '400180' + '44ff'.repeat(200) + '80960540fe01010101017f7f7f001f1f1f1f0000000000000000070707070700ff0000000092059305940595050000';
const hex = (s: string) => Uint8Array.from(Buffer.from(s, 'hex'));
const FLOOD = hex(FLOOD_PREFIX + 'ff01'.repeat(480) + FLOOD_TAIL);
/** A song cut right after its loop mark (the loop point is the end of the file): the driver used to spin on it for ever. */
const CUT_AFTER_LOOP_MARK = hex('001b001a001a001a001a001a001a001a001a001a001a001a002b0080fcc0ff01fd64f6');

describe.skipIf(!BUILT)('hostile songs under the session (the real WASM)', () => {
    it('is a song the engine takes (the fixture is what it says it is)', async () => {
        expect(FLOOD.length).toBe(1441);
        const core = await newCore();
        expect(() => core.load(FLOOD, [], undefined)).not.toThrow();
    });

    it('cuts a song that does more work than its sound is worth: error stalled, within a block or two, in milliseconds', async () => {
        const h = harness(await newCore());
        h.session.handle({ type: 'load', epoch: 1, song: FLOOD, files: [], loops: 2 });
        const t0 = performance.now();
        h.play(1, 10 * RATE);
        const ms = performance.now() - t0;
        const error = h.events.find((e) => e.type === 'error') as Extract<WorkerEvent, { type: 'error' }>;
        expect(error).toMatchObject({ epoch: 1, code: 'stalled' });
        expect(h.events.filter((e) => e.type === 'block').length).toBeLessThan(5);
        expect(ms).toBeLessThan(2000);
    });

    it('measures it with a bounded answer (the length is not known), and a seek still ends', async () => {
        const core = await newCore();
        core.load(FLOOD, [], undefined);
        const t0 = performance.now();
        const measure = core.measure(1, 50000);
        expect(performance.now() - t0).toBeLessThan(2000);
        expect(measure.result).toBe('budget');
        const h = harness(await newCore());
        h.session.handle({ type: 'load', epoch: 1, song: FLOOD, files: [], loops: 1 });
        h.drain();
        h.session.handle({ type: 'seek', epoch: 2, sec: 30 });
        h.drain();
        expect(h.events.some((e) => e.type === 'seeked')).toBe(false);
        // (the song stalls in the first block it makes, so it is the load's epoch that the error is of; the seek then has no song to move)
        expect(h.events.find((e) => e.type === 'error')).toMatchObject({ code: 'stalled' });
    });

    it('plays a song that ends where its loop begins without spinning', async () => {
        const h = harness(await newCore());
        const t0 = performance.now();
        h.session.handle({ type: 'load', epoch: 1, song: CUT_AFTER_LOOP_MARK, files: [], loops: 1 });
        h.play(1, 2 * RATE);
        expect(performance.now() - t0).toBeLessThan(3000);
    });

    it('survives damaged songs: every one either loads and plays on or is refused, none hangs', async () => {
        const base = song('LOFI3.M2');
        let seed = 12345;
        const next = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32);
        const core = await newCore();
        let slowest = 0;
        for (let n = 0; n < 40; n++) {
            const damaged = base.slice();
            for (let k = 0; k < 1 + Math.floor(next() * 8); k++) damaged[Math.floor(next() * damaged.length)] = Math.floor(next() * 256);
            const t0 = performance.now();
            try {
                core.load(damaged, [], undefined);
                for (let b = 0; b < 8; b++) core.render(4096);
                core.measure(1, 50000);
            } catch (error) {
                expect(error).toBeInstanceOf(FmEngineError);
            }
            slowest = Math.max(slowest, performance.now() - t0);
        }
        expect(slowest).toBeLessThan(2000);
    }, 30000); // the 5 s of the default is for a quiet machine: 40 songs are 2 s of work, and a run of the whole suite shares the CPUs
});
