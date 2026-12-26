import { useCallback, useLayoutEffect, useRef } from 'react';

/**
 * The signal for reads that no effect starts (a click, a message from an embedded editor, a sibling
 * asked for while playing): aborted when the viewer closes or `key`, the file it shows, changes. Ask for
 * it when the read starts. A read an effect starts has that effect's own AbortController instead.
 *
 * A layout effect, so that a child's effects already get the new file's signal.
 */
export function useReadSignal(key: string): () => AbortSignal {
    const controllerRef = useRef<AbortController | null>(null);
    useLayoutEffect(() => {
        const controller = new AbortController();
        controllerRef.current = controller;
        return () => controller.abort();
    }, [key]);
    return useCallback(() => controllerRef.current?.signal ?? AbortSignal.abort(), []);
}
