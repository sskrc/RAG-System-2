import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../client';
import { askEarly, takeEarly } from '../early';

afterEach(() => vi.restoreAllMocks());

describe('the reads asked for beside the page\'s code', () => {
    it('are answered once from the early read, then by a read of their own', async () => {
        const get = vi.spyOn(apiClient, 'get').mockImplementation(async (url) => ({ data: `${url} ${get.mock.calls.length}` }));
        askEarly('/a');
        askEarly('/a');
        expect(get).toHaveBeenCalledTimes(1);
        expect((await takeEarly('/a')).data).toBe('/a 1');
        expect((await takeEarly('/a')).data).toBe('/a 2');
    });

    it('hand their failure to the one that takes them', async () => {
        vi.spyOn(apiClient, 'get').mockRejectedValue(new Error('down'));
        askEarly('/b');
        await expect(takeEarly('/b')).rejects.toThrow('down');
    });
});
