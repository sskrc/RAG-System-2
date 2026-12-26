import { lazy, useEffect, useState, type ComponentType, type LazyExoticComponent } from 'react';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- as React.lazy's own: any props
type AnyComponent = ComponentType<any>;

/** What {@link usePart} and the ones who read a part ahead need of it. */
export interface Readable {
    /** Reads the code ahead of the first drawing. A failure is left to the drawing, which asks again and tells. */
    prepare: () => Promise<void>;
    /** Whether the code is here, so that the part is drawn at once. */
    isHere: () => boolean;
}

export type LazyPart<T extends AnyComponent> = LazyExoticComponent<T> & Readable;

/**
 * `React.lazy`, for code that can be here before it is drawn.
 *
 * `lazy` draws the fallback even for code that has arrived, because a promise
 * answers a moment later at the earliest; and once a fallback is on the page
 * React leaves it there for 300 ms, whatever arrives meanwhile. The shell and
 * then the page in it cost the app 600 ms that way, with everything there to
 * draw them (performance-2026-12-26.md). Code that is here answers at once;
 * {@link usePart} is for what may still be on its way.
 */
export const lazyPart = <T extends AnyComponent>(load: () => Promise<{ default: T }>): LazyPart<T> => {
    let here: { default: T } | undefined;
    let reading: Promise<{ default: T }> | undefined;
    const read = () => (reading ??= load().then(
        (module) => (here = module),
        (error: unknown) => {
            reading = undefined;
            throw error;
        },
    ));
    const part = lazy(() => {
        const module = here;
        if (!module) return read();
        // A thenable, as `lazy` takes, that answers inside `then`.
        const answered: Pick<Promise<{ default: T }>, 'then'> = {
            then: (onAnswer) => Promise.resolve(onAnswer?.(module)) as never,
        };
        return answered as Promise<{ default: T }>;
    });
    return Object.assign(part, {
        prepare: () => read().then(() => undefined, () => undefined),
        isHere: () => here !== undefined,
    });
};

/**
 * Whether to draw `part` now. False while its code is read: the caller draws
 * what it shows meanwhile itself, and not as a `Suspense` fallback, which
 * React would hold on the page for 300 ms ({@link lazyPart}). True when the
 * reading failed, too: drawn, the part asks once more and throws to the
 * boundary around it.
 */
export const usePart = (part: Readable): boolean => {
    const [asked, setAsked] = useState<Readable | null>(null);
    const ready = asked === part || part.isHere();
    useEffect(() => {
        if (ready) return;
        let gone = false;
        void part.prepare().then(() => { if (!gone) setAsked(part); });
        return () => { gone = true; };
    }, [part, ready]);
    return ready;
};
