/* The KSS engine as the Worker runs it: the real WASM (apps/fm-audio/kss's build) under PmdCore (told its driver is 'kss' or 'kss-mbm') and
   EngineSession, in Node. The bundle is built, not committed (public/libs/fm-audio/, docs/fm-audio.md): where it has not been built these are
   skipped, and the Python test that runs scripts/fm-audio/kss-test/ says the same for the engine itself. The songs are made by that directory's
   song-builder.mjs (Z80 code of our own), and the sound is the reference's (golden-kss.json: libkss itself, natively). */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { EngineSession } from '../engineSession';
import { PmdCore, type KssModule } from '../pmdCore';
import { BLOCK_FRAMES, type PcmMessage, type WorkerEvent } from '../engine-protocol';
import { FmEngineError } from '../engineCore';
import { createKssView, decodeKssFrame, kssMaskFor, kssSongText } from '../kssView';

const here = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const ENGINE_DIR = here('../../../../../../../public/libs/fm-audio/engines/kss/');
const KSS_TEST = here('../../../../../../../../../scripts/fm-audio/kss-test/');
const BUILT = fs.existsSync(path.join(ENGINE_DIR, 'kss.wasm'));
const RATE = 48000;

interface Builder {
    threeChipSong(): Uint8Array;
    stoppingSong(): Uint8Array;
    mgsThreeTracks(): Uint8Array;
}
const builder = async (): Promise<Builder> => (await import(/* @vite-ignore */ pathToFileURL(path.join(KSS_TEST, 'song-builder.mjs')).href)) as Builder;
const GOLDEN = JSON.parse(BUILT ? fs.readFileSync(path.join(KSS_TEST, 'golden-kss.json'), 'utf8') : '{}') as Record<string, { frames: number; sha256: string }>;

async function newCore(driver: 'kss' | 'kss-mbm' = 'kss'): Promise<PmdCore> {
    const g = globalThis as Record<string, unknown>;
    g.WorkerGlobalScope ??= class {};
    g.self ??= globalThis;
    g.location ??= { href: pathToFileURL(ENGINE_DIR).href };
    const glue = (await import(/* @vite-ignore */ pathToFileURL(path.join(ENGINE_DIR, 'kss.mjs')).href)) as { default: (o: object) => Promise<KssModule> };
    return new PmdCore(await glue.default({ wasmBinary: fs.readFileSync(path.join(ENGINE_DIR, 'kss.wasm')) }), driver);
}

function harness(core: PmdCore) {
    const events: WorkerEvent[] = [];
    const pcm: Extract<PcmMessage, { type: 'pcm' }>[] = [];
    const received = <T>(message: T, transfer?: Transferable[]): T => (transfer?.length ? structuredClone(message, { transfer }) : message);
    const session = new EngineSession(core, { post: (e, transfer) => events.push(received(e, transfer)) });
    session.setPcm({ post: (m, transfer) => { const got = received(m, transfer); if (got.type === 'pcm') pcm.push(got); } });
    const drain = () => { let n = 0; while (session.step()) if (++n > 100000) throw new Error('never idle'); };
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

describe.skipIf(!BUILT)('the KSS engine under the session (the real WASM)', () => {
    it('makes the sound the reference makes: the session\'s blocks are libkss\'s own bytes', async () => {
        const B = await builder();
        const h = harness(await newCore());
        h.session.handle({ type: 'load', epoch: 1, song: new Uint8Array(B.threeChipSong()), files: [], loops: 100 });
        h.play(1, 3 * RATE);
        expect(sha(h.pcmOf(1).subarray(0, 3 * RATE * 2))).toBe(GOLDEN['three-chips'].sha256);
        const loaded = h.events.find((e) => e.type === 'loaded') as Extract<WorkerEvent, { type: 'loaded' }>;
        expect(loaded.info.tones).toEqual([]);
        expect(loaded.info.companions).toEqual([]);
    }, 60000);

    it('measures a song whose loop libkss finds by its writes, and a song that says it stopped', async () => {
        const B = await builder();
        const h = harness(await newCore());
        h.session.handle({ type: 'load', epoch: 1, song: new Uint8Array(B.threeChipSong()), files: [], loops: 2 });
        h.drain();
        const loaded = h.events.find((e) => e.type === 'loaded') as Extract<WorkerEvent, { type: 'loaded' }>;
        expect(loaded.measure.result).toBe('loops');
        expect(loaded.measure.frames).toBeGreaterThan(30 * RATE);
        const stopped = harness(await newCore());
        stopped.session.handle({ type: 'load', epoch: 1, song: new Uint8Array(B.stoppingSong()), files: [], loops: 2 });
        stopped.play(1, 2 * RATE);
        const again = stopped.events.find((e) => e.type === 'loaded') as Extract<WorkerEvent, { type: 'loaded' }>;
        expect(again.measure.result).toBe('ended');
        // the session ends the song when the state says its loop count is reached (the engine says 255 of a song that stopped)
        expect(stopped.events.some((e) => e.type === 'end')).toBe(true);
    });

    it('draws the song: the state decodes through the KSS view as the PSG, the SCC and the OPLL playing, and the OPLL\'s tone rebuilt', async () => {
        const B = await builder();
        const core = await newCore();
        core.load(new Uint8Array(B.threeChipSong()), [], undefined);
        core.render(8192);
        const words = core.state();
        const frame = decodeKssFrame({ epoch: 1, startFrame: 0, frames: 8192, state: words }, { id: 'kss', sampleRate: core.sampleRate, stateLayout: core.layout });
        expect(frame.channels.psg1.active).toBe(true);
        expect(frame.channels.scc1).toMatchObject({ active: true, noteText: 'o4D+' });
        expect(frame.channels.opll1.active).toBe(true);
        expect(frame.channels.psg2.active).toBe(false);
        expect(frame.tones.opll1).toMatchObject({ kind: 'op2', chip: 'opll', instrument: 1 });
        expect(core.loopCount(words)).toBe(0);
    });

    it('mutes a channel through the mask the view makes, and refuses what is not a KSS song with the engine\'s own code', async () => {
        const B = await builder();
        const core = await newCore();
        core.load(new Uint8Array(B.threeChipSong()), [], undefined);
        // every channel of the three chips muted: nothing is heard
        core.setMask(kssMaskFor(new Set(['psg1', 'scc1', 'opll1'])));
        expect(core.render(8192).every((v) => v === 0)).toBe(true);
        for (const bytes of [new TextEncoder().encode('not a song at all, a letter'), new Uint8Array(0x10)]) {
            try {
                core.load(bytes, [], undefined);
                expect.unreachable();
            } catch (error) {
                expect((error as FmEngineError).code).toBe('format');
            }
        }
        expect(() => core.render(100)).toThrow(/render gave -1/);
    });

    it('plays an MGS song with the MGSDRV the engine holds, and no driver given: the core\'s bytes are the reference\'s (the golden), and the session\'s blocks are the core\'s', async () => {
        const B = await builder();
        const song = new Uint8Array(B.mgsThreeTracks());
        // the core alone, 4 seconds in blocks of 4096 frames, as the golden is made
        const core = await newCore();
        core.load(song, [], undefined);
        const direct = new Int16Array(4 * RATE * 2);
        for (let at = 0; at < 4 * RATE; at += 4096) direct.set(core.render(Math.min(4096, 4 * RATE - at)), at * 2);
        expect(sha(direct)).toBe(GOLDEN['mgs-three-tracks'].sha256);
        // the session: the song says it stopped when its tracks end (a driver's song does), so it makes the sound up to there, and the bytes of that are the core's
        const h = harness(await newCore());
        h.session.handle({ type: 'load', epoch: 1, song, files: [], loops: 100 });
        h.play(1, 4 * RATE);
        const made = h.pcmOf(1);
        expect(made.length).toBeGreaterThanOrEqual(RATE * 2);
        expect(made.subarray(0, Math.min(made.length, direct.length))).toEqual(direct.subarray(0, Math.min(made.length, direct.length)));
        expect(h.events.some((e) => e.type === 'error' || e.type === 'load-failed')).toBe(false);
        const loaded = h.events.find((e) => e.type === 'loaded') as Extract<WorkerEvent, { type: 'loaded' }>;
        expect(loaded.info.companions).toEqual([]);
    }, 60000);

    it('says a song whose driver is not in the bundle (MPK\'s) needs it, as unsupported: only MGSDRV is', async () => {
        const core = await newCore();
        const mpk = new Uint8Array([...new TextEncoder().encode('MPK106\r\n'), ...new Uint8Array(100)]);
        try {
            core.load(mpk, [], undefined);
            expect.unreachable();
        } catch (error) {
            expect((error as FmEngineError).code).toBe('unsupported');
        }
    });

    it('the MoonBlaster core calls the engine\'s own load for a song told by its name, and a core of the other driver is not this engine', async () => {
        const mbm = await newCore('kss-mbm');
        try {
            mbm.load(new Uint8Array(0x300), [], undefined);
            expect.unreachable();
        } catch (error) {
            // told it is MoonBlaster's, and the driver is not here
            expect((error as FmEngineError).code).toBe('unsupported');
        }
        const glue = (await import(/* @vite-ignore */ pathToFileURL(path.join(ENGINE_DIR, 'kss.mjs')).href)) as { default: (o: object) => Promise<KssModule> };
        const module = await glue.default({ wasmBinary: fs.readFileSync(path.join(ENGINE_DIR, 'kss.wasm')) });
        expect(() => new PmdCore(module as never, 'pmd')).toThrow(/fm98_pmd_load/);
    });

    it('reads the title of a song and its view', async () => {
        const B = await builder();
        const core = await newCore();
        const info = core.load(new Uint8Array(B.threeChipSong()), [], undefined);
        expect(kssSongText(info)).toEqual({ title: '', composer: '', arranger: '', memo: [] });
        expect(createKssView(() => { throw new Error('x'); }).maskFor(new Set(['psg1']))).toEqual({ opna: 1, ppz8: 0 });
    });
});
