import type { PoolStats } from '../../types/api.generated';

/** The pools by mirror group, both in the order of the paths. */
export const poolGroups = (pools: PoolStats[]): [string, PoolStats[]][] => {
    const groups = new Map<string, PoolStats[]>();
    for (const pool of [...pools].sort((a, b) => a.path.localeCompare(b.path))) {
        groups.set(pool.group, [...(groups.get(pool.group) ?? []), pool]);
    }
    return [...groups];
};

/**
 * What the pools hold together. A file is in every pool of its group, so a
 * group holds what the smallest of its pools does; one whose disk is gone says
 * nothing of it (feature-gaps-2026-12-28.md 58).
 */
export const totalCapacity = (pools: PoolStats[]): number =>
    poolGroups(pools).reduce((total, [, group]) => {
        const sizes = group.filter((pool) => !pool.offline).map((pool) => pool.total_bytes);
        return total + (sizes.length > 0 ? Math.min(...sizes) : 0);
    }, 0);

/** The one read first, once it was measured: before that the order is the settings', not a speed. */
export const isFastest = (pool: PoolStats): boolean => pool.read_rank === 0 && pool.performance !== null;
