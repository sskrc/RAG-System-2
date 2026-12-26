import { useEffect, useState } from 'react';
import type { SniffTest } from './sniffTests';

let tests: Readonly<Record<string, SniffTest>> | null = null;
let reading: Promise<void> | null = null;

/**
 * Reads the sniffs' code (`sniffTests.ts`), once. `chooseViewer` answers `needs-head` for a file that has to be looked
 * at until both this and the head are in; a failed read is tried again by the next caller.
 */
export const loadSniffTests = (): Promise<void> => {
    reading ??= import('./sniffTests').then(
        (module) => { tests = module.SNIFF_TESTS; },
        (error: unknown) => { reading = null; throw error; },
    );
    return reading;
};

/** The sniffs, once read. */
export const sniffTests = () => tests;

/**
 * Whether the sniffs are in, reading them once a file on screen has to be looked at (`wanted`). A read that failed is
 * thrown to the error boundary, as a viewer's own code that cannot be read is.
 */
export const useSniffTests = (wanted: boolean): boolean => {
    const [ready, setReady] = useState(() => tests !== null);
    const [failure, setFailure] = useState<{ error: unknown } | null>(null);
    useEffect(() => {
        if (!wanted || ready) return;
        let left = false;
        loadSniffTests().then(
            () => { if (!left) setReady(true); },
            (error: unknown) => { if (!left) setFailure({ error }); },
        );
        return () => { left = true; };
    }, [wanted, ready]);
    if (failure) throw failure.error;
    return ready;
};
