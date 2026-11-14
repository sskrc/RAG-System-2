/* Mute and solo, and which channels are listed.

   What the screen keeps is the person's own choice: the channels they muted and the ones they soloed (the
   buttons' `aria-pressed`). What the engine is told is the result of both: with any solo, every channel that is not
   soloed is silenced; without, the muted ones. A channel can be both muted and soloed: the solo wins while any
   solo is on, and the mute is still there when the last solo goes off, as a mixing desk does it. */

import type { FmChannelSpec } from './fmView';

export interface MixState {
    /** muteIds the person muted. */
    muted: ReadonlySet<string>;
    /** muteIds the person soloed. */
    solo: ReadonlySet<string>;
}

export const NO_MIX: MixState = { muted: new Set(), solo: new Set() };

/** The muteIds the engine is to silence, given every muteId the song's channels have. */
export function silencedIds(all: readonly string[], mix: MixState): Set<string> {
    if (mix.solo.size > 0) return new Set(all.filter((id) => !mix.solo.has(id)));
    return new Set(all.filter((id) => mix.muted.has(id)));
}

export function muteIdsOf(channels: readonly FmChannelSpec[]): string[] {
    return [...new Set(channels.map((spec) => spec.muteId))];
}

const toggled = (set: ReadonlySet<string>, id: string): Set<string> => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
};

export const toggleMute = (mix: MixState, id: string): MixState => ({ ...mix, muted: toggled(mix.muted, id) });
export const toggleSolo = (mix: MixState, id: string): MixState => ({ ...mix, solo: toggled(mix.solo, id) });

/** FMDSP's `=`: every channel's mute turned over (the muted are heard, the heard are muted). The solos are cleared. */
export function invertMutes(all: readonly string[], mix: MixState): MixState {
    return { muted: new Set(all.filter((id) => !mix.muted.has(id))), solo: new Set() };
}

/** FMDSP's `\`: nothing muted, nothing soloed. */
export const clearMix = (): MixState => NO_MIX;

/** The channels to list: the ones that are always there, and the optional ones once the song has used them. */
export function listedChannels(channels: readonly FmChannelSpec[], used: ReadonlySet<string>): FmChannelSpec[] {
    return channels.filter((spec) => !spec.optional || used.has(spec.id));
}

/** The channel a key mutes (FMDSP's digits), by the key's `code` or `key`. */
export function channelOfDigit(channels: readonly FmChannelSpec[], code: string, key: string): FmChannelSpec | null {
    const wanted = code === 'Minus' || key === '-' ? 'Minus' : /^Numpad[0-9]$/.test(code) ? `Digit${code.slice(6)}` : code;
    return channels.find((spec) => spec.muteCode === wanted) ?? null;
}
