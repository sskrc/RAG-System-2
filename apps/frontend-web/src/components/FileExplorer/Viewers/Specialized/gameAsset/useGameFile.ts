import { useEffect, useState } from 'react';
import { readRange } from '../../../../../lib/rangeBuffer';
import { useContentUrl } from '../../Common/ShareContext';
import { GameAssetError, type Io } from './binary';

const FIRST_READ = 256 * 1024;

/** Range access to the file at `url`: the size from the first read, then one Range request per read beyond it. */
async function openIo(url: string): Promise<Io> {
    const first = await readRange(url, 0, FIRST_READ);
    const size = first.totalBytes ?? first.bytes.length;
    const head = first.offset === 0 ? first.bytes : new Uint8Array(0);
    return {
        size,
        read: async (start, end) => {
            const s = Math.max(0, Math.floor(start)), e = Math.min(size, Math.floor(end));
            if (e <= s) return new Uint8Array(0);
            if (e <= head.length) return head.subarray(s, e);
            const r = await readRange(url, s, e);
            // A server that ignored Range answers from byte 0.
            return r.offset === 0 && s > 0 ? r.bytes.subarray(s, e) : r.bytes;
        },
    };
}

export interface GameFile<T> { loading: boolean; error: string | null; value: T | null; io: Io | null }

interface Settled<T> { key: string; value?: T; io?: Io; error?: string }

/**
 * Opens the file with range access and runs `load` on it once per file. `load`
 * must be the same function from render to render (a module-level one): it
 * is the parse of this format, with the file's name as `key` when two names
 * of one viewer parse differently.
 */
export function useGameFile<T>(
    fileUuid: string,
    shareToken: string | undefined,
    key: string,
    load: (io: Io) => Promise<T>,
): GameFile<T> {
    const url = useContentUrl(fileUuid, { shareToken });
    const full = `${url}\n${key}`;
    const [settled, setSettled] = useState<Settled<T> | null>(null);
    useEffect(() => {
        let cancelled = false;
        openIo(url)
            .then(async (io) => ({ io, value: await load(io) }))
            .then(
                ({ io, value }) => { if (!cancelled) setSettled({ key: full, value, io }); },
                (e: unknown) => { if (!cancelled) setSettled({ key: full, error: e instanceof GameAssetError ? e.message : e instanceof Error ? e.message : String(e) }); },
            );
        return () => { cancelled = true; };
    }, [url, full, load]);
    const current = settled?.key === full ? settled : null;
    return { loading: current === null, error: current?.error ?? null, value: current?.value ?? null, io: current?.io ?? null };
}
