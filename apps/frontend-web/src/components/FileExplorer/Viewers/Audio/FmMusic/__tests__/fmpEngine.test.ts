/* The FMP engine as the Worker runs it: the real WASM (apps/fm-audio/fmp's build) under PmdCore (told its driver is 'fmp') and
   EngineSession, in Node. The bundle is built, not committed (public/libs/fm-audio/, docs/fm-audio.md): where it has not been built
   these are skipped, and the Python test that runs scripts/fm-audio/fmp-test/ says the same for the engine itself. The songs are the
   CC0 ones of scripts/fm-audio/pmd-test/fixtures/ (the reference port's FMP and PLAY6 files). */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { EngineSession } from '../engineSession';
import { PmdCore, type FmpModule } from '../pmdCore';
import { decodePmdState, decodePmdTone } from '../pmdState';
import { BLOCK_FRAMES, type PcmMessage, type WorkerEvent } from '../engine-protocol';
import { FmEngineError } from '../engineCore';
import { createFmpView, decodeFmpFrame, fmpSongText } from '../fmpView';

const here = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const ENGINE_DIR = here('../../../../../../../public/libs/fm-audio/engines/fmp/');
const FIXTURES = here('../../../../../../../../../scripts/fm-audio/pmd-test/fixtures/');
const GOLDEN = here('../../../../../../../../../scripts/fm-audio/fmp-test/golden-fmp.json');
const GOLDEN_YMFM = here('../../../../../../../../../scripts/fm-audio/fmp-test/golden-fmp-ymfm.json');
const BUILT = fs.existsSync(path.join(ENGINE_DIR, 'fmp.wasm')) && fs.existsSync(path.join(FIXTURES, 'CC0-FMP.OZI'));
const RATE = 55467;

const song = (name: string) => new Uint8Array(fs.readFileSync(path.join(FIXTURES, name)));

async function newCore(): Promise<PmdCore> {
    const g = globalThis as Record<string, unknown>;
    g.WorkerGlobalScope ??= class {};
    g.self ??= globalThis;
    g.location ??= { href: pathToFileURL(ENGINE_DIR).href };
    const glue = (await import(/* @vite-ignore */ pathToFileURL(path.join(ENGINE_DIR, 'fmp.mjs')).href)) as { default: (o: object) => Promise<FmpModule> };
    return new PmdCore(await glue.default({ wasmBinary: fs.readFileSync(path.join(ENGINE_DIR, 'fmp.wasm')) }), 'fmp');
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

describe.skipIf(!BUILT)('the FMP engine under the session (the real WASM)', () => {
    it('makes the sound the engine\'s golden is, on the default core (ymfm), and the reference port\'s bytes on the libopna core', async () => {
        const h = harness(await newCore());
        h.session.handle({ type: 'load', epoch: 1, song: song('CC0-FMP.OZI'), files: [], loops: 100 });
        h.play(1, 5 * RATE);
        const golden = JSON.parse(fs.readFileSync(GOLDEN_YMFM, 'utf8')) as Record<string, Record<string, string>>;
        expect(sha(h.pcmOf(1).subarray(0, 5 * RATE * 2))).toBe(golden.ymfm['CC0-FMP-5s']);
        const loaded = h.events.find((e) => e.type === 'loaded') as Extract<WorkerEvent, { type: 'loaded' }>;
        expect(loaded.info.core).toEqual({ chip: 'ymfm', ssg: 'libopna' });

        const libopna = harness(await newCore());
        libopna.session.handle({ type: 'load', epoch: 1, song: song('CC0-PLAY6.M86'), files: [], core: { chip: 'libopna' }, loops: 100 });
        libopna.play(1, 5 * RATE);
        const reference = JSON.parse(fs.readFileSync(GOLDEN, 'utf8')) as Record<string, string>;
        expect(sha(libopna.pcmOf(1).subarray(0, 5 * RATE * 2))).toBe(reference['CC0-FMP-5s']);
    }, 60000);

    it('reads the song: its text, its tone, the file it names, the length it is measured at', async () => {
        const h = harness(await newCore());
        h.session.handle({ type: 'load', epoch: 1, song: song('CC0-FMP.OZI'), files: [], loops: 2 });
        h.drain();
        const loaded = h.events.find((e) => e.type === 'loaded') as Extract<WorkerEvent, { type: 'loaded' }>;
        expect(fmpSongText(loaded.info)).toEqual({ title: 'CC0 FMP fixture', composer: '', arranger: '', memo: ['Original test melody', '98fmplayer-webasm'] });
        expect(loaded.info.tones).toHaveLength(1);
        expect(decodePmdTone(loaded.info.tones[0])).toMatchObject({ id: 0, alg: 7, fb: 0 });
        expect(loaded.info.companions.map((c) => ({ slot: c.slot, name: new TextDecoder('latin1').decode(c.nameBytes), status: c.status }))).toEqual([{ slot: 0, name: 'TESTPVI', status: 'needed' }]);
        expect(loaded.measure.result).toBe('loops');
        expect(loaded.measure.frames).toBe(222048);
        expect(loaded.measure.loopFrame).toBe(111456);
    });

    it('takes the PVI the song names and says it is loaded', async () => {
        const core = await newCore();
        const pvi = new Uint8Array(fs.readFileSync(path.join(FIXTURES, 'TESTPVI.PVI')));
        const info = core.load(song('CC0-FMP.OZI'), [{ slot: 0, bytes: pvi }], undefined);
        expect(info.companions[0].status).toBe('loaded');
        // a file that is not one is broken, and the song still plays
        const broken = core.load(song('CC0-FMP.OZI'), [{ slot: 0, bytes: new Uint8Array(10) }], undefined);
        expect(broken.companions[0].status).toBe('broken');
    });

    it('draws the song: the state decodes through the FMP view as FM1 that plays', async () => {
        const core = await newCore();
        core.load(song('CC0-FMP.OZI'), [], undefined);
        core.render(4096);
        const words = core.state();
        const state = decodePmdState(words, core.layout);
        expect(state.playing).toBe(true);
        const frame = decodeFmpFrame({ epoch: 1, startFrame: 0, frames: 4096, state: words }, { id: 'fmp', sampleRate: core.sampleRate, stateLayout: core.layout });
        expect(frame.channels.fm1.active).toBe(true);
        expect(frame.channels.fm2.active).toBe(false);
        expect(frame.tempo).toBeNull();
        expect(createFmpView(() => { throw new Error('x'); }).maskFor(new Set(['fm1']))).toEqual({ opna: 1, ppz8: 0 });
    });

    it('mutes a channel through the mask, and refuses what is not an FMP song (a PMD song, text) with the engine\'s own code', async () => {
        const core = await newCore();
        core.load(song('CC0-FMP.OZI'), [], undefined);
        core.setMask({ opna: 1, ppz8: 0 });
        const pcm = core.render(4096);
        expect(pcm.every((v) => v === 0)).toBe(true);
        for (const bytes of [song('LOFI3.M2'), new TextEncoder().encode('not a song')]) {
            try {
                core.load(bytes, [], undefined);
                expect.unreachable();
            } catch (error) {
                expect((error as FmEngineError).code).toBe('format');
            }
        }
    });

    it('does not offer the PMD driver\'s calls: a module of the other driver is not this driver\'s engine', async () => {
        const core = await newCore();
        // the FMP module under a core told it is PMD's has no fm98_pmd_* to bind
        const glue = (await import(/* @vite-ignore */ pathToFileURL(path.join(ENGINE_DIR, 'fmp.mjs')).href)) as { default: (o: object) => Promise<FmpModule> };
        const module = await glue.default({ wasmBinary: fs.readFileSync(path.join(ENGINE_DIR, 'fmp.wasm')) });
        expect(() => new PmdCore(module as never, 'pmd')).toThrow(/fm98_pmd_load/);
        expect(core.sampleRate).toBe(RATE);
    });
});
