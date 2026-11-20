/* The Furnace engine as the Worker runs it: the real WASM (apps/fm-audio/furnace's build) under FurCore and EngineSession, in Node. The bundle is built, not
   committed (public/libs/fm-audio/, docs/fm-audio.md): where it has not been built these are skipped, and the Python test that runs
   scripts/fm-audio/furnace-test/ says the same for the engine itself. The files are the fixtures of that directory (made by native/maker.cpp: Furnace's own saveFur and saveDMF). */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { EngineSession } from '../engineSession';
import { FmEngineError } from '../engineCore';
import { FurCore, type FurModule } from '../furCore';
import { decodeFurFrame, furChannelLabels, furSongText, furMaskFor } from '../furView';
import { BLOCK_FRAMES, type PcmMessage, type WorkerEvent } from '../engine-protocol';

const here = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const ENGINE_DIR = here('../../../../../../../public/libs/fm-audio/engines/furnace/');
const FIXTURES = here('../../../../../../../../../scripts/fm-audio/furnace-test/fixtures/');
const GOLDEN = here('../../../../../../../../../scripts/fm-audio/furnace-test/golden-furnace.json');
const BUILT = fs.existsSync(path.join(ENGINE_DIR, 'furnace.wasm')) && fs.existsSync(path.join(FIXTURES, 'genesis.fur'));
const RATE = 44100;

const song = (name: string) => new Uint8Array(fs.readFileSync(path.join(FIXTURES, name)));

async function newCore(): Promise<FurCore> {
    const g = globalThis as Record<string, unknown>;
    g.WorkerGlobalScope ??= class {};
    g.self ??= globalThis;
    g.location ??= { href: pathToFileURL(ENGINE_DIR).href };
    const glue = (await import(/* @vite-ignore */ pathToFileURL(path.join(ENGINE_DIR, 'furnace.mjs')).href)) as { default: (o: object) => Promise<FurModule> };
    return new FurCore(await glue.default({ wasmBinary: fs.readFileSync(path.join(ENGINE_DIR, 'furnace.wasm')) }));
}

function harness(core: FurCore) {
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

describe.skipIf(!BUILT)('the Furnace engine under the session (the real WASM)', () => {
    it('makes the sound the engine\'s golden is (its first second, through the session\'s blocks of 4096)', async () => {
        const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8')) as Record<string, string>;
        for (const name of ['genesis.fur', 'genesis.dmf', 'genesis-nes.fur']) {
            const h = harness(await newCore());
            h.session.handle({ type: 'load', epoch: 1, song: song(name), files: [], loops: 2 });
            h.play(1, RATE);
            expect(sha(h.pcmOf(1).subarray(0, RATE * 2)), name).toBe(golden[name]);
        }
    }, 120000);

    it('reads the song: its name and author, the channels\' names, no tones and no companions, one subsong, the length it is measured at', async () => {
        const h = harness(await newCore());
        h.session.handle({ type: 'load', epoch: 1, song: song('genesis.fur'), files: [], loops: 2 });
        h.drain();
        const loaded = loadedOf(h.events);
        expect(furSongText(loaded.info)).toMatchObject({ title: 'Fixture Genesis', composer: 'RAG-System' });
        expect(Object.keys(furChannelLabels(loaded.info)).length).toBeGreaterThanOrEqual(6);
        expect(loaded.info.tones).toEqual([]);
        expect(loaded.info.companions).toEqual([]);
        expect(loaded.info.core).toBeUndefined();
        expect(loaded.info.tracks).toEqual({ count: 1, current: 0 });
        expect(loaded.measure.frames).toBeGreaterThan(RATE);
        expect(['loops', 'ended']).toContain(loaded.measure.result);
    }, 60000);

    it('draws the song: the state decodes through the view as channels that sound, with a key', async () => {
        const core = await newCore();
        core.load(song('genesis.fur'), [], undefined);
        core.render(8192);
        const frame = decodeFurFrame({ epoch: 1, startFrame: 0, frames: 8192, state: core.state() }, { id: 'furnace', sampleRate: core.sampleRate, stateLayout: core.layout });
        expect(Object.keys(frame.channels).length).toBeGreaterThanOrEqual(6);
        expect(Object.values(frame.channels).some((channel) => channel.active && channel.note !== null && channel.level > 0)).toBe(true);
    });

    it('mutes the channels of the mask the view makes, and the mask stays for the song loaded after', async () => {
        const core = await newCore();
        const all = new Set(Array.from({ length: 64 }, (_, n) => `v${n}`));
        core.setMask(furMaskFor(all));
        core.load(song('genesis.fur'), [], undefined);
        const second = (): Int16Array => { core.render(8192); core.render(8192); return core.render(8192); };
        expect(Math.max(...second().map(Math.abs))).toBeLessThan(2000);
        core.setMask(furMaskFor(new Set()));
        core.load(song('genesis.fur'), [], undefined);
        expect(Math.max(...second().map(Math.abs))).toBeGreaterThan(2000);
    });

    it('starts again after a seek: the engine is loaded again and skips to the second asked for', async () => {
        const h = harness(await newCore());
        h.session.handle({ type: 'load', epoch: 1, song: song('genesis.fur'), files: [], loops: 2 });
        h.drain();
        h.session.handle({ type: 'seek', epoch: 2, sec: 1 });
        h.drain();
        expect(h.events.find((e) => e.type === 'seeked')).toBeTruthy();
    }, 60000);

    it('refuses what is not a Furnace or DefleMask module, with the code the page tells the person by', async () => {
        const core = await newCore();
        const code = (bytes: Uint8Array) => { try { core.load(bytes, [], undefined); return 'loaded'; } catch (error) { return (error as FmEngineError).code; } };
        expect(code(new Uint8Array(100))).toBe('format');
        expect(code(new Uint8Array(0))).toBe('size');
        expect(code(song('genesis.fur'))).toBe('loaded');
        expect(() => core.render(0)).toThrow(FmEngineError);
        expect(() => core.render(core.renderMaxFrames + 1)).toThrow(FmEngineError);
        expect(() => core.skip(core.skipMaxFrames + 1)).toThrow(FmEngineError);
        core.unload();
        expect(() => core.render(16)).toThrow(/state|gave -1/);
    });
});
