import { describe, expect, it } from 'vitest';
import { channelOfDigit, clearMix, invertMutes, listedChannels, muteIdsOf, NO_MIX, silencedIds, toggleMute, toggleSolo, type MixState } from '../fmChannels';
import { PMD_CHANNELS } from '../pmdView';

const ALL = muteIdsOf(PMD_CHANNELS);
const mix = (muted: string[], solo: string[] = []): MixState => ({ muted: new Set(muted), solo: new Set(solo) });
const sorted = (set: ReadonlySet<string>) => [...set].sort();

describe('what is silenced', () => {
    it('is the muted channels when nothing is soloed', () => {
        expect(sorted(silencedIds(ALL, mix(['fm1', 'ssg2'])))).toEqual(['fm1', 'ssg2']);
        expect(silencedIds(ALL, NO_MIX).size).toBe(0);
    });

    it('is every channel but the soloed ones when any is soloed', () => {
        const silenced = silencedIds(ALL, mix([], ['fm2', 'rhythm']));
        expect(silenced.has('fm2')).toBe(false);
        expect(silenced.has('rhythm')).toBe(false);
        expect(silenced.size).toBe(ALL.length - 2);
    });

    it('lets a solo win over a mute of the same channel, and brings the mute back when the solo goes', () => {
        const both = mix(['fm1'], ['fm1']);
        expect(silencedIds(ALL, both).has('fm1')).toBe(false);
        expect(sorted(silencedIds(ALL, toggleSolo(both, 'fm1')))).toEqual(['fm1']);
    });

    it('treats FM3 and its extra parts as one channel (they share a muteId)', () => {
        expect(ALL.filter((id) => id === 'fm3')).toHaveLength(1);
        expect(PMD_CHANNELS.filter((spec) => spec.muteId === 'fm3').map((spec) => spec.id)).toEqual(['fm3', 'fm3b', 'fm3c', 'fm3d']);
    });
});

describe('the buttons and keys', () => {
    it('toggles a mute and a solo on and off, without touching the other', () => {
        const muted = toggleMute(NO_MIX, 'fm1');
        expect(muted.muted.has('fm1')).toBe(true);
        expect(muted.solo.size).toBe(0);
        expect(toggleMute(muted, 'fm1').muted.has('fm1')).toBe(false);
        const soloed = toggleSolo(muted, 'fm2');
        expect(soloed.muted.has('fm1')).toBe(true);
        expect(soloed.solo.has('fm2')).toBe(true);
        // the state it was given is not changed
        expect(muted.solo.size).toBe(0);
    });

    it('turns the mutes over (`=`) and clears them (`\\`), as FMDSP does', () => {
        const inverted = invertMutes(ALL, mix(['fm1', 'fm2'], ['ssg1']));
        expect(inverted.muted.has('fm1')).toBe(false);
        expect(inverted.muted.has('fm3')).toBe(true);
        expect(inverted.muted.size).toBe(ALL.length - 2);
        expect(inverted.solo.size).toBe(0);
        expect(clearMix()).toEqual(NO_MIX);
    });

    it("names the channel a digit mutes: 1-6 FM, 7-9 SSG, 0 the rhythm, - the ADPCM (FMDSP's)", () => {
        const idOf = (code: string, key = '') => channelOfDigit(PMD_CHANNELS, code, key)?.id;
        expect([1, 2, 3, 4, 5, 6].map((n) => idOf(`Digit${n}`))).toEqual(['fm1', 'fm2', 'fm3', 'fm4', 'fm5', 'fm6']);
        expect([7, 8, 9].map((n) => idOf(`Digit${n}`))).toEqual(['ssg1', 'ssg2', 'ssg3']);
        expect(idOf('Digit0')).toBe('rhythm');
        expect(idOf('Minus', '-')).toBe('adpcm');
        expect(idOf('', '-')).toBe('adpcm');
        // the number pad does the same
        expect(idOf('Numpad4')).toBe('fm4');
        expect(idOf('KeyA')).toBeUndefined();
    });

    it('lists the optional channels (FM3 extra parts, PPZ8) only once the song has used them', () => {
        expect(listedChannels(PMD_CHANNELS, new Set()).map((spec) => spec.id)).toEqual(['fm1', 'fm2', 'fm3', 'fm4', 'fm5', 'fm6', 'ssg1', 'ssg2', 'ssg3', 'rhythm', 'adpcm']);
        const some = listedChannels(PMD_CHANNELS, new Set(['fm3b', 'ppz2'])).map((spec) => spec.id);
        expect(some).toContain('fm3b');
        expect(some).toContain('ppz2');
        expect(some).not.toContain('ppz1');
        // in the order of the engine's list, not the order they were found
        expect(some.indexOf('fm3b')).toBeLessThan(some.indexOf('fm4'));
    });
});
