/* The MDX engine as the Worker runs it: the real WASM (apps/fm-audio/mdx's build) under MdxCore and EngineSession, in Node. The bundle is built,
   not committed (public/libs/fm-audio/, docs/fm-audio.md): where it has not been built these are skipped, and the Python test that runs
   scripts/fm-audio/mdx-test/ says the same for the engine itself. The songs are the CC0 ones of scripts/fm-audio/mdx-test/song-builder.mjs. */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { EngineSession } from '../engineSession';
import { MdxCore, type MdxModule } from '../mdxCore';
import { decodeMdxState } from '../mdxState';
import { BLOCK_FRAMES, type PcmMessage, type WorkerEvent } from '../engine-protocol';
import { FmEngineError } from '../engineCore';
import { createMdxView, decodeMdxFrame, mdxSongText, mdxSongTones } from '../mdxView';

const here = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const ENGINE_DIR = here('../../../../../../../public/libs/fm-audio/engines/mdx/');
const TEST_DIR = here('../../../../../../../../../scripts/fm-audio/mdx-test/');
const BUILT = fs.existsSync(path.join(ENGINE_DIR, 'mdx.wasm'));
const RATE = 62500;

interface Builder {
    sampleSongs(): Record<string, Uint8Array>;
    samplePdx(): Uint8Array;
}

async function builder(): Promise<Builder> {
    return (await import(/* @vite-ignore */ pathToFileURL(path.join(TEST_DIR, 'song-builder.mjs')).href)) as Builder;
}

async function newCore(): Promise<MdxCore> {
    const g = globalThis as Record<string, unknown>;
    g.WorkerGlobalScope ??= class {};
    g.self ??= globalThis;
    g.location ??= { href: pathToFileURL(ENGINE_DIR).href };
    const glue = (await import(/* @vite-ignore */ pathToFileURL(path.join(ENGINE_DIR, 'mdx.mjs')).href)) as { default: (o: object) => Promise<MdxModule> };
    return new MdxCore(await glue.default({ wasmBinary: fs.readFileSync(path.join(ENGINE_DIR, 'mdx.wasm')) }));
}

function harness(core: MdxCore) {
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
const loadedOf = (events: WorkerEvent[]) => events.find((e) => e.type === 'loaded') as Extract<WorkerEvent, { type: 'loaded' }>;

describe.skipIf(!BUILT)('the MDX engine under the session (the real WASM)', () => {
    it('makes the sound the engine\'s golden is (the tests of scripts/fm-audio/mdx-test fix it: golden-mdx.json), through the session\'s blocks, and says no core: there is one', async () => {
        const { sampleSongs } = await builder();
        const golden = JSON.parse(fs.readFileSync(path.join(TEST_DIR, 'golden-mdx.json'), 'utf8')) as Record<string, string>;
        const h = harness(await newCore());
        h.session.handle({ type: 'load', epoch: 1, song: sampleSongs()['fm-loops'], files: [], loops: 100 });
        h.play(1, 4 * RATE);
        expect(sha(h.pcmOf(1).subarray(0, 4 * RATE * 2))).toBe(golden['fm-loops-pcm']);
        expect(loadedOf(h.events).info.core).toBeUndefined();
    }, 60000);

    it('reads the song: its title, its voices, the PDX it names, the length it is measured at', async () => {
        const { sampleSongs } = await builder();
        const h = harness(await newCore());
        h.session.handle({ type: 'load', epoch: 1, song: sampleSongs()['pcm-basic'], files: [], loops: 2 });
        h.drain();
        const loaded = loadedOf(h.events);
        expect(mdxSongText(loaded.info)).toEqual({ title: 'pcm basic', composer: '', arranger: '', memo: [] });
        expect(loaded.info.tones).toHaveLength(2);
        expect(mdxSongTones(loaded.info).map((tone) => tone.number)).toEqual([0, 1]);
        expect(loaded.info.companions.map((c) => ({ slot: c.slot, name: new TextDecoder('latin1').decode(c.nameBytes), status: c.status }))).toEqual([{ slot: 0, name: 'PCMTEST', status: 'needed' }]);
        expect(loaded.measure.result).toBe('ended');
        expect(loaded.measure.frames).toBeGreaterThan(200000);
    }, 60000);

    it('takes the PDX the song names and says it is loaded, and says a file that is not a PDX is broken while the song still plays', async () => {
        const { sampleSongs, samplePdx } = await builder();
        const core = await newCore();
        const song = sampleSongs()['pcm-basic'];
        expect(core.load(song, [{ slot: 0, bytes: samplePdx() }]).companions[0].status).toBe('loaded');
        expect(core.load(song, [{ slot: 0, bytes: Uint8Array.from([1, 2, 3]) }]).companions[0].status).toBe('broken');
        expect(core.render(4096).length).toBe(8192);
    });

    it('draws the song: the state decodes through the MDX view as FM1 that plays a note, and the PCM track', async () => {
        const { sampleSongs, samplePdx } = await builder();
        const core = await newCore();
        core.load(sampleSongs()['pcm-basic'], [{ slot: 0, bytes: samplePdx() }]);
        core.render(8192);
        const words = core.state();
        const state = decodeMdxState(words, core.layout);
        expect(state.playing).toBe(true);
        expect(state.tracks).toHaveLength(9);
        const frame = decodeMdxFrame({ epoch: 1, startFrame: 0, frames: 4096, state: words }, { id: 'mdx', sampleRate: core.sampleRate, stateLayout: core.layout });
        expect(frame.channels.fm1.active).toBe(true);
        expect(frame.channels.fm1.noteText).toMatch(/^o\d[A-G]\+?$/);
        expect(frame.channels.fm2.active).toBe(true);
        expect(frame.channels.pcm1.active).toBe(true);
        expect(frame.tones.fm1).toMatchObject({ kind: 'fm4', alg: 7 });
        expect(createMdxView(() => { throw new Error('x'); }).maskFor(new Set(['fm1', 'pcm1']))).toEqual({ opna: 1, ppz8: 1 });
    });

    it('ends a song that ends: the loop count says 255 and the session ends it', async () => {
        const { sampleSongs } = await builder();
        const h = harness(await newCore());
        h.session.handle({ type: 'load', epoch: 1, song: sampleSongs()['fm-ends'], files: [], loops: 2 });
        h.play(1, 20 * RATE);
        expect(h.events.some((e) => e.type === 'end')).toBe(true);
        expect(h.pcmOf(1).length / 2).toBeLessThan(5 * RATE);
    }, 60000);

    it('seeks: the sound after a seek is the sound of the song at that place (a load again, then a skip)', async () => {
        const { sampleSongs } = await builder();
        const core = await newCore();
        const song = sampleSongs()['fm-effects'];
        core.load(song, []);
        for (let i = 0; i < 20; i++) core.render(4096);
        const continued = sha(core.render(4096));
        core.load(song, []);
        for (let done = 0; done < 20 * 4096; done += 20480) core.skip(Math.min(20480, 20 * 4096 - done));
        expect(sha(core.render(4096))).toBe(continued);
    });

    it('mutes a channel through the mask, and refuses what is not an MDX song (a PMD song, text) with the engine\'s own code', async () => {
        const { sampleSongs } = await builder();
        const core = await newCore();
        core.load(sampleSongs()['fm-loops'], []);
        core.setMask({ opna: 0b111, ppz8: 0 });
        core.render(4096);
        const silenced = core.render(4096);
        expect(silenced.every((v) => v === 0)).toBe(true);
        for (const bytes of [new TextEncoder().encode('# not a song\n\nreally, not a song at all, no.'), new Uint8Array(100)]) {
            try {
                core.load(bytes, []);
                expect.unreachable();
            } catch (error) {
                expect((error as FmEngineError).code).toBe('format');
            }
        }
        expect(() => core.render(0)).toThrow(/render of 0 frames/);
    });
});
