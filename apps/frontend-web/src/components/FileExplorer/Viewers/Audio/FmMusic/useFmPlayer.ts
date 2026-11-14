/* The FM player as a screen holds it: made when the screen is on, ended when it goes, and never used after.

   An `FmPlayer` cannot be used after `dispose()`, and React may run a screen's effects twice in a row (StrictMode
   mounts, unmounts and mounts again) and may unmount a screen at any time. So the player is not made in render
   (a render may be thrown away) and not kept in state that outlives an unmount: it is a holder's. The holder
   makes a player when the first listener subscribes, ends it when the last one goes, and makes a new one for the
   next. `useSyncExternalStore` subscribes in an effect, so a screen that is mounted, unmounted and mounted again
   has the second player, and the first is ended. Before the first subscription there is no player (`null`): the
   screen draws its loading state.

   Nothing here plays: `play()` is called by the screen from a click or a key and from nowhere else (the browser
   starts an AudioContext only for a gesture of the person). */

import { useMemo, useSyncExternalStore } from 'react';
import { FmPlayer, type FmEnvironment, type FmSnapshot } from './fmPlayer';

export interface FmPlayerHolder {
    subscribe(listener: () => void): () => void;
    getPlayer(): FmPlayer | null;
}

export function createPlayerHolder(createEnvironment: () => FmEnvironment): FmPlayerHolder {
    const listeners = new Set<() => void>();
    let player: FmPlayer | null = null;
    return {
        subscribe(listener) {
            listeners.add(listener);
            if (player === null) {
                player = new FmPlayer(createEnvironment());
                for (const notify of [...listeners]) notify();
            }
            return () => {
                listeners.delete(listener);
                if (listeners.size === 0 && player !== null) {
                    const ended = player;
                    player = null;
                    ended.dispose();
                    // the screen that is still there (another subscriber added later, or React's second pass) is told the player is gone
                }
            };
        },
        getPlayer: () => player,
    };
}

const NO_SUBSCRIBE = () => () => undefined;
const NO_SNAPSHOT = (): FmSnapshot | null => null;

export interface UseFmPlayer {
    /** Null until the screen is mounted. */
    player: FmPlayer | null;
    /** Null while there is no player. */
    snapshot: FmSnapshot | null;
}

export function useFmPlayer(createEnvironment: () => FmEnvironment): UseFmPlayer {
    // one holder per screen and per engine: a screen shown for another engine makes its own
    const holder = useMemo(() => createPlayerHolder(createEnvironment), [createEnvironment]);
    const player = useSyncExternalStore(holder.subscribe, holder.getPlayer, holder.getPlayer);
    const snapshot = useSyncExternalStore(player ? player.subscribe : NO_SUBSCRIBE, player ? player.getSnapshot : NO_SNAPSHOT, player ? player.getSnapshot : NO_SNAPSHOT);
    return { player, snapshot };
}
