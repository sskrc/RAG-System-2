import { uploadJobOutcome } from './jobOutcome';
import type { UploadJob } from './FileUploadContext';

/** How often the rows are drawn again at most while uploads go on: a bar of percents needs no more. */
const DRAW_EVERY_MS = 100;

/**
 * The jobs of `FileUploadProvider`, kept outside React's state.
 *
 * An upload says how far it is many times over, and each word used to copy the whole list: a drop of 10,000 files
 * went through 10,000 rows for each of the 30,000 changes (project-review-fixes-2026-12-26.md). Here a change puts one
 * row in its place, and the list is copied for its readers once per `DRAW_EVERY_MS`. What the user does (a drop, a
 * cancel, a clear) is shown at once, and so is the end of the last job (`flush`).
 */
export const createUploadJobStore = () => {
    let jobs: UploadJob[] = [];
    let placeOf = new Map<string, number>();
    /** What the readers have: replaced, never written to. */
    let shown: readonly UploadJob[] = jobs;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const listeners = new Set<() => void>();

    const flush = () => {
        if (timer !== null) clearTimeout(timer);
        timer = null;
        shown = jobs.slice();
        listeners.forEach((listener) => listener());
    };

    const replaceAll = (next: UploadJob[]) => {
        jobs = next;
        placeOf = new Map(next.map((job, at) => [job.id, at]));
        flush();
    };

    return {
        subscribe: (listener: () => void) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        shown: () => shown,
        get: (id: string): UploadJob | undefined => {
            const at = placeOf.get(id);
            return at === undefined ? undefined : jobs[at];
        },
        add: (added: UploadJob[]) => replaceAll([...jobs, ...added]),
        /** A cancelled job stays cancelled, whatever its requests still say. */
        update: (id: string, updates: Partial<UploadJob>) => {
            const at = placeOf.get(id);
            if (at === undefined || jobs[at].status === 'cancelled') return;
            jobs[at] = { ...jobs[at], ...updates };
            timer ??= setTimeout(flush, DRAW_EVERY_MS);
        },
        cancel: (id: string) => {
            const at = placeOf.get(id);
            if (at === undefined || uploadJobOutcome(jobs[at].status) !== 'active') return;
            jobs[at] = { ...jobs[at], status: 'cancelled' };
            flush();
        },
        cancelAll: () => replaceAll(jobs.map((job) => (uploadJobOutcome(job.status) === 'active' ? { ...job, status: 'cancelled' } : job))),
        /** Keeps the jobs `keep` says; the readers hear nothing when none goes. */
        retain: (keep: (job: UploadJob) => boolean) => {
            const next = jobs.filter(keep);
            if (next.length !== jobs.length) replaceAll(next);
        },
        flush,
        /** The provider is gone: nothing is left to draw. */
        stop: () => {
            if (timer !== null) clearTimeout(timer);
            timer = null;
        },
    };
};

export type UploadJobStore = ReturnType<typeof createUploadJobStore>;
