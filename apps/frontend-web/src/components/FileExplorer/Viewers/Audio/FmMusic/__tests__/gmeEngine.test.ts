/* The GME engine as the Worker runs it: the real WASM (apps/fm-audio/gme's build) under GmeCore and EngineSession, in Node. The bundle is built, not
   committed (public/libs/fm-audio/, docs/fm-audio.md): where it has not been built these are skipped, and the Python test that runs
   scripts/fm-audio/gme-test/ says the same for the engine itself. The files are the fixtures of that directory (made by native/harness seeds). */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { EngineSession } from '../engineSession';
import { FmEngineError } from '../engineCore';
import { GmeCore, type GmeModule } from '../gmeCore';
import { decodeGmeFrame, gmeChannelLabels, gmeSongText, gmeMaskFor } from '../gmeView';
import { BLOCK_FRAMES, type PcmMessage, type WorkerEvent } from '../engine-protocol';

const here = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const ENGINE_DIR = here('../../../../../../../public/libs/fm-audio/engines/gme/');
const FIXTURES = here('../../../../../../../../../scripts/fm-audio/gme-test/fixtures/');
const GOLDEN = here('../../../../../../../../../scripts/fm-audio/gme-test/golden-gme.json');
const BUILT = fs.existsSync(path.join(ENGINE_DIR, 'gme.wasm')) && fs.existsSync(path.join(FIXTURES, 'fuzz-seed.nsf'));
const RATE = 44100;

const song = (name: string) => new Uint8Array(fs.readFileSync(path.join(FIXTURES, name)));

async function newCore(): Promise<GmeCore> {
    const g = globalThis as Record<string, unknown>;
    g.WorkerGlobalScope ??= class {};
    g.self ??= globalThis;
    g.location ??= { href: pathToFileURL(ENGINE_DIR).href };
    const glue = (await import(/* @vite-ignore */ pathToFileURL(path.join(ENGINE_DIR, 'gme.mjs')).href)) as { default: (o: object) => Promise<GmeModule> };
    return new GmeCore(await glue.default({ wasmBinary: fs.readFileSync(path.join(ENGINE_DIR, 'gme.wasm')) }));
}

function harness(core: GmeCore) {
    const events: WorkerEvent[] = [];
    const pcm: Extract<PcmMessage, { type: 'pcm' }>[] = [];
    const received = <T>(message: T, transfer?: Transferable[]): T => (transfer?.length ? structuredClone(message, { transfer }) : message);
    const session = new EngineSession(core, { post: (e, transfer) => events.push(received(e, transfer)) });
    session.setPcm({ post: (m, transfer) => { const got = received(m, transfer); if (got.type === 'pcm') pcm.push(got); } });
    const drain = () => { let n = 0; while (session.step()) if (++n > 100000) throw new Error('never idle'); };
    const play = (epoch: number, frames: number) => {
        for (let guard = 0; guard < 600; guard++) {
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
const loadedOf = (events: WorkerEvent[]) => events.find((e) => e.type === 'loaded') as Extract<WorkerEvent, { type: 'loaded' }>;

describe.skipIf(!BUILT)('the GME engine under the session (the real WASM)', () => {
    it('makes the sound the engine\'s golden is (its first second, through the session\'s blocks of 4096)', async () => {
        const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8')) as Record<string, string>;
        for (const name of ['fuzz-seed.nsf', 'fuzz-seed.spc', 'fuzz-seed.gbs']) {
            const h = harness(await newCore());
            h.session.handle({ type: 'load', epoch: 1, song: song(name), files: [], loops: 2 });
            h.play(1, RATE);
            expect(sha(h.pcmOf(1).subarray(0, RATE * 2)), name).toBe(golden[`${name}-1s`]);
        }
    }, 60000);

    it('reads the song: its text, the voices\' names, no tones and no companions, the tracks, the length it is measured at', async () => {
        const h = harness(await newCore());
        h.session.handle({ type: 'load', epoch: 1, song: song('fuzz-seed.nsfe'), files: [], loops: 2 });
        h.drain();
        const loaded = loadedOf(h.events);
        // the seed NSFE has no text chunks of its own (only the system's name); an NSF's header has its text (below)
        expect(gmeSongText(loaded.info)).toMatchObject({ title: '', composer: '', memo: ['Nintendo NES'] });
        expect(gmeChannelLabels(loaded.info)).toMatchObject({ v0: 'Square 1', v1: 'Square 2', v2: 'Triangle', v3: 'Noise', v4: 'DMC' });
        expect(loaded.info.tones).toEqual([]);
        expect(loaded.info.companions).toEqual([]);
        expect(loaded.info.core).toBeUndefined();
        expect(loaded.info.tracks).toEqual({ count: 5, current: 0 });
        // an NSFE has its time: the length is that, and the loop count does not change it
        expect(loaded.measure).toEqual({ result: 'ended', frames: 20 * RATE, loopFrame: null });
    });

    it('plays a song of unknown length for 75 s a loop, and the loop count the person sets changes it', async () => {
        const h = harness(await newCore());
        h.session.handle({ type: 'load', epoch: 1, song: song('fuzz-seed.nsf'), files: [], loops: 2 });
        h.drain();
        expect(loadedOf(h.events).measure).toEqual({ result: 'budget', frames: 150 * RATE, loopFrame: null });
        h.session.handle({ type: 'loops', loops: 4 });
        h.drain();
        const measured = h.events.find((e) => e.type === 'measured') as Extract<WorkerEvent, { type: 'measured' }>;
        expect(measured.measure.frames).toBe(300 * RATE);
    });

    it('starts the track the page asks for, and a seek loads that track again', async () => {
        const h = harness(await newCore());
        h.session.handle({ type: 'load', epoch: 1, song: song('fuzz-seed.nsfe'), files: [], loops: 2, track: 2 });
        h.drain();
        expect(loadedOf(h.events).info.tracks).toEqual({ count: 5, current: 2 });
        expect(loadedOf(h.events).measure.frames).toBe(22 * RATE);
        h.play(1, 20000);
        // a seek back after the song has gone on: the engine is loaded again, and it is the same track
        h.session.handle({ type: 'seek', epoch: 2, sec: 0 });
        h.drain();
        const seeked = h.events.find((e) => e.type === 'seeked');
        expect(seeked).toBeTruthy();
        const core = await newCore();
        core.load(song('fuzz-seed.nsfe'), [], undefined, undefined, 2);
        core.render(4096);
        expect(core.state()[5]).toBe(2);
        core.load(song('fuzz-seed.nsfe'), [], undefined, undefined, undefined);
        expect(core.state()[5]).toBe(0);
        expect(() => core.load(song('fuzz-seed.nsfe'), [], undefined, undefined, 9)).toThrow(FmEngineError);
    }, 60000);

    it('draws the song: the state decodes through the view as voices that sound, with a key', async () => {
        const core = await newCore();
        core.load(song('fuzz-seed.nsf'), [], undefined);
        core.render(8192);
        const frame = decodeGmeFrame({ epoch: 1, startFrame: 0, frames: 8192, state: core.state() }, { id: 'gme', sampleRate: core.sampleRate, stateLayout: core.layout });
        expect(Object.keys(frame.channels).length).toBeGreaterThanOrEqual(5);
        expect(frame.channels.v0.active).toBe(true);
        expect(frame.channels.v0.note).not.toBeNull();
        expect(frame.channels.v0.level).toBeGreaterThan(0);
        expect(frame.channels.v3.note).toBeNull();
        expect(frame.channels.v2.active).toBe(false);
    });

    it('mutes the voices of the mask the view makes, and the mask stays for the song loaded after', async () => {
        const core = await newCore();
        core.setMask(gmeMaskFor(new Set(['v0'])));
        core.load(song('fuzz-seed.nsf'), [], undefined);
        core.render(8192);
        const frame = decodeGmeFrame({ epoch: 1, startFrame: 0, frames: 8192, state: core.state() }, { id: 'gme', sampleRate: core.sampleRate, stateLayout: core.layout });
        expect(frame.channels.v0.level).toBe(0);
        expect(core.render(4096).every((x) => x === 0)).toBe(true);
    });

    it('ends the song at its length: the state says it is over (the session ends at the loop count)', async () => {
        const h = harness(await newCore());
        h.session.handle({ type: 'load', epoch: 1, song: song('fuzz-seed.nsfe'), files: [], loops: 1 });
        h.drain(); // the page seeks after 'loaded'
        h.session.handle({ type: 'seek', epoch: 2, sec: 17 });
        h.drain();
        h.play(2, 6 * RATE);
        const end = h.events.find((e) => e.type === 'end') as Extract<WorkerEvent, { type: 'end' }>;
        expect(end).toBeTruthy();
        expect(end.frame).toBeGreaterThanOrEqual(20 * RATE);
        expect(end.frame).toBeLessThan(20 * RATE + 2 * BLOCK_FRAMES);
    }, 60000);

    it('refuses what is not a song of the seven types, and what the engine will not take, with the code the page tells the person by', async () => {
        const core = await newCore();
        const code = (bytes: Uint8Array) => { try { core.load(bytes, [], undefined); return 'loaded'; } catch (error) { return (error as FmEngineError).code; } };
        expect(code(new Uint8Array(100))).toBe('format');
        expect(code(new Uint8Array(0))).toBe('size');
        expect(code(song('fuzz-seed.spc').subarray(0, 0x10100))).toBe('format');
        expect(code(song('fuzz-seed.nsf'))).toBe('loaded');
        expect(() => core.render(0)).toThrow(FmEngineError);
        expect(() => core.render(core.renderMaxFrames + 1)).toThrow(FmEngineError);
        expect(() => core.skip(core.skipMaxFrames + 1)).toThrow(FmEngineError);
        core.unload();
        expect(() => core.render(16)).toThrow(/state|gave -1/);
    });
});
