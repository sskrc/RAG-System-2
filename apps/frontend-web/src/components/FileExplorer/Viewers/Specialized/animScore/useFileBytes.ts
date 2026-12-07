import { useEffect, useState } from 'react';
import { fetchHead } from '../../../../../lib/rangeBuffer';

export type FileBytes =
    | { status: 'loading' }
    | { status: 'error'; tooLarge: boolean }
    | { status: 'ready'; bytes: Uint8Array };

const LOADING: FileBytes = { status: 'loading' };

/**
 * The whole file, or an error when it is longer than `maxBytes` (the part of it read is never enough
 * for a format that needs all of it). The result is stable between renders and belongs to one URL.
 */
export function useFileBytes(url: string, maxBytes: number): FileBytes {
    const key = `${url}|${maxBytes}`;
    const [result, setResult] = useState<{ key: string; value: FileBytes } | null>(null);
    useEffect(() => {
        let cancelled = false;
        (async () => {
            let value: FileBytes;
            try {
                const head = await fetchHead(url, maxBytes);
                value = head.truncated ? { status: 'error', tooLarge: true } : { status: 'ready', bytes: head.bytes };
            } catch {
                value = { status: 'error', tooLarge: false };
            }
            if (!cancelled) setResult({ key, value });
        })();
        return () => { cancelled = true; };
    }, [url, maxBytes, key]);
    return result?.key === key ? result.value : LOADING;
}
