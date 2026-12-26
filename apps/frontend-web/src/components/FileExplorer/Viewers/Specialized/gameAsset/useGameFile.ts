import { useCallback } from 'react';
import { readRange } from '../../../../../lib/rangeBuffer';
import { useContentUrl } from '../../Common/ShareContext';
import { useFileLoad } from '../../Common/useFileLoad';
import type { Io } from './binary';

const FIRST_READ = 256 * 1024;

/** Range access to the file at `url`: the size from the first read, then one Range request per read beyond it, until `signal` is aborted. */
async function openIo(url: string, signal: AbortSignal): Promise<Io> {
    const first = await readRange(url, 0, FIRST_READ, { signal });
    const size = first.totalBytes ?? first.bytes.length;
    const head = first.offset === 0 ? first.bytes : new Uint8Array(0);
    return {
        size,
        read: async (start, end) => {
            const s = Math.max(0, Math.floor(start)), e = Math.min(size, Math.floor(end));
            if (e <= s) return new Uint8Array(0);
            if (e <= head.length) return head.subarray(s, e);
            const r = await readRange(url, s, e, { signal });
            // A server that ignored Range answers from byte 0.
            return r.offset === 0 && s > 0 ? r.bytes.subarray(s, e) : r.bytes;
        },
    };
}

export interface GameFile<T> { loading: boolean; error: string | null; value: T | null; io: Io | null }

/**
 * Opens the file with range access and runs `load` on it once per file. `load`
 * must be the same function from render to render (a module-level one, or a
 * memo over the file's name): it is the parse of this format.
 */
export function useGameFile<T>(
    fileUuid: string,
    shareToken: string | undefined,
    load: (io: Io) => Promise<T>,
): GameFile<T> {
    const url = useContentUrl(fileUuid, { shareToken });
    const file = useFileLoad(useCallback(async (signal: AbortSignal) => {
        const io = await openIo(url, signal);
        return { io, value: await load(io) };
    }, [url, load]));
    if (file.status === 'ready') return { loading: false, error: null, value: file.value.value, io: file.value.io };
    if (file.status === 'loading') return { loading: true, error: null, value: null, io: null };
    return { loading: false, error: file.error instanceof Error ? file.error.message : String(file.error), value: null, io: null };
}
