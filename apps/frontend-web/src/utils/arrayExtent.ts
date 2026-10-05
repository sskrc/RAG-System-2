/*
 * Largest / smallest value of an array without `Math.max(...values)`.
 *
 * Spreading passes every element as an argument, and V8 throws
 * "Maximum call stack size exceeded" (a RangeError) once the count passes
 * what fits on the stack - somewhere between 125 000 and 150 000. A long
 * FASTQ read's quality values or a big MIDI file's notes reached that and
 * took the whole viewer down (PA-210, PA-213).
 *
 * Same answers as Math.max / Math.min otherwise (up to the sign of a zero):
 * -Infinity / Infinity for an empty array, NaN as soon as one value is NaN.
 */

export function arrayMax(values: ArrayLike<number>): number;
export function arrayMax<T>(items: ArrayLike<T>, pick: (item: T, index: number) => number): number;
export function arrayMax<T>(items: ArrayLike<T>, pick?: (item: T, index: number) => number): number {
    let max = -Infinity;
    for (let i = 0; i < items.length; i++) {
        const v = pick ? pick(items[i], i) : (items[i] as unknown as number);
        if (v > max) max = v;
        else if (v !== v) return NaN;
    }
    return max;
}

export function arrayMin(values: ArrayLike<number>): number;
export function arrayMin<T>(items: ArrayLike<T>, pick: (item: T, index: number) => number): number;
export function arrayMin<T>(items: ArrayLike<T>, pick?: (item: T, index: number) => number): number {
    let min = Infinity;
    for (let i = 0; i < items.length; i++) {
        const v = pick ? pick(items[i], i) : (items[i] as unknown as number);
        if (v < min) min = v;
        else if (v !== v) return NaN;
    }
    return min;
}
