/* The register-log engine as the Worker runs it: the real WASM (apps/fm-audio/vgm's build) under VgmCore and EngineSession, in Node. The bundle is built, not
   committed (public/libs/fm-audio/, docs/fm-audio.md): where it has not been built these are skipped, and the Python test that runs scripts/fm-audio/vgm-test/
   says the same for the engine itself. The files are the fixtures of that directory (made by make_fixtures.py). */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { EngineSession } from '../engineSession';
import { FmEngineError } from '../engineCore';
import { VgmCore, type VgmModule } from '../vgmCore';
import { decodeVgmFrame, vgmCaveat, vgmChannelLabels, vgmMaskFor, vgmSongText } from '../vgmView';
import { BLOCK_FRAMES, type PcmMessage, type WorkerEvent } from '../engine-protocol';

const here = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const ENGINE_DIR = here('../../../../../../../public/libs/fm-audio/engines/vgm/');
const FIXTURES = here('../../../../../../../../../scripts/fm-audio/vgm-test/fixtures/');
const GOLDEN = here('../../../../../../../../../scripts/fm-audio/vgm-test/golden-vgm.json');
const BUILT = fs.existsSync(path.join(ENGINE_DIR, 'vgm.wasm')) && fs.existsSync(path.join(FIXTURES, 'ym2612-sn.vgm'));
const RATE = 44100;

const song = (name: string) => new Uint8Array(fs.readFileSync(path.join(FIXTURES, name)));

async function newCore(): Promise<VgmCore> {
    const g = globalThis as Record<string, unknown>;
    g.WorkerGlobalScope ??= class {};
    g.self ??= globalThis;
    g.location ??= { href: pathToFileURL(ENGINE_DIR).href };
    const glue = (await import(/* @vite-ignore */ pathToFileURL(path.join(ENGINE_DIR, 'vgm.mjs')).href)) as { default: (o: object) => Promise<VgmModule> };
    return new VgmCore(await glue.default({ wasmBinary: fs.readFileSync(path.join(ENGINE_DIR, 'vgm.wasm')) }));
}

function harness(core: VgmCore) {
    const events: WorkerEvent[] = [];
    const pcm: Extract<PcmMessage, { type: 'pcm' }>[] = [];
    const received = <T>(message: T, transfer?: Transferable[]): T => (transfer?.length ? structuredClone(message, { transfer }) : message);
    const session = new EngineSession(core, { post: (e, transfer) => events.push(received(e, transfer)) });
    session.setPcm({ post: (m, transfer) => { const got = received(m, transfer); if (got.type === 'pcm') pcm.push(got); } });
    const drain = () => { let n = 0; while (session.step()) if (++n > 100000) throw new Error('never idle'); };
    const play = (epoch: number, frames: number) => {
        for (let guard = 0; guard < 2000; guard++) {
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

describe.skipIf(!BUILT)('the register-log engine under the session (the real WASM)', () => {
    it('makes the sound the engine\'s golden is (its first second, through the session\'s blocks of 4096)', async () => {
        const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8')) as Record<string, string>;
        for (const name of ['ym2612-sn.vgm', 'opna.vgm', 'v3.s98', 'x.gym', 'opl2-v2.dro']) {
            const h = harness(await newCore());
            h.session.handle({ type: 'load', epoch: 1, song: song(name), files: [], loops: 2 });
            h.play(1, RATE);
            expect(sha(h.pcmOf(1).subarray(0, RATE * 2)), name).toBe(golden[`${name}-1s`]);
        }
    }, 120000);

    it('reads the song: its text, the voices\' names, no tones, the length it is measured at, the loop point', async () => {
        const h = harness(await newCore());
        h.session.handle({ type: 'load', epoch: 1, song: song('ym2612-sn.vgm'), files: [], loops: 2 });
        h.drain();
        const loaded = loadedOf(h.events);
        expect(vgmSongText(loaded.info, (key) => key)).toMatchObject({ title: 'Test song', composer: 'Nobody' });
        expect(vgmChannelLabels(loaded.info)).toMatchObject({ v0: 'YM2612 FM1', v6: 'SN76489 Tone1' });
        expect(loaded.info.tones).toEqual([]);
        expect(loaded.measure).toMatchObject({ result: 'loops', frames: 2 * 33075 + RATE, loopFrame: 0 });
    }, 60000);

    it('says what is not played, in the header\'s note', async () => {
        const h = harness(await newCore());
        h.session.handle({ type: 'load', epoch: 1, song: song('unsupported.vgm'), files: [], loops: 2 });
        h.drain();
        expect(vgmCaveat(loadedOf(h.events).info, (key, options) => `${key} ${JSON.stringify(options ?? {})}`)).toContain('GameBoy DMG, NES APU');
    }, 60000);

    it('ends the song after the loops it was asked for, and the screen sees the voices sound', async () => {
        const h = harness(await newCore());
        h.session.handle({ type: 'load', epoch: 1, song: song('ym2612-sn.vgm'), files: [], loops: 1 });
        h.play(1, 10 * RATE);
        expect(h.events.some((e) => e.type === 'end')).toBe(true);
        const block = h.events.filter((e) => e.type === 'block')[1] as Extract<WorkerEvent, { type: 'block' }>;
        const meta = { id: 'vgm', sampleRate: RATE, stateLayout: (await newCore()).layout };
        const frame = decodeVgmFrame({ epoch: 1, startFrame: block.startFrame, frames: block.frames, state: block.state }, meta);
        expect(frame.channels.v0.active).toBe(true);
        expect(frame.channels.v6.active).toBe(true);
    }, 60000);

    it('silences the voices the mask names, and refuses what is not a song with an error the page can say', async () => {
        const core = await newCore();
        core.setMask(vgmMaskFor(new Set(['v6'])));
        core.load(song('ym2612-sn.vgm'), [], undefined);
        expect(core.render(4096).some((v) => v !== 0)).toBe(true);
        expect(() => core.load(new Uint8Array([1, 2, 3, 4]), [], undefined)).toThrow(FmEngineError);
        try {
            core.load(new Uint8Array([1, 2, 3, 4]), [], undefined);
        } catch (error) {
            expect((error as FmEngineError).code).toBe('format');
        }
        expect(() => core.render(0)).toThrow(FmEngineError);
    }, 60000);
});
