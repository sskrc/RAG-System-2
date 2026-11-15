/* The MUCOM88 MML engine as the Worker runs it: the real WASM (apps/fm-audio/muc's build: ymfm's YM2608) under MucCore and EngineSession, in Node. The
   bundle is built, not committed (public/libs/fm-audio/, docs/fm-audio.md): where it has not been built these are skipped. The songs are the CC0 ones of
   scripts/fm-audio/muc-test/songs. There is no reference implementation to compare the sound with (the original's driver is not used), so what is
   fixed here is what the MML says: the pitch of a note, which channel sounds, how long a song is, and that the same song makes the same sound however
   it is taken (golden-muc.test.ts holds the register writes and the PCM). */

import { describe, expect, it } from 'vitest';
import { FmEngineError } from '../engineCore';
import { EngineSession } from '../engineSession';
import { BLOCK_FRAMES, type PcmMessage, type WorkerEvent } from '../engine-protocol';
import { decodePmdState } from '../pmdState';
import { createMucView, decodeMucFrame, mucSongText } from '../mucView';
import { BUILT, frequency, hz, newCore, peak, RATE, renderAll, rhythmRom, sha, SINE_TONE, songBytes, textBytes } from './mucTestSupport';

const solo = (...keep: number[]) => ({ opna: 0xffff & ~keep.reduce((bits, bit) => bits | (1 << bit), 0), ppz8: 0 });
const one = (mml: string, tail = 'tones') => textBytes(`#title t\n${SINE_TONE}${mml}\n`.replace('tones', tail));

describe.skipIf(!BUILT)('the MUCOM88 MML engine (the real WASM)', () => {
    it('sounds o4a on an FM channel at 440 Hz, and the other notes where the 12-tone scale puts them (A4 = 440 Hz is ours: the reference says nothing)', async () => {
        const core = await newCore();
        core.load(one('A t200 @1 o4 v15 l1 a'), [], null);
        const pcm = renderAll(core, RATE);
        expect(frequency(pcm, 6000, RATE - 20000)).toBeGreaterThan(438);
        expect(frequency(pcm, 6000, RATE - 20000)).toBeLessThan(442);
        for (const [mml, semitone] of [['c', 48], ['e', 52], ['g+', 56], ['b', 59]] as const) {
            core.load(one(`A t200 @1 o4 v15 l1 ${mml}`), [], null);
            const got = frequency(renderAll(core, RATE), 6000, RATE - 20000);
            expect(Math.abs(got / hz(semitone) - 1), mml).toBeLessThan(0.01);
        }
    });

    it('puts an octave on o and > and <, and transposes with K', async () => {
        const core = await newCore();
        const measure = (mml: string) => {
            core.load(one(`A t200 @1 v15 l1 ${mml}`), [], null);
            return frequency(renderAll(core, RATE), 6000, RATE - 20000);
        };
        const a4 = measure('o4 a');
        expect(measure('o3 > a') / a4).toBeCloseTo(1, 2);
        expect(measure('o5 < a') / a4).toBeCloseTo(1, 2);
        expect(measure('o5 a') / a4).toBeCloseTo(2, 2);
        expect(measure('o4 K12 a') / a4).toBeCloseTo(2, 2);
    });

    it('sounds an SSG channel at the pitch the period says (1996800 Hz / 16 / period), and noise on its own', async () => {
        const core = await newCore();
        core.load(textBytes('D t200 @0 o4 v15 l1 a\n'), [], null);
        const pcm = renderAll(core, RATE);
        const got = frequency(pcm, 6000, RATE - 20000);
        expect(Math.abs(got / 440 - 1)).toBeLessThan(0.01);
        expect(peak(pcm)).toBeGreaterThan(1000);
        // @9 is noise with a fast decay; the noise's energy is not a pitch
        core.load(textBytes('F t200 @10 w10 o4 v15 l1 c\n'), [], null);
        expect(peak(renderAll(core, 10000))).toBeGreaterThan(500);
    });

    it('plays the parts on the channels the reference gives them (A B C FM1 to 3, H I J FM4 to 6, D E F SSG1 to 3) and the mask silences one chip channel and no other', async () => {
        const song = textBytes(`${SINE_TONE}A t200 @1 o4 v13 l1 c\nB t200 @1 o4 v13 l1 e\nC t200 @1 o4 v13 l1 g\nH t200 @1 o5 v13 l1 c\nI t200 @1 o5 v13 l1 e\nJ t200 @1 o5 v13 l1 g\nD t200 @0 o3 v10 l1 a\n`);
        const core = await newCore();
        const sounds: [number, number][] = [[0, 48], [1, 52], [2, 55], [3, 60], [4, 64], [5, 67], [6, 45]];
        for (const [channel, semitone] of sounds) {
            core.setMask(solo(channel));
            core.load(song, [], null);
            const got = frequency(renderAll(core, RATE), 8000, RATE - 20000);
            expect(Math.abs(got / hz(semitone) - 1), `chip channel ${channel}`).toBeLessThan(0.02);
        }
        core.setMask({ opna: 0xffff, ppz8: 0 });
        core.load(song, [], null);
        expect(peak(renderAll(core, 20000))).toBe(0);
    });

    it('sounds the rhythm with the image it is given, and nothing without one (the chip has no ROM of its own here)', async () => {
        const song = textBytes('G t200 v63,31,31,31,31,31,31 l4 @1c @8c\n');
        const core = await newCore();
        core.load(song, [], null);
        expect(peak(renderAll(core, 30000))).toBe(0);
        core.load(song, [], rhythmRom());
        const pcm = renderAll(core, 30000);
        expect(peak(pcm)).toBeGreaterThan(2000);
        const state = decodePmdState(core.state(), core.layout);
        expect(state.drums.some((drum) => drum.level > 0)).toBe(true);
        // the image stays for the songs after this one: a load that says nothing leaves it
        core.load(song, [], undefined);
        expect(peak(renderAll(core, 30000))).toBeGreaterThan(2000);
        // an image of the wrong size is none
        core.load(song, [], new Uint8Array(100));
        expect(peak(renderAll(core, 30000))).toBe(0);
    });

    it('makes the same sound however the frames are asked for, and when the song is loaded again', async () => {
        const core = await newCore();
        const bytes = songBytes('effects.muc');
        core.load(bytes, [], rhythmRom());
        const a = sha(renderAll(core, 80000, 4096));
        core.load(bytes, [], undefined);
        expect(sha(renderAll(core, 80000, 777))).toBe(a);
        core.load(bytes, [], undefined);
        expect(sha(renderAll(core, 80000, 1))).toBe(a);
    });

    it('skips to the same place as playing there: the sound after a skip is the sound after playing the same frames', async () => {
        const core = await newCore();
        const bytes = songBytes('chord.muc');
        core.load(bytes, [], null);
        const played = renderAll(core, 60000);
        core.load(bytes, [], undefined);
        core.skip(40000);
        const after = renderAll(core, 20000);
        expect(sha(after)).toBe(sha(played.subarray(40000 * 2)));
    });

    it('finds the length of a song without a chip, and the song ends where it says', async () => {
        const core = await newCore();
        core.load(songBytes('loop.muc'), [], null);
        const loops = core.measure(2, 50000);
        expect(loops.result).toBe('loops');
        expect(loops.loopFrame).not.toBeNull();
        // played, the loop count reaches 2 in the block that holds that frame
        core.load(songBytes('loop.muc'), [], undefined);
        let frame = 0;
        while (core.loopCount(core.state()) < 2 && frame < 5 * RATE * 60) {
            core.render(4096);
            frame += 4096;
        }
        expect(frame - 4096).toBeLessThanOrEqual(loops.frames);
        expect(frame).toBeGreaterThanOrEqual(loops.frames);

        core.load(songBytes('single.muc'), [], undefined);
        const ended = core.measure(2, 50000);
        expect(ended.result).toBe('ended');
        // one whole note at C128 and t200 (896 frames a tick), and the 2 s the sound is let ring
        expect(ended.frames).toBe(128 * 896 + 2 * RATE);
        expect(core.measure(1, 3).result).toBe('budget');
    });

    it('tells the screen what is playing: a key, a tone, a volume, the SSG\'s mixer, and the tones the file defines', async () => {
        const core = await newCore();
        const info = core.load(songBytes('tones.muc'), [], null);
        expect(info.tones).toHaveLength(3);
        // the screen lists them as it lists PMD's: the numbers the file gave, the algorithm and feedback, the operators in the diagrams' order
        const listed = createMucView(() => { throw new Error('unused'); }).songTones(info);
        expect(listed.map((tone) => [tone.number, tone.alg, tone.fb])).toEqual([[1, 7, 0], [2, 4, 5], [3, 4, 7]]);
        expect(listed[1].ops.map((op) => [op.ar, op.tl, op.ml])).toEqual([[31, 28, 1], [31, 40, 2], [25, 0, 1], [25, 0, 2]]);
        const frames: number[] = [];
        for (let i = 0; i < 4; i++) {
            core.render(4096);
            frames.push(0);
        }
        const state = decodePmdState(core.state(), core.layout);
        expect(state.tracks[0]).toMatchObject({ playing: true, tone: 2, volume: 14 });
        const frame = decodeMucFrame({ epoch: 1, startFrame: 0, frames: 4096, state: core.state() }, { id: 'muc', sampleRate: RATE, stateLayout: { ...core.layout } });
        expect(frame.channels.fm1.active).toBe(true);
        expect(frame.tones.fm1).toMatchObject({ kind: 'fm4', alg: 4, fb: 5 });
        expect(frame.tempo).toBeNull();
        expect(mucSongText(info, (key) => key).title).toBe('Tones');
    });

    it('refuses what is not MML, what is empty and what is too large, and a refused load leaves no song', async () => {
        const core = await newCore();
        core.load(songBytes('single.muc'), [], null);
        const refused = (bytes: Uint8Array) => {
            try {
                core.load(bytes, [], undefined);
            } catch (error) {
                return error instanceof FmEngineError ? error.code : String(error);
            }
            return 'loaded';
        };
        expect(refused(textBytes('# not music\nhello\n'))).toBe('format');
        expect(refused(new Uint8Array(0))).toBe('size');
        expect(refused(new Uint8Array(300 * 1024).fill(0x20))).toBe('size');
        expect(() => core.state()).toThrow(FmEngineError);
        expect(() => core.render(100)).toThrow(FmEngineError);
        expect(() => core.render(0)).toThrow(FmEngineError);
        core.load(songBytes('single.muc'), [], undefined);
        expect(() => core.render(5000)).toThrow(FmEngineError);
        expect(() => core.skip(0)).toThrow(FmEngineError);
    });

    it('cuts a song that does more work than its length allows (nested loops of no length), and does not hang', async () => {
        // 255 ^ 6 passes of nothing: the work budget ends the part, and the song ends
        const bomb = textBytes('A t200 [[[[[[ ]255]255]255]255]255]255 c\nB t200 @0 c\n');
        const core = await newCore();
        const started = Date.now();
        core.load(bomb, [], null);
        const measured = core.measure(2, 50000);
        expect(measured.result).toBe('ended');
        // the part that did nothing for ever is cut at once (the other part has a note to play)
        renderAll(core, 4096);
        expect(core.state()[1] & 64).toBe(64);
        expect(decodePmdState(core.state(), core.layout).tracks[0].playing).toBe(false);
        expect(decodePmdState(core.state(), core.layout).tracks[9].playing).toBe(false);
        renderAll(core, 8 * 4096);
        expect(Date.now() - started).toBeLessThan(5000);
        expect(decodePmdState(core.state(), core.layout).playing).toBe(false);
    });

    it('measures a song made to be slow in a second or two at the most: eleven parts that each spend operations on nothing at every tick', async () => {
        const part = (letter: string) => `${letter} t255 L [ ]200 [ ]200 [ ]200 [ ]200 r%1`;
        const core = await newCore();
        const started = Date.now();
        core.load(textBytes(`${'ABCDEFGHIJ'.split('').map(part).join('\n')}\nK t255 c\n`), [], null);
        const measured = core.measure(2, 50000);
        expect(['loops', 'ended', 'budget']).toContain(measured.result);
        expect(Date.now() - started).toBeLessThan(3000);
        core.skip(5 * RATE);
        expect(Date.now() - started).toBeLessThan(6000);
    });

    it('under the session: loads, makes blocks of the engine\'s rate, and ends when the loop count is reached', async () => {
        const core = await newCore();
        const events: WorkerEvent[] = [];
        const pcm: Extract<PcmMessage, { type: 'pcm' }>[] = [];
        const session = new EngineSession(core, { post: (event) => events.push(event) });
        session.setPcm({ post: (message) => { if (message.type === 'pcm') pcm.push(message); } });
        session.handle({ type: 'load', epoch: 1, song: songBytes('loop.muc'), files: [], rhythmRom: null, loops: 1 });
        let guard = 0;
        while (!events.some((event) => event.type === 'end') && guard++ < 2000) {
            while (session.step()) { /* run the queue dry */ }
            const last = pcm.at(-1);
            if (last) session.handleConsumed({ type: 'consumed', epoch: 1, frame: last.startFrame + BLOCK_FRAMES });
        }
        const loaded = events.find((event) => event.type === 'loaded') as Extract<WorkerEvent, { type: 'loaded' }>;
        expect(loaded.info.core).toBeUndefined();
        expect(loaded.measure.result).toBe('loops');
        expect(events.some((event) => event.type === 'end')).toBe(true);
        expect(events.filter((event) => event.type === 'error')).toEqual([]);
        expect(pcm.length).toBeGreaterThan(5);
        expect(core.sampleRate).toBe(RATE);
    });
});
