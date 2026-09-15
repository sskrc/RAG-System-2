import { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient } from '../lib/api/client';

interface Result<T> {
    url: string;
    data?: T;
    error: unknown;
}

/**
 * Fetch one JSON resource, with `null` meaning "nothing to fetch".
 *
 * This replaced the project's single `useSWR` call site. `swr` was a
 * dependency used by exactly one file while the other ~360 fetching effects
 * were hand-written, and one file on a different scheme was the worst of both
 * (remaining.md W-18). What that file actually used from swr was a conditional
 * key, an on-demand refetch, and no revalidate-on-focus — which is this hook.
 *
 * It is deliberately not a shared cache: results are per-hook, like every
 * other fetching effect here.
 */
export function useApiResource<T>(url: string | null): {
    data: T | undefined;
    error: unknown;
    loading: boolean;
    refresh: () => void;
} {
    // The url is stored alongside the result so a change to it makes the old
    // result stale by derivation instead of by a setState in an effect
    // (react-hooks/set-state-in-effect is an error here).
    const [result, setResult] = useState<Result<T> | null>(null);
    const [nonce, setNonce] = useState(0);
    // Only the newest request may write: a late response for a url the caller
    // has already moved off must not overwrite a newer one.
    const requestRef = useRef(0);

    useEffect(() => {
        if (!url) return;
        const request = ++requestRef.current;
        apiClient
            .get<T>(url)
            .then(response => {
                if (request === requestRef.current) {
                    setResult({ url, data: response.data, error: null });
                }
            })
            .catch(caught => {
                if (request === requestRef.current) {
                    setResult({ url, error: caught });
                }
            });
    }, [url, nonce]);

    const refresh = useCallback(() => setNonce(value => value + 1), []);
    // A refresh keeps the previous data visible until the new response lands,
    // so `loading` means "nothing for this url yet", not "a request is open".
    const current = result && result.url === url ? result : null;
    return {
        data: current?.data,
        error: current?.error ?? null,
        loading: url !== null && current === null,
        refresh,
    };
}
