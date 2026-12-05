// Reading the head of a file and parsing it, for the embedded / automotive /
// robotics viewers. The parse may be async (a CAN log looks up its .dbc).

import { useEffect, useState } from 'react';
import { fetchHead } from '../../../../../lib/rangeBuffer';

/** A parser's refusal: `code` picks the message (`preview.embedded.err.<code>`). */
export class EmbeddedError extends Error {
    constructor(readonly code: string, readonly detail?: string) {
        super(code);
    }
}

export type Loaded<T> =
    | { status: 'loading' }
    | { status: 'error'; code: string; detail?: string }
    | { status: 'ready'; value: T; truncated: boolean };

/**
 * The first `maxBytes` of the file, parsed. The result is keyed to the URL, so
 * a result for another file reads as "still loading". `parse` must be stable
 * (`useCallback`).
 */
export function useLoaded<T>(
    url: string,
    maxBytes: number,
    parse: (bytes: Uint8Array, truncated: boolean) => T | Promise<T>,
): Loaded<T> {
    const [result, setResult] = useState<{ key: string; state: Loaded<T> } | null>(null);
    useEffect(() => {
        let cancelled = false;
        (async () => {
            let state: Loaded<T>;
            try {
                const head = await fetchHead(url, maxBytes);
                state = { status: 'ready', value: await parse(head.bytes, head.truncated), truncated: head.truncated };
            } catch (e) {
                state = e instanceof EmbeddedError
                    ? { status: 'error', code: e.code, detail: e.detail }
                    : { status: 'error', code: 'generic', detail: e instanceof Error ? e.message : String(e) };
            }
            if (!cancelled) setResult({ key: url, state });
        })();
        return () => { cancelled = true; };
    }, [url, maxBytes, parse]);
    return result && result.key === url ? result.state : { status: 'loading' };
}
