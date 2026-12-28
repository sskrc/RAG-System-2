import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import { formatExpiry } from '../expiry';

const t = ((key: string, options?: { date?: string }) => (options?.date ? `${key}:${options.date}` : key)) as unknown as TFunction;
const at = new Date(2026, 11, 28, 15, 7).getTime();

describe('formatExpiry', () => {
    it('gives the day and the time', () => {
        const text = formatExpiry(at / 1000, t, at - 1);
        expect(text).toContain('2026');
        expect(text).toMatch(/:07/);
        expect(text).not.toContain('sidebar.');
    });

    it('says so once it is past', () => {
        expect(formatExpiry(at / 1000, t, at + 1)).toBe(`sidebar.expired:${formatExpiry(at / 1000, t, at)}`);
    });

    it('is "never" without one', () => {
        expect(formatExpiry(null, t)).toBe('sidebar.noExpiry');
    });
});
