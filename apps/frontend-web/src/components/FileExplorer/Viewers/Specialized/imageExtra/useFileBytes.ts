import { useEffect, useMemo, useState } from 'react';
import { errorMessage } from '../../../../../lib/api';
import { fetchHead } from '../../../../../lib/rangeBuffer';

export type BytesState =
    | { status: 'loading' }
    | { status: 'error'; message: string }
    | { status: 'ready'; bytes: Uint8Array; truncated: boolean };

type Settled = { url: string } & ({ error: string } | { bytes: Uint8Array; truncated: boolean });

/**
 * The bytes of a file (at most `maxBytes` of them), for the viewers that decode a whole file
 * in the browser. The read is a bounded one (`fetchHead`), so a huge file does not fill the tab.
 */
export const useFileBytes = (url: string, maxBytes: number): BytesState => {
    const [settled, setSettled] = useState<Settled | null>(null);
    useEffect(() => {
        let alive = true;
        void (async () => {
            try {
                const head = await fetchHead(url, maxBytes);
                if (alive) setSettled({ url, bytes: head.bytes, truncated: head.truncated });
            } catch (e) {
                if (alive) setSettled({ url, error: errorMessage(e, 'error') });
            }
        })();
        return () => { alive = false; };
    }, [url, maxBytes]);
    // One object per read: the viewers that decode `bytes` in a memo or an effect (blob URLs for the Live Photo's
    // still and video) key it on this, and a new object each render re-ran it each render, revoking the URLs the
    // picture had just been given.
    return useMemo<BytesState>(() => {
        if (!settled || settled.url !== url) return { status: 'loading' };
        if ('error' in settled) return { status: 'error', message: settled.error };
        return { status: 'ready', bytes: settled.bytes, truncated: settled.truncated };
    }, [settled, url]);
};
