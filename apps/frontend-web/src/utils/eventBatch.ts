/**
 * A stream's events gathered until it has been quiet for `delayMs`, then
 * handed over as one batch: the explorer's file-system events and the photos
 * view's, which each kept the same timer and list (AR-91,
 * frontend-structure-followups-2026-10-15.md D2).
 */
export class EventBatch<T> {
    private pending: T[] = [];
    private timer: ReturnType<typeof setTimeout> | null = null;

    constructor(private readonly delayMs = 300) {}

    /** Adds `event`. `flush` (the last one given) gets the batch once no event came for `delayMs`. */
    add(event: T, flush: (events: T[]) => void) {
        this.pending.push(event);
        if (this.timer !== null) clearTimeout(this.timer);
        this.timer = setTimeout(() => {
            this.timer = null;
            const events = this.pending;
            this.pending = [];
            if (events.length > 0) flush(events);
        }, this.delayMs);
    }

    /** Drops what is gathering. */
    cancel() {
        if (this.timer !== null) clearTimeout(this.timer);
        this.timer = null;
        this.pending = [];
    }
}
