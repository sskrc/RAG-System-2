/**
 * A 2D context that accepts every call and draws nothing, counting the calls
 * by name. For tests that only need a draw function to return (and to know
 * how much it drew), without a DOM canvas.
 */
export const countingContext = (): { ctx: CanvasRenderingContext2D; calls: Map<string, number> } => {
    const calls = new Map<string, number>();
    const state: Record<string | symbol, unknown> = {};
    const ctx = new Proxy(state, {
        get(target, key) {
            if (key in target) return target[key];
            return (...args: unknown[]) => {
                calls.set(String(key), (calls.get(String(key)) ?? 0) + 1);
                if (key === 'measureText') return { width: String(args[0] ?? '').length * 6 };
                if (key === 'createLinearGradient' || key === 'createRadialGradient') return { addColorStop() {} };
                if (key === 'getLineDash') return [];
                return undefined;
            };
        },
        set(target, key, value) {
            target[key] = value;
            return true;
        },
    });
    return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
};
