/* The sequencer on its own (no chip): the register writes a program makes, tick by tick. What a note, a gate, a slur, a loop, a volume, a
   pan, an envelope or an LFO does is what the MML reference says (fm-music-viewer-f14c-2026-11-15.md has the table), with the numbers the
   reference does not give as the constants of mucPlayer.ts. */

import { describe, expect, it } from 'vitest';
import { compileMuc } from '../mucCompile';
import { DEFAULT_TIMER_B, MucPlayer, PART_OPS_PER_TICK, TAIL_FRAMES, WRITES_PER_TICK } from '../mucPlayer';
import { SINE_TONE, textBytes } from './mucTestSupport';

interface Write {
    tick: number;
    reg: number;
    val: number;
}

/** The writes of `ticks` ticks of a song (the setup of the chip is not in them), and the player. */
function run(mml: string, ticks: number, tone = true): { writes: Write[]; player: MucPlayer } {
    const program = compileMuc(textBytes(`${tone ? SINE_TONE : ''}${mml}\n`));
    const writes: Write[] = [];
    let tick = -1;
    const player = new MucPlayer(program, { write: (reg, val) => { if (tick >= 0) writes.push({ tick, reg, val }); } });
    player.start();
    for (tick = 0; tick < ticks; tick++) player.runTick();
    return { writes, player };
}

const at = (writes: Write[], reg: number) => writes.filter((w) => w.reg === reg);
const keyOns = (writes: Write[], channel = 0) => at(writes, 0x28).filter((w) => w.val === (0xf0 | channel)).map((w) => w.tick);
const keyOffs = (writes: Write[], channel = 0) => at(writes, 0x28).filter((w) => w.val === channel).map((w) => w.tick);

describe('an FM note', () => {
    it('writes the frequency (the high byte first), then keys on; keys off when its length is over; A4 is the F-number 0x410 of block 4', () => {
        const { writes } = run('A t200 @1 o4 v15 l4 a', 40);
        const first = writes.filter((w) => w.tick === 0).map((w) => `${w.reg.toString(16)}=${w.val.toString(16)}`);
        expect(first.slice(-3)).toEqual(['a4=24', 'a0=10', '28=f0']);
        expect(keyOns(writes)).toEqual([0]);
        expect(keyOffs(writes)).toEqual([32]);
    });

    it('keys off q clocks before the end, and never before the next tick', () => {
        expect(keyOffs(run('A t200 @1 o4 v15 l4 q8 c', 40).writes)).toEqual([24]);
        expect(keyOffs(run('A t200 @1 o4 v15 l4 q99 c', 40).writes)).toEqual([1]);
        expect(keyOffs(run('A t200 @1 o4 v15 l4 q0 c', 40).writes)).toEqual([32]);
    });

    it('does not key off or on between slurred notes, and writes the new pitch where the second begins', () => {
        const { writes } = run('A t200 @1 o4 v15 l4 c&d e', 100);
        expect(keyOns(writes)).toEqual([0, 64]);
        // the second note is not slurred to the third: it keys off where it ends
        expect(keyOffs(writes)).toEqual([64, 96]);
        expect(at(writes, 0xa0).filter((w) => w.tick === 32)).toHaveLength(1);
        // a slur into a rest ends with the note
        expect(keyOffs(run('A t200 @1 o4 v15 l4 c&r4', 70).writes)).toEqual([32]);
    });

    it('takes the pitch of the octave, the transposition and the detune: the F-number of the note, shifted, with the block of the octave', () => {
        const fnum = (mml: string) => {
            const { writes } = run(`A t200 @1 v15 l4 ${mml}`, 2);
            const hi = at(writes, 0xa4)[0].val;
            return { block: hi >> 3, fnum: ((hi & 7) << 8) | at(writes, 0xa0)[0].val };
        };
        expect(fnum('o4 c')).toEqual({ block: 4, fnum: 618 });
        expect(fnum('o5 c')).toEqual({ block: 5, fnum: 618 });
        expect(fnum('o4 >c')).toEqual({ block: 5, fnum: 618 });
        expect(fnum('o4 K12 c')).toEqual({ block: 5, fnum: 618 });
        expect(fnum('o4 K-1 c')).toEqual({ block: 3, fnum: 1167 });
        expect(fnum('o4 D5 c')).toEqual({ block: 4, fnum: 623 });
        expect(fnum('o4 D5 D+3 c')).toEqual({ block: 4, fnum: 626 });
        expect(fnum('o4 D-8 c')).toEqual({ block: 4, fnum: 610 });
        // C- is the B below
        expect(fnum('o4 c-')).toEqual({ block: 3, fnum: 1167 });
        // F-numbers above 11 bits go up a block
        expect(fnum('o4 D2000 b')).toEqual({ block: 5, fnum: 1584 });
    });

    it('writes the tone\'s registers, with the volume cut from the carriers\' total levels (carriers by algorithm), and a pan', () => {
        const { writes } = run('A t200 @1 o4 v8 p1 c', 1);
        const reg = (r: number) => at(writes, r).at(-1)!.val;
        expect(reg(0x30)).toBe(0x01);
        expect(reg(0x50)).toBe(0x1f);
        expect(reg(0x80)).toBe(0x07);
        expect(reg(0xb0)).toBe(0x07);
        // algorithm 7: every operator is a carrier; v8 is 7 steps of 4 down from v15
        expect(reg(0x40)).toBe(28);
        expect(reg(0x48)).toBe(127);
        expect(reg(0xb4)).toBe(0x40);
        for (const [pan, bits] of [[0, 0x00], [1, 0x40], [2, 0x80], [3, 0xc0]]) expect(at(run(`A t200 @1 o4 v8 p${pan} c`, 1).writes, 0xb4).at(-1)!.val, `p${pan}`).toBe(bits);
        // v0 is the total level 127, v15 adds nothing
        expect(at(run('A t200 @1 o4 v0 c', 1).writes, 0x40).at(-1)!.val).toBe(127);
        expect(at(run('A t200 @1 o4 v15 c', 1).writes, 0x40).at(-1)!.val).toBe(0);
        // a relative step moves the volume; a change of volume writes the carriers only
        const relative = run('A t200 @1 o4 v15 l8 c (3 c )1 c', 40).writes;
        expect(at(relative, 0x40).map((w) => [w.tick, w.val]).slice(-2)).toEqual([[16, 12], [32, 8]]);
    });

    it('uses a carrier set per algorithm: algorithm 4 has two carriers (operators 2 and 4) and algorithm 0 has one (operator 4)', () => {
        const tone = (alg: number) => `@2:{ 0, ${alg}\n 31,0,0,7,0,10,0,1,0\n 31,0,0,7,0,20,0,1,0\n 31,0,0,7,0,30,0,1,0\n 31,0,0,7,0,40,0,1,0 }\n`;
        const tl = (alg: number) => {
            const { writes } = run(`${tone(alg)}A t200 @2 o4 v8 c`, 1, false);
            return [0x40, 0x48, 0x44, 0x4c].map((r) => at(writes, r).at(-1)!.val);
        };
        // the registers are operators 1 3 2 4: the TL of operator 1 is 10, of 2 is 20, of 3 is 30, of 4 is 40; 28 is what v8 adds
        expect(tl(0)).toEqual([10, 20, 30, 68]);
        expect(tl(4)).toEqual([10, 48, 30, 68]);
        expect(tl(5)).toEqual([10, 48, 58, 68]);
        expect(tl(7)).toEqual([38, 48, 58, 68]);
    });

    it('is on the second port for the channels H I J, and the channel bits of the key on skip 3', () => {
        const { writes } = run('A t200 @1 o4 v15 c\nC t200 @1 o4 v15 c\nH t200 @1 o4 v15 c\nJ t200 @1 o4 v15 c', 2);
        expect(keyOns(writes, 0)).toEqual([0]);
        expect(keyOns(writes, 2)).toEqual([0]);
        expect(keyOns(writes, 4)).toEqual([0]);
        expect(keyOns(writes, 6)).toEqual([0]);
        expect(at(writes, 0x1a4)).toHaveLength(1);
        expect(at(writes, 0x1a6)).toHaveLength(1);
        expect(at(writes, 0xa6)).toHaveLength(1);
        expect(at(writes, 0xa5)).toHaveLength(0);
    });
});

describe('loops, tempo and the song\'s length', () => {
    it('plays a loop its count of times, takes the way out in the last pass, and a loop point comes back', () => {
        expect(keyOns(run('A t200 @1 o4 l8 [c]3', 80).writes)).toEqual([0, 16, 32]);
        const escape = run('A t200 @1 o4 l8 [c/d]2', 120).writes;
        expect(keyOns(escape)).toEqual([0, 16, 32]);
        expect(at(escape, 0xa0).map((w) => w.val)).toEqual([0x6a, 0xb6, 0x6a]);
        // nested: 2 x (c, 3 x d)
        expect(keyOns(run('A t200 @1 o4 l16 [c [d]3]2', 120).writes)).toHaveLength(8);
        const wrapped = run('A t200 @1 o4 l8 c L d', 80);
        expect(keyOns(wrapped.writes)).toEqual([0, 16, 32, 48, 64]);
        expect(wrapped.player.loops).toBe(3);
    });

    it('counts a song\'s loops as the fewest of the parts that have a loop point, and ends one with none when every part has ended, after the sound has rung out', () => {
        const both = run('A t200 @1 o4 l8 L c\nB t200 @1 o4 l4 L c', 100);
        expect(both.player.loops).toBe(Math.min(both.player.parts[0].wraps, both.player.parts[1].wraps));
        const one = run('A t200 @1 o4 l8 L c\nB t200 @1 o4 l4 c', 100);
        expect(one.player.loops).toBe(one.player.parts[0].wraps);
        const ends = run('A t200 @1 o4 l4 c', 33);
        expect(ends.player.ended).toBe(true);
        expect(ends.player.endedFrame).toBe(32 * 896);
        expect(ends.player.loopCountAt(32 * 896 + TAIL_FRAMES - 1)).toBe(0);
        expect(ends.player.loopCountAt(32 * 896 + TAIL_FRAMES)).toBe(255);
        // a part of a loop point and no note or rest has nothing to loop: it ends
        const idle = run('A t200 L @1', 3);
        expect(idle.player.ended).toBe(true);
        // it ended because there was nothing to loop, not because it was cut for the work it did
        expect(idle.player.parts[0].stalled).toBe(false);
        expect(idle.player.anyStalled).toBe(false);
    });

    it('lets any part change the tempo (timer B: 16 * (256 - t) frames a tick), `T` by the clock, from the next tick on', () => {
        const program = compileMuc(textBytes('A t200 c4 t255 d4\nB T117 c\n'));
        const player = new MucPlayer(program, { write: () => undefined });
        player.start();
        expect(player.period).toBe(16 * (256 - DEFAULT_TIMER_B));
        player.runTick();
        expect(player.tb).toBe(200);
        expect(player.frame).toBe(896);
        for (let i = 0; i < 32; i++) player.runTick();
        expect(player.tb).toBe(255);
        expect(player.period).toBe(16);
        // the tick that sets the tempo is as long as the tempo it sets
        expect(player.frame).toBe(32 * 896 + 16);
        player.runTick();
        expect(player.frame).toBe(32 * 896 + 32);
    });
});

describe('the SSG', () => {
    it('keys on with the envelope\'s attack, mixes the tone in, and writes the period of the octave (C4: 477)', () => {
        const { writes } = run('D t200 @0 o4 v15 l4 c', 40, false);
        expect(at(writes, 7).map((w) => w.val)).toEqual([0xfe]);
        expect([at(writes, 0)[0].val, at(writes, 1)[0].val]).toEqual([477 & 255, 477 >> 8]);
        // preset 0 is a flat envelope: full at once, silent when the note ends (release at once)
        expect(at(writes, 8).map((w) => [w.tick, w.val])).toEqual([[0, 15], [32, 0]]);
    });

    it('runs an envelope: attack from AL by AR, decay by DR to SL, sustain by SR, release by RR after the gate; the volume is v * level / 255', () => {
        const { writes } = run('D t200 E40,100,20,100,1,50 o4 v15 l1 c', 140, false);
        const written = new Map<number, number>();
        at(writes, 8).forEach((w) => written.set(w.tick, w.val));
        // the register keeps what was written: the volume at a tick is the last write at or before it
        const volume = { get: (tick: number) => [...written.entries()].filter(([t]) => t <= tick).sort((a, b) => b[0] - a[0])[0]?.[1], entries: () => written.entries() };
        // AL 40 (160 quarters), AR 100 quarters a tick: 160 -> 260 at the first tick, 15 * 260 / 1020 = 3.8 -> 4
        expect(volume.get(0)).toBe(4);
        const levels = [...volume.entries()].sort((a, b) => a[0] - b[0]);
        const peakAt = levels.reduce((best, entry) => (entry[1] > best[1] ? entry : best));
        expect(peakAt[1]).toBe(15);
        // the sustain sinks slowly after the decay reaches SL 100 (6 of 15), and the release after the gate (tick 128) ends at 0
        expect(volume.get(128)).toBeLessThan(volume.get(60)!);
        expect(levels.at(-1)![1]).toBe(0);
        expect(levels.at(-1)![0]).toBeGreaterThan(128);
        // a lower v scales the same envelope down
        const quiet = run('D t200 E255,255,255,255,0,255 o4 v7 l8 c', 3, false).writes;
        expect(at(quiet, 8)[0].val).toBe(7);
    });

    it('writes the mixer for each channel (P: 1 tone, 2 noise, 3 both, 0 none), the noise frequency, and the preset\'s mixer', () => {
        const mixer = (mml: string) => at(run(mml, 2, false).writes, 7).map((w) => w.val);
        expect(mixer('D t200 P2 o4 c')).toEqual([0xf7]);
        expect(mixer('D t200 P3 o4 c')).toEqual([0xf6]);
        expect(mixer('D t200 P0 o4 c')).toEqual([]);
        expect(mixer('D t200 @9 o4 c')).toEqual([0xf7]);
        expect(mixer('E t200 P1 o4 c')).toEqual([0xfd]);
        expect(at(run('F t200 w21 o4 c', 2, false).writes, 6).map((w) => w.val)).toEqual([21]);
    });

    it('applies the soft LFO to the period (a unit is 1/8 of a period step) and stops it with the note', () => {
        const { writes } = run('D t200 @0 M2,1,40,3 o4 v15 l4 c', 34, false);
        const periods = at(writes, 0).map((w) => [w.tick, w.val + (at(writes, 1).find((x) => x.tick === w.tick)?.val ?? 0) * 256] as const);
        // after the delay of 2 ticks the period moves down (the pitch up) by 40 / 8 a step for 3 steps, then back
        expect(periods[0]).toEqual([0, 477]);
        expect(periods.slice(1, 4).map((p) => p[1])).toEqual([472, 467, 462]);
        expect(periods.length).toBeGreaterThan(8);
    });
});

describe('the rhythm', () => {
    it('plays the drums of the mask with the total level and each drum\'s level and pan, on a note and not on a rest', () => {
        const { writes } = run('G t200 v40,31,20,10,5,2,1 @9 p$12 l8 c r c', 40, false);
        const first = writes.filter((w) => w.tick === 0).map((w) => `${w.reg.toString(16)}=${w.val.toString(16)}`);
        // bass drum (bit 0) and hi-hat (bit 3), the total 40, and the drums' own levels with the pan center (3 << 6)
        expect(first).toEqual(['11=28', '18=df', '1b=c5', '10=9']);
        expect(at(writes, 0x10).map((w) => [w.tick, w.val])).toEqual([[0, 9], [32, 9]]);
        // p$12: the type 2 (the cymbal) to the right
        const pan = run('G t200 v63,31,31,31,31,31,31 p$12 @4 c', 2, false).writes;
        expect(at(pan, 0x1a).at(-1)!.val).toBe((1 << 6) | 31);
        expect(at(run('G t200 @0 c', 2, false).writes, 0x10)).toEqual([]);
    });
});

describe('effects', () => {
    it('sets the hardware LFO (speed on the chip, sensitivities on the channel)', () => {
        const { writes } = run('A t200 @1 o4 v15 H3,3,2 c', 2);
        expect(at(writes, 0x22).map((w) => w.val)).toEqual([0x0b]);
        expect(at(writes, 0xb4).at(-1)!.val).toBe(0xc0 | (3 << 4) | 2);
        // with a sensitivity to the amplitude, the operators answer the LFO
        expect(at(writes, 0x60).at(-1)!.val & 0x80).toBe(0x80);
    });

    it('applies the soft LFO to an FM channel: a triangle of n3 per update, n4 updates up, after the delay', () => {
        const { writes } = run('A t200 @1 o4 v15 l1 M3,2,4,2 c', 40);
        const lows = at(writes, 0xa0).map((w) => [w.tick, w.val] as const);
        expect(lows[0]).toEqual([0, 0x6a]);
        // delay 3, then every 2 ticks: +4, +8, then back down to +4, 0, -4, -8
        expect(lows.slice(1, 7).map((p) => p[1] - 0x6a)).toEqual([4, 8, 4, 0, -4, -8]);
        expect(lows.slice(1, 3).map((p) => p[0])).toEqual([5, 7]);
        // MF0 switches it off
        expect(at(run('A t200 @1 o4 v15 l1 M3,2,4,2 MF0 c', 40).writes, 0xa0)).toHaveLength(1);
    });

    it('makes a portamento: the pitch goes from one note to the other over its length, and ends on the second', () => {
        const { writes } = run('A t200 @1 o4 v15 {c4c+}', 40);
        const lows = at(writes, 0xa0).map((w) => w.val);
        expect(lows[0]).toBe(0x6a);
        expect(lows.at(-1)).toBe(655 & 255);
        expect([...lows].sort((a, b) => a - b)).toEqual(lows);
        expect(keyOns(writes)).toEqual([0]);
    });

    it('reverberates: at the end of the gate the volume is cut by the reference\'s formula and the key stays on until the next note; Rm1 keys off where the note ends', () => {
        const { writes } = run('A t200 @1 o4 v12 l4 R0 RF1 q8 c d', 100);
        // int((12 + 0 + 4) / 2) - 4 = 4: eleven steps of 4 below v15; the next note has its own volume back
        expect(at(writes, 0x40).map((w) => [w.tick, w.val]).slice(-3)).toEqual([[24, 44], [32, 12], [56, 44]]);
        // the sound goes on after the gate, and is keyed off where the next note keys on (and where the part ends)
        expect(keyOffs(writes)).toEqual([32, 64]);
        expect(keyOns(writes)).toEqual([0, 32]);
        // through a rest it rings on; with Rm1 it ends with the note
        expect(keyOffs(run('A t200 @1 o4 v12 l4 R0 RF1 q8 c r d', 140).writes)).toEqual([64, 96]);
        expect(keyOffs(run('A t200 @1 o4 v12 l4 R0 RF1 Rm1 q8 c r d', 140).writes)).toEqual([32, 96]);
        // the SSG's: int((v + R) / 2) of the volume, 12 and R -4 give 4 (of 15)
        const ssg = run('D t200 @0 o4 v12 l4 R-4 RF1 q8 c', 40, false).writes;
        expect(at(ssg, 8).map((w) => [w.tick, w.val])).toEqual([[0, 12], [24, 4], [32, 0]]);
    });

    it('plays an echo of the note n back, a softer step, without making it one of the notes', () => {
        const { writes } = run('A t200 @1 o4 v15 l8 \\=1,3 c \\ d \\', 100);
        const lows = at(writes, 0xa0).map((w) => w.val);
        // c, the echo of c (the same pitch: no write), d, the echo of d (the echo is not in the history: the second echo is d and not c)
        expect(lows).toEqual([0x6a, 0xb6]);
        expect(at(writes, 0x40).filter((w) => w.tick === 16).map((w) => w.val)).toEqual([12]);
        expect(keyOns(writes)).toEqual([0, 16, 32, 48]);
    });

    it('writes a register of the chip by hand (y)', () => {
        expect(at(run('A t200 y16,3 c', 2).writes, 0x10).map((w) => w.val)).toEqual([3]);
    });
});

describe('what a song does not get to do', () => {
    it('is cut when a part runs more than its operations of a tick, or the song more than its work: nothing sounds after, and nothing hangs', () => {
        const bomb = run('A t200 @1 [[[[[[ ]255]255]255]255]255]255 c\nB t200 @1 o4 c', 3);
        expect(bomb.player.parts[0].stalled).toBe(true);
        expect(bomb.player.parts[0].active).toBe(false);
        expect(bomb.player.parts[1].active).toBe(true);
        const quick = run('A t200 @1 [ ]255 [ ]255 [ ]255 c', 3);
        // 765 operations of a loop of nothing is under the budget: the part goes on to its note
        expect(keyOns(quick.writes)).toEqual([0]);
        expect(PART_OPS_PER_TICK).toBeGreaterThan(1000);
    });

    it('makes at most WRITES_PER_TICK writes in a tick (the rest are dropped)', () => {
        const { writes } = run('A [[y1,2]255]3 c', 1);
        expect(writes.length).toBeLessThanOrEqual(WRITES_PER_TICK);
    });

    it('ends a part at `!` and at `:`, and ends nothing that is not ended', () => {
        expect(run('A t200 @1 o4 l8 c ! d', 40).player.ended).toBe(true);
        expect(keyOns(run('A t200 @1 o4 l8 c ! d', 40).writes)).toEqual([0]);
        expect(keyOns(run('A t200 @1 o4 l8 c : d', 40).writes)).toEqual([0]);
        expect(run('A t200 @1 o4 l1 c', 40).player.ended).toBe(false);
    });
});
