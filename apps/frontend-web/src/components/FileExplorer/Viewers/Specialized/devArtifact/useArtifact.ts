import { useEffect, useState } from 'react';
import { fetchHead } from '../../../../../lib/rangeBuffer';
import { FormatError } from './model';

export type ArtifactState<T> =
    | { status: 'loading' }
    | { status: 'error'; code: string; detail?: string }
    | { status: 'ready'; value: T; truncated: boolean };

/**
 * Read the head of a file (at most `maxBytes`) and parse it. The result is
 * keyed to the URL, so a result for another file reads as "still loading".
 * `parse` must be a stable function (a module-level one).
 */
export function useArtifact<T>(url: string, maxBytes: number, parse: (bytes: Uint8Array, truncated: boolean) => T): ArtifactState<T> {
    const [result, setResult] = useState<{ key: string; state: ArtifactState<T> } | null>(null);
    useEffect(() => {
        let cancelled = false;
        (async () => {
            let state: ArtifactState<T>;
            try {
                const head = await fetchHead(url, maxBytes);
                state = { status: 'ready', value: parse(head.bytes, head.truncated), truncated: head.truncated };
            } catch (e) {
                state = e instanceof FormatError
                    ? { status: 'error', code: e.code, detail: e.detail }
                    : { status: 'error', code: 'generic', detail: e instanceof Error ? e.message : String(e) };
            }
            if (!cancelled) setResult({ key: url, state });
        })();
        return () => { cancelled = true; };
    }, [url, maxBytes, parse]);
    return result && result.key === url ? result.state : { status: 'loading' };
}
