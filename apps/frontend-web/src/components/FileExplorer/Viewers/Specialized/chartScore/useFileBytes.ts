import { useEffect, useMemo, useState } from 'react';
import { fetchHead } from '../../../../../lib/rangeBuffer';
import { useContentUrl } from '../../Common/ShareContext';

/** Text charts and captions: far more than any real one. */
export const TEXT_LIMIT = 32 * 1024 * 1024;
/** Binary captions and CD+G discs. */
export const BINARY_LIMIT = 192 * 1024 * 1024;

export interface FileBytes {
    loading: boolean;
    error: string | null;
    bytes: Uint8Array | null;
    /** The file has more than `maxBytes`; only its head was read. */
    truncated: boolean;
}

interface Result { key: string; bytes?: Uint8Array; truncated?: boolean; error?: string }

/** The head of a file (at most `maxBytes`), read once per file. */
export function useFileBytes(fileUuid: string, shareToken: string | undefined, maxBytes: number): FileBytes {
    const url = useContentUrl(fileUuid, { shareToken });
    const [result, setResult] = useState<Result | null>(null);
    useEffect(() => {
        let cancelled = false;
        fetchHead(url, maxBytes).then(
            head => { if (!cancelled) setResult({ key: url, bytes: head.bytes, truncated: head.truncated }); },
            (e: unknown) => { if (!cancelled) setResult({ key: url, error: e instanceof Error ? e.message : String(e) }); },
        );
        return () => { cancelled = true; };
    }, [url, maxBytes]);
    const current = result?.key === url ? result : null;
    // One object per read, so that a memo or an effect keyed on it does not run again each render.
    return useMemo(() => ({
        loading: current === null,
        error: current?.error ?? null,
        bytes: current?.bytes ?? null,
        truncated: current?.truncated ?? false,
    }), [current]);
}
