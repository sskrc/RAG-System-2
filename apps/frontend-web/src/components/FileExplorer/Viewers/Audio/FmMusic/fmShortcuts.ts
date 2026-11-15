/* The FM viewer's keys: the `fm` scope of the keyboard table (shortcuts/appShortcuts.ts), over the player's.

   The viewer registers two scopes. `player` (usePlayerShortcuts, as the other players do) gives play and pause,
   the ten-second jumps and Home and End. `fm`, here, gives what the player's keys do not have: FMDSP's digits
   (a digit mutes a channel, Shift and a digit solos it), `=` to turn the mutes over and `\` to clear them, Up and
   Down to choose the channel the tone panel shows, and `p` for the panel. The arrows left and right stay the
   preview's (they step between files, never seek). Every key answers only while focus is inside the viewer, and a
   focused slider keeps Up and Down for itself (the handlers decline, as the player's volume key does). */

import type { RefObject } from 'react';
import { useShortcutScope, useShortcuts, type ShortcutHandlerMap } from '../../../../../shortcuts';

export interface FmShortcutCommands {
    /** A digit key (or `-`) was pressed: mute the channel it names. False: it names none. */
    muteByKey(code: string, key: string): boolean;
    soloByKey(code: string, key: string): boolean;
    invertMutes(): void;
    clearMutes(): void;
    selectChannel(direction: -1 | 1): void;
    togglePanel(): void;
}

const isRange = (event: KeyboardEvent): boolean => event.target instanceof HTMLInputElement && event.target.type === 'range';

export function useFmShortcuts(commands: FmShortcutCommands, { root, enabled = true }: { root: RefObject<HTMLElement | null>; enabled?: boolean }): void {
    const scope = useShortcutScope('fm', { enabled });
    const owns = () => Boolean(root.current?.contains(document.activeElement));
    const owned = (run: (event: KeyboardEvent) => boolean | void) => ({ event }: { event: KeyboardEvent }) => {
        if (!owns()) return false;
        return run(event);
    };
    const handlers: ShortcutHandlerMap = {
        'fm.muteChannel': owned((event) => commands.muteByKey(event.code, event.key)),
        'fm.soloChannel': owned((event) => commands.soloByKey(event.code, event.key)),
        'fm.invertMute': owned(() => commands.invertMutes()),
        'fm.clearMute': owned(() => commands.clearMutes()),
        'fm.selectChannel': owned((event) => {
            if (isRange(event)) return false;
            commands.selectChannel(event.key === 'ArrowUp' ? -1 : 1);
        }),
        'fm.togglePanel': owned(() => commands.togglePanel()),
    };
    useShortcuts(scope, handlers);
}
