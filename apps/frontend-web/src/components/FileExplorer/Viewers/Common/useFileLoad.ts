import { useCallback, useEffect, useMemo, useState } from 'react';
import { fetchHead, type HeadBytes } from '../../../../lib/rangeBuffer';
import { FileFormatError } from './fileFormatError';

// Reading a file for a viewer. One copy: chart, animation, picture, audio, embedded, developer and
// game viewers each had their own, and none of them stopped the transfer when the viewer closed
// (project-review-fixes-2026-12-26.md).

export type FileLoad<T> =
    | { status: 'loading' }
    | { status: 'error'; error: unknown }
    | { status: 'ready'; value: T };

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const LOADING = { status: 'loading' } as const;

/**
 * Runs `load` once and gives its result. `load` is what names the read, so it must be stable
 * (`useCallback` over the URL and whatever else it reads): another function is another file, whose
 * state starts from "loading". The signal is aborted when the viewer closes or the file changes, and
 * nothing of the abandoned read is reported; until then it stays usable, for reads that follow the load.
 */
export function useFileLoad<T>(load: (signal: AbortSignal) => Promise<T>): FileLoad<T> {
    const [settled, setSettled] = useState<{ load: unknown; state: FileLoad<T> } | null>(null);
    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        void (async () => {
            let state: FileLoad<T>;
            try {
                state = { status: 'ready', value: await load(signal) };
            } catch (error) {
                state = { status: 'error', error };
            }
            if (!signal.aborted) setSettled({ load, state });
        })();
        return () => controller.abort();
    }, [load]);
    // The stored object, not a new one: viewers key their decoding (and blob URLs) on it.
    return settled?.load === load ? settled.state : LOADING;
}

export type FileBytes =
    | { status: 'loading' }
    | { status: 'error'; message: string }
    /** `truncated`: the file is longer than `maxBytes`, and `bytes` is its head. */
    | ({ status: 'ready' } & HeadBytes);

/** At most `maxBytes` bytes of the file at `url`. The result is the same object from render to render. */
export function useFileBytes(url: string, maxBytes: number): FileBytes {
    const load = useFileLoad(useCallback((signal: AbortSignal) => fetchHead(url, maxBytes, { signal }), [url, maxBytes]));
    return useMemo<FileBytes>(() => {
        if (load.status === 'ready') return { status: 'ready', ...load.value };
        return load.status === 'error' ? { status: 'error', message: messageOf(load.error) } : load;
    }, [load]);
}

export type ParsedHead<T> =
    | { status: 'loading' }
    | { status: 'error'; code: string; detail?: string }
    | { status: 'ready'; value: T; truncated: boolean };

/**
 * The first `maxBytes` bytes of the file, parsed. `parse` must be stable (a module-level function or a
 * `useCallback`); it may be async, and gets the signal for what else it reads (a CAN log looks up its `.dbc`).
 */
export function useParsedHead<T>(
    url: string,
    maxBytes: number,
    parse: (bytes: Uint8Array, truncated: boolean, signal: AbortSignal) => T | Promise<T>,
): ParsedHead<T> {
    const load = useFileLoad(useCallback(async (signal: AbortSignal) => {
        const head = await fetchHead(url, maxBytes, { signal });
        // Not worth parsing for a viewer that is gone.
        signal.throwIfAborted();
        return { value: await parse(head.bytes, head.truncated, signal), truncated: head.truncated };
    }, [url, maxBytes, parse]));
    return useMemo<ParsedHead<T>>(() => {
        if (load.status === 'ready') return { status: 'ready', ...load.value };
        if (load.status === 'loading') return load;
        const { error } = load;
        return error instanceof FileFormatError
            ? { status: 'error', code: error.code, detail: error.detail }
            : { status: 'error', code: 'generic', detail: messageOf(error) };
    }, [load]);
}
