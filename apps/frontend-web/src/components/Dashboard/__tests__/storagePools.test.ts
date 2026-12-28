import { describe, expect, it } from 'vitest';
import type { PoolStats } from '../../../types/api.generated';
import { isFastest, poolGroups, totalCapacity } from '../storagePools';

const speed = { latency_us: 1, seq_read_mbps: 1, seq_write_mbps: 1, rand_read_iops: 1 };
const pool = (path: string, group: string, total: number, read_rank: number | null): PoolStats => ({
    path, group, total_bytes: total, available_bytes: total, used_bytes: 0,
    offline: read_rank === null, read_rank, performance: read_rank === null ? null : speed,
});

describe('the storage pools on the dashboard (feature-gaps-2026-12-28.md 58)', () => {
    const pools = [pool('/b', 'mirror', 10, 1), pool('/a', 'mirror', 8, 0), pool('/c', 'mirror', 0, null), pool('/d', 'big', 100, 2), pool('/e', 'gone', 0, null)];

    it('count each mirror group once, by the smallest pool in use', () => {
        expect(totalCapacity(pools)).toBe(108);
        expect(totalCapacity([])).toBe(0);
        expect(poolGroups(pools).map(([name, group]) => [name, group.map((one) => one.path)])).toEqual([
            ['mirror', ['/a', '/b', '/c']], ['big', ['/d']], ['gone', ['/e']],
        ]);
    });

    it('the fastest is the one read first, once measured', () => {
        expect(pools.filter(isFastest).map((one) => one.path)).toEqual(['/a']);
        expect(isFastest({ ...pools[1], performance: null })).toBe(false);
    });
});
