/* The SysEx voice engine as the Worker runs it: the real WASM (apps/fm-audio/syx's build) under SyxCore and EngineSession, in Node. The bundle is built, not
   committed (public/libs/fm-audio/, docs/fm-audio.md): where it has not been built these are skipped, and the Python test that runs scripts/fm-audio/syx-test/ says
   the same for the engine itself. The voices are made by that directory's voice-builder.mjs, and what the engine makes of them is held there too (syx-engine.test.mjs:
   its PCM is the native build's). What is held here is the page's side: what SyxCore gives the session, and that a bank the reader took is a bank the engine takes. */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FmEngineError } from '../engineCore';
import { EngineSession } from '../engineSession';
import type { FmInput, PcmMessage, WorkerEvent } from '../engine-protocol';
import { parseSyx } from '../syxParse';
import { SyxCore, type SyxModule } from '../syxCore';
import { decodeSyxState } from '../syxState';
import type { SyxFamily } from '../syxSniff';
import { rng, voiceBuilder } from './syxFixtures';

const ENGINE_DIR = fileURLToPath(new URL('../../../../../../../public/libs/fm-audio/engines/syx/', import.meta.url));
const BUILT = fs.existsSync(path.join(ENGINE_DIR, 'syx.wasm'));
const RATE = { dx7: 44100, tx81z: 55930 };

async function newCore(family: SyxFamily): Promise<SyxCore> {
    const g = globalThis as Record<string, unknown>;
    g.WorkerGlobalScope ??= class {};
    g.self ??= globalThis;
    g.location ??= { href: pathToFileURL(ENGINE_DIR).href };
    const glue = (await import(/* @vite-ignore */ pathToFileURL(path.join(ENGINE_DIR, 'syx.mjs')).href)) as { default: (o: object) => Promise<SyxModule> };
    return new SyxCore(await glue.default({ wasmBinary: fs.readFileSync(path.join(ENGINE_DIR, 'syx.wasm')) }), family);
}

const peak = (pcm: Int16Array) => pcm.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

describe.skipIf(!BUILT)('the core', () => {
    it('says the sample rate of its machine, and no time: a keyboard has no length, no loop, nothing to skip', async () => {
        for (const family of ['dx7', 'tx81z'] as const) {
            const core = await newCore(family);
            expect(core.sampleRate).toBe(RATE[family]);
            expect(core.aheadSec).toBeLessThan(0.25);
            expect(core.renderMaxFrames).toBeLessThanOrEqual(2048);
            expect(core.measure()).toEqual({ result: 'budget', frames: 0, loopFrame: null });
            expect(() => core.skip()).toThrow(FmEngineError);
            expect(core.loopCount(core.state())).toBe(0);
        }
    });

    it('loads a bank, plays its first voice from the keys, and says which keys are held', async () => {
        const b = await voiceBuilder();
        const core = await newCore('dx7');
        const info = core.load(b.bulkDump('dx7', [b.dx7Voice({ algorithm: 31, ops: [{ out: 99 }] })]));
        expect(info).toEqual({ text: [], tones: [], companions: [] });
        expect(peak(core.render(1024))).toBe(0);
        core.input({ kind: 'note-on', note: 69, velocity: 100 });
        expect(peak(core.render(1024))).toBeGreaterThan(1000);
        expect(decodeSyxState(core.state()).held).toEqual([69]);
        core.input({ kind: 'note-off', note: 69 });
        expect(decodeSyxState(core.state()).held).toEqual([]);
        core.input({ kind: 'note-on', note: 60, velocity: 100 });
        core.input({ kind: 'all-off' });
        expect(decodeSyxState(core.state()).held).toEqual([]);
    });

    it('plays the voice that is chosen: the next voice has its own sound', async () => {
        const b = await voiceBuilder();
        const core = await newCore('tx81z');
        core.load(b.bulkDump('tx81z', [b.tx81zVoice({ algorithm: 7, ops: [{ out: 99 }] }), b.tx81zVoice({ algorithm: 7, ops: [{ out: 0 }] })]));
        // 32 voices: the first two are made, the rest are the first
        core.input({ kind: 'voice', index: 1 });
        core.input({ kind: 'note-on', note: 60, velocity: 100 });
        const quiet = peak(core.render(1024));
        core.input({ kind: 'voice', index: 0 });
        core.input({ kind: 'note-on', note: 60, velocity: 100 });
        expect(peak(core.render(1024))).toBeGreaterThan(quiet);
        expect(() => core.input({ kind: 'voice', index: 32 })).toThrow(FmEngineError);
        expect(() => core.input({ kind: 'voice', index: -1 })).toThrow(FmEngineError);
        expect(() => core.input({ kind: 'voice', index: 1.5 })).toThrow(FmEngineError);
    });

    it('refuses what is not a bank of its machine, and a key that is not a key, with the code of the refusal', async () => {
        const b = await voiceBuilder();
        const core = await newCore('dx7');
        const code = (run: () => unknown) => {
            try {
                run();
            } catch (error) {
                return error instanceof FmEngineError ? error.code : `other: ${String(error)}`;
            }
            return 'no error';
        };
        expect(code(() => core.input({ kind: 'note-on', note: 60, velocity: 100 }))).toBe('state');
        expect(code(() => core.load(new Uint8Array(0)))).toBe('format');
        expect(code(() => core.load(new TextEncoder().encode('not a bank')))).toBe('format');
        expect(code(() => core.load(b.bulkDump('tx81z', [b.tx81zVoice()])))).toBe('format');
        expect(code(() => core.load(new Uint8Array(300 * 1024)))).toBe('size');
        core.load(b.bulkDump('dx7', [b.dx7Voice()]));
        for (const input of [
            { kind: 'note-on', note: 128, velocity: 100 }, { kind: 'note-on', note: -1, velocity: 100 }, { kind: 'note-on', note: 60, velocity: 0 }, { kind: 'note-on', note: 60, velocity: 128 },
            { kind: 'note-on', note: 1.5, velocity: 100 }, { kind: 'note-on', note: Number.NaN, velocity: 100 }, { kind: 'note-off', note: 200 }, { kind: 'note-off', note: -3 },
          ] satisfies FmInput[]) {
            expect(code(() => core.input(input)), JSON.stringify(input)).toMatch(/arg/);
        }
        expect(code(() => core.render(0))).toBe('arg');
        expect(code(() => core.render(core.renderMaxFrames + 1))).toBe('arg');
        expect(code(() => core.render(1.5))).toBe('arg');
        // a failed load leaves no bank to play: the keys are refused until a bank is loaded
        expect(code(() => core.load(new Uint8Array(0)))).toBe('format');
        core.unload();
        expect(code(() => core.input({ kind: 'note-on', note: 60, velocity: 100 }))).toBe('state');
    });
});

describe.skipIf(!BUILT)('the session', () => {
    function harness(core: SyxCore) {
        const events: WorkerEvent[] = [];
        const pcm: Extract<PcmMessage, { type: 'pcm' }>[] = [];
        const received = <T>(message: T, transfer?: Transferable[]): T => (transfer?.length ? structuredClone(message, { transfer }) : message);
        const session = new EngineSession(core, { post: (e, transfer) => events.push(received(e, transfer)) });
        session.setPcm({ post: (m, transfer) => { const got = received(m, transfer); if (got.type === 'pcm') pcm.push(got); } });
        const drain = () => { let n = 0; while (session.step()) if (++n > 100000) throw new Error('never idle'); };
        return { events, pcm, session, drain };
    }

    it('makes small blocks, only a tenth of a second ahead of the sound, and puts a key in the next block', async () => {
        const b = await voiceBuilder();
        const core = await newCore('dx7');
        const { events, pcm, session, drain } = harness(core);
        session.handle({ type: 'load', epoch: 1, song: b.bulkDump('dx7', [b.dx7Voice({ algorithm: 31, ops: [{ out: 99 }] })]), files: [], loops: 2 });
        drain();
        expect(events.find((e) => e.type === 'loaded')).toMatchObject({ type: 'loaded', epoch: 1, measure: { result: 'budget' } });
        // nothing has played: it has made what it may be ahead by, and no more
        const ahead = pcm.reduce((n, m) => n + m.frames, 0);
        expect(ahead).toBeGreaterThanOrEqual(Math.round(core.aheadSec * core.sampleRate));
        expect(ahead).toBeLessThanOrEqual(Math.round(core.aheadSec * core.sampleRate) + core.renderMaxFrames);
        expect(pcm[0].frames).toBe(core.renderMaxFrames);
        expect(pcm.every((m) => peak(new Int16Array(m.pcm)) === 0)).toBe(true);
        // a key, and the sound that has played so far: the next blocks have the note
        session.handle({ type: 'input', input: { kind: 'note-on', note: 69, velocity: 100 } });
        session.handleConsumed({ type: 'consumed', epoch: 1, frame: ahead });
        drain();
        const after = pcm.slice(Math.ceil(ahead / core.renderMaxFrames));
        expect(after.length).toBeGreaterThan(0);
        expect(peak(new Int16Array(after[0].pcm))).toBeGreaterThan(1000);
        // the state of a block says the key is held; no 'end' is ever sent (a keyboard has none)
        const last = [...events].reverse().find((e): e is Extract<WorkerEvent, { type: 'block' }> => e.type === 'block');
        expect(decodeSyxState(last!.state).held).toEqual([69]);
        expect(events.some((e) => e.type === 'end' || e.type === 'error')).toBe(false);
    });

    it('fails the session when the core refuses a key, as for any call it refuses (a key out of range is a bug of the page)', async () => {
        const b = await voiceBuilder();
        const core = await newCore('tx81z');
        const { events, session, drain } = harness(core);
        session.handle({ type: 'load', epoch: 1, song: b.bulkDump('tx81z', [b.tx81zVoice()]), files: [], loops: 2 });
        drain();
        session.handle({ type: 'input', input: { kind: 'note-on', note: 500, velocity: 100 } });
        expect(events.find((e) => e.type === 'error')).toMatchObject({ type: 'error', code: 'arg' });
    });

    it('ignores a key before a song is loaded', async () => {
        const core = await newCore('dx7');
        const { events, session } = harness(core);
        session.handle({ type: 'input', input: { kind: 'note-on', note: 60, velocity: 100 } });
        expect(events).toEqual([]);
    });
});

describe.skipIf(!BUILT)('a bank the reader took is a bank the engine takes', () => {
    for (const [family, seed] of [['dx7', 101], ['dx7', 202], ['dx7', 303], ['tx81z', 404], ['tx81z', 505], ['tx81z', 606]] as const) {
        it(`${family}: 800 banks with fields at the values that decide something are all played, whatever the reader had to bring in (seed ${seed})`, async () => {
            const b = await voiceBuilder();
            const core = await newCore(family);
            const next = rng(seed);
            const below = (n: number) => next() % n;
            const noisy = (voice: Uint8Array) => {
                for (let k = 0; k < 6; k++) voice[below(117)] = below(128);
                for (let k = 0; k < 4; k++) voice[[...Array(128).keys()][below(128)]] = [0, 99, 100, 127, 31, 32, 15, 16, 7, 8, 63, 64][below(12)];
                return voice;
            };
            let warned = 0;
            for (let i = 0; i < 800; i++) {
                const voices = Array.from({ length: 3 }, () => noisy(family === 'dx7' ? b.dx7Voice({ name: 'F', algorithm: below(32) }) : b.tx81zVoice({ name: 'F', algorithm: below(8) })));
                const file = b.bulkDump(family, voices);
                const parsed = parseSyx(file);
                expect(parsed.ok).toBe(true);
                if (!parsed.ok) return;
                if (parsed.bank.voices.some((v) => v.voice.warnings.length > 0)) warned++;
                core.load(file);
                // the voices that differ, and the key at the ends of the keyboard
                for (const index of [0, 1, 2]) {
                    core.input({ kind: 'voice', index });
                    for (const note of [0, 127, below(128)]) core.input({ kind: 'note-on', note, velocity: 1 + below(127) });
                    core.render(64 + below(256));
                }
            }
            // not a test of banks that had nothing to bring in
            expect(warned).toBeGreaterThan(300);
        }, 120000);
    }
});
