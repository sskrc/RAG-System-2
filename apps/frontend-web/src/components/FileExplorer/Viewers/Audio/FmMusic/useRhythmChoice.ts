/* Which rhythm image a song is loaded with (rhythmRom.ts), once the shipped one has been had.

   Null while the shipped image is being fetched: the song is not loaded before, because the engine takes the image at load and
   a song loaded without it would play its rhythm silent. */

import { useEffect, useMemo, useState } from 'react';
import { chooseRhythm, type RhythmChoice } from './rhythmRom';
import type { FmEngineView } from './fmView';

type Shipped = { engine: FmEngineView; rom: Uint8Array | null };

export function useRhythmChoice(engine: FmEngineView, personsRom: Uint8Array | null | undefined): RhythmChoice | null {
    const [shipped, setShipped] = useState<Shipped | null>(null);
    useEffect(() => {
        if (!engine.features.rhythmRom) return undefined;
        let live = true;
        engine.shippedRhythmRom().then(
            (rom) => { if (live) setShipped({ engine, rom }); },
            () => { if (live) setShipped({ engine, rom: null }); },
        );
        return () => { live = false; };
    }, [engine]);
    const ready = shipped?.engine === engine ? shipped : null;
    return useMemo(() => {
        if (!engine.features.rhythmRom) return { rom: null, source: 'none' as const, refused: null };
        return ready ? chooseRhythm(personsRom, ready.rom) : null;
    }, [engine, ready, personsRom]);
}
