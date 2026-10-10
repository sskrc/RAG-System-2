// Limits for the numbers a file dictates to its own parser.
//
// Viewers parse untrusted files on the main thread, so a count read from a
// header ("P 999999999 ...", "ncolors = 1e18", a trailer's u64 object count)
// must never become a loop bound on its own, and a reference that expands into
// more references (a GDS cell, a DXF block, a 3MF component, a Gerber
// step-and-repeat, a plist array) must never be expanded without a ceiling.
// The audit found the same two shapes in a dozen parsers (PA-218, PA-220,
// PA-223 to PA-227, PA-230, PA-236); these are the one copy of each guard.

/**
 * A count the file states, cut down to what the file can actually hold.
 *
 * `value` is the number as written (possibly NaN, negative, fractional or
 * astronomically large), `available` is how many items the data really has
 * room for (tokens left on the line, rows left in the file, bytes left over
 * the item size) and `hardMax` is the viewer's own ceiling. The result is an
 * integer in `[0, min(available, hardMax)]`, so a loop over it ends after the
 * data does, and a short line no longer makes the parser push NaN until the
 * tab runs out of memory.
 */
export function boundedCount(value: number, available: number, hardMax: number): number {
    // Only the stated count is distrusted when infinite; `available` and
    // `hardMax` are the caller's own numbers, and Infinity there means "no
    // bound of this kind". NaN anywhere means nothing can be counted.
    if (!Number.isFinite(value) || Number.isNaN(available) || Number.isNaN(hardMax)) return 0;
    return Math.max(0, Math.floor(Math.min(value, available, hardMax)));
}

/**
 * A budget for expanding references: a ceiling on the total number of
 * expansions, and the stack of the references being expanded right now.
 *
 * The stack is what tells a cycle (a block that inserts itself, directly or
 * through others) from a repeat (the same part used twice in one assembly).
 * A "visited" set shared across the whole walk cannot: it also refuses the
 * second, legitimate use of a part (PA-236). The stack alone is not enough
 * either, because two references per level over thirty levels is 2^30
 * expansions without any cycle; the visit ceiling is what bounds that.
 *
 * Once a charge is refused the budget stays exhausted, so every walker can
 * stop at its next check instead of spinning through the rest of a loop whose
 * bound came from the file (an AREF of 32767 x 32767).
 */
export class ExpansionBudget {
    private used = 0;
    private readonly path = new Set<string>();
    /** A charge was refused: whatever was being built is incomplete. */
    exhausted = false;
    /** A reference was skipped because `maxDepth` references were already open. */
    tooDeep = false;
    /** A reference pointed back at one of its own ancestors and was skipped. */
    cyclic = false;

    /**
     * @param maxVisits total expansions allowed over the whole walk
     * @param maxDepth how many references may be open at once; this also
     *   keeps a long chain of distinct references off the JS call stack
     */
    constructor(readonly maxVisits: number, readonly maxDepth: number = Infinity) {}

    get visits(): number { return this.used; }

    get depth(): number { return this.path.size; }

    /** Something the file asked for was left out by a limit (not by a cycle). */
    get truncated(): boolean { return this.exhausted || this.tooDeep; }

    /**
     * Charge `n` expansions. False, and `exhausted` from then on, once the
     * total would pass the ceiling. A NaN or infinite `n` (a product of two
     * file fields) is refused rather than compared.
     */
    take(n = 1): boolean {
        if (this.exhausted) return false;
        if (!Number.isFinite(n) || n < 0 || this.used + n > this.maxVisits) {
            this.exhausted = true;
            return false;
        }
        this.used += n;
        return true;
    }

    /**
     * Whether `n` more expansions would fit, without spending them. When they
     * would not (or `n` is not a finite count), the budget is exhausted from
     * now on, exactly as a refused `take`. For a loop whose bound comes from
     * the file: one call before it refuses an array of 32767 x 32767 as a
     * whole, instead of finding out one iteration at a time.
     */
    fits(n: number): boolean {
        if (this.exhausted) return false;
        if (!Number.isFinite(n) || n < 0 || this.used + n > this.maxVisits) {
            this.exhausted = true;
            return false;
        }
        return true;
    }

    /**
     * Expand `key` inside `fn`: one visit is charged and `key` is on the
     * ancestor stack while `fn` runs. Returns `fn`'s result, or `undefined`
     * without calling it when `key` is already being expanded (a cycle, which
     * sets `cyclic`), the stack is `maxDepth` deep (`tooDeep`; only this
     * branch is dropped, the walk goes on), or the budget is spent.
     *
     * A reference that is refused is charged one visit as well. The caller
     * still looked at it, and a loop of refused references (an array whose
     * cell is its own ancestor) must run out of budget like any other loop
     * instead of going round for as long as the file says (SD-32).
     */
    enter<T>(key: string, fn: () => T): T | undefined {
        if (this.path.has(key)) {
            this.cyclic = true;
            this.take();
            return undefined;
        }
        if (this.path.size >= this.maxDepth) {
            this.tooDeep = true;
            this.take();
            return undefined;
        }
        if (!this.take()) return undefined;
        this.path.add(key);
        try {
            return fn();
        } finally {
            this.path.delete(key);
        }
    }
}
