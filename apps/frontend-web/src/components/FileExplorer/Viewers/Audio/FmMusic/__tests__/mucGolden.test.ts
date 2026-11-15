/* The golden of the MUCOM88 MML engine, in two parts that do not trust each other.

   1. The compiler and the sequencer's output: the register writes (the frame each is made at, the register, the value) of each song of
      scripts/fm-audio/muc-test/songs, fixed as a digest (`golden-muc.json`). A change to what a command means changes it; update it with
      `UPDATE_MUC_GOLDEN=1` once the change is meant.
   2. The sound: there is no reference implementation to compare a PCM with (the original's driver is not used and its source is not read), so the PCM
      is fixed as a digest of what ymfm's YM2608 makes, and checked against a second run in which ymfm itself is given the same writes at the same frames by
      a loop written here and not by MucCore: the two must be the same bytes. That the page's core adds nothing to the chip's sound is what this holds;
      that the sound is the original's it cannot.

   The PCM of a song is its first 5 seconds (or all of it when shorter, with the rhythm's CC0 image set). */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { compileMuc } from '../mucCompile';
import { MucPlayer, TAIL_FRAMES } from '../mucPlayer';
import { BUILT, newCore, newModule, RATE, renderAll, rhythmRom, sha, songBytes, songNames, TEST_DIR } from './mucTestSupport';

const GOLDEN = path.join(TEST_DIR, 'golden-muc.json');
const MAX_FRAMES = 5 * RATE;

interface Event {
    frame: number;
    reg: number;
    val: number;
}

interface Timeline {
    setup: Event[];
    events: Event[];
    frames: number;
}

/** The writes of a song by themselves: the sequencer into a recording sink, tick by tick, up to `MAX_FRAMES` or the end of the song. */
function timeline(name: string): Timeline {
    const program = compileMuc(songBytes(name));
    let frame = 0;
    let phase: 'setup' | 'play' = 'setup';
    const setup: Event[] = [];
    const events: Event[] = [];
    const player = new MucPlayer(program, { write: (reg, val) => (phase === 'setup' ? setup : events).push({ frame, reg, val }) });
    player.start();
    phase = 'play';
    while (player.frame < MAX_FRAMES && !(player.endedFrame >= 0 && player.frame >= player.endedFrame + TAIL_FRAMES)) {
        frame = player.frame;
        player.runTick();
    }
    return { setup, events, frames: Math.min(MAX_FRAMES, player.endedFrame >= 0 ? player.endedFrame + TAIL_FRAMES : MAX_FRAMES) };
}

const digestOf = (events: Event[]): string => crypto.createHash('sha256').update(events.map((e) => `${e.frame},${e.reg},${e.val}`).join('\n')).digest('hex');

/** The chip given the writes by a loop of this file's own: the setup with no time, then each write at its frame. */
async function replay(t: Timeline): Promise<Int16Array> {
    const m = await newModule();
    m.HEAPU8.set(rhythmRom(), m._fm98_muc_rom_ptr());
    m._fm98_muc_set_rom(1);
    m._fm98_muc_reset(0);
    m._fm98_muc_set_untimed(1);
    for (const w of t.setup) m._fm98_muc_write(w.reg, w.val);
    m._fm98_muc_set_untimed(0);
    const out = new Int16Array(t.frames * 2);
    let pos = 0;
    const advance = (to: number) => {
        while (pos < to) {
            const n = Math.min(4096, to - pos);
            expect(m._fm98_muc_render(n, 1)).toBe(0);
            const at = m._fm98_muc_pcm_ptr() >> 1;
            out.set(m.HEAP16.subarray(at, at + n * 2), pos * 2);
            pos += n;
        }
    };
    for (const w of t.events) {
        advance(Math.min(w.frame, t.frames));
        m._fm98_muc_write(w.reg, w.val);
    }
    advance(t.frames);
    return out;
}

const golden: Record<string, { writes: number; writesSha: string; pcmFrames: number; pcmSha: string }> = fs.existsSync(GOLDEN) ? JSON.parse(fs.readFileSync(GOLDEN, 'utf8')) : {};
/** What UPDATE_MUC_GOLDEN=1 collects (the songs are visited one by one) and writes. */
const updated: Record<string, unknown> = {};

describe('the register writes of the songs (the compiler and the sequencer)', () => {
    for (const name of songNames()) {
        it(`${name}: the writes are the golden's`, () => {
            const t = timeline(name);
            const got = { writes: t.setup.length + t.events.length, writesSha: digestOf([...t.setup, ...t.events]) };
            if (process.env.UPDATE_MUC_GOLDEN === '1') return;
            expect(golden[name], `golden-muc.json has no ${name}: UPDATE_MUC_GOLDEN=1 writes it`).toBeDefined();
            expect(got).toEqual({ writes: golden[name].writes, writesSha: golden[name].writesSha });
        });
    }

    it('make the sounds the golden fixes, the writes of every song are many and none of them is at a frame before the one before', () => {
        for (const name of songNames()) {
            const t = timeline(name);
            expect(t.events.length, name).toBeGreaterThan(0);
            for (let i = 1; i < t.events.length; i++) expect(t.events[i].frame >= t.events[i - 1].frame, name).toBe(true);
        }
    });
});

describe.skipIf(!BUILT)('the PCM of the songs (ymfm\'s YM2608 given those writes)', () => {
    for (const name of songNames()) {
        it(`${name}: the page's core and a loop of ymfm's own make the same bytes, and they are the golden's`, async () => {
            const t = timeline(name);
            const core = await newCore();
            core.load(songBytes(name), [], rhythmRom());
            const fromCore = renderAll(core, t.frames);
            const fromChip = await replay(t);
            expect(sha(fromCore), 'MucCore against the chip given the same writes').toBe(sha(fromChip));
            const got = { pcmFrames: t.frames, pcmSha: sha(fromCore) };
            if (process.env.UPDATE_MUC_GOLDEN === '1') {
                updated[name] = { writes: t.setup.length + t.events.length, writesSha: digestOf([...t.setup, ...t.events]), ...got };
                fs.writeFileSync(GOLDEN, `${JSON.stringify(Object.fromEntries(Object.entries(updated).sort()), null, 2)}\n`);
                return;
            }
            expect(golden[name], `golden-muc.json has no ${name}`).toBeDefined();
            expect(got).toEqual({ pcmFrames: golden[name].pcmFrames, pcmSha: golden[name].pcmSha });
        });
    }
});
