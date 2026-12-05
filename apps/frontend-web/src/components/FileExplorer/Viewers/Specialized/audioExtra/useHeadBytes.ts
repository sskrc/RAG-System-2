import { useEffect, useState } from 'react';
import { fetchHead, type HeadBytes } from '../../../../../lib/rangeBuffer';

export interface HeadState {
    loading: boolean;
    error: string | null;
    head: HeadBytes | null;
}

/** The first `maxBytes` bytes of the file at `url`; "loading" while the result belongs to another url. */
export function useHeadBytes(url: string, maxBytes: number): HeadState {
    const key = `${url}|${maxBytes}`;
    const [result, setResult] = useState<{ key: string; head?: HeadBytes; error?: string } | null>(null);
    useEffect(() => {
        let cancelled = false;
        fetchHead(url, maxBytes).then(
            head => { if (!cancelled) setResult({ key, head }); },
            (e: unknown) => { if (!cancelled) setResult({ key, error: e instanceof Error ? e.message : String(e) }); },
        );
        return () => { cancelled = true; };
    }, [key, url, maxBytes]);
    const current = result?.key === key ? result : null;
    return { loading: current === null, error: current?.error ?? null, head: current?.head ?? null };
}
