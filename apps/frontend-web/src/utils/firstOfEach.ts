/** The first of the items under each key, in their order. */
export const firstOfEach = <T, K>(items: readonly T[], keyOf: (item: T) => K): T[] => {
    const seen = new Set<K>();
    return items.filter((item) => {
        const key = keyOf(item);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
};
