import { describe, expect, it } from 'vitest';
import { reconnectDelayMs } from '../useReconnectingEventSource';

describe('reconnectDelayMs', () => {
    it('starts at the retry delay, doubles per failure in a row, and stops at the cap (PA-290)', () => {
        expect(reconnectDelayMs(1, 1500, 30_000)).toBe(1500);
        expect(reconnectDelayMs(2, 1500, 30_000)).toBe(3000);
        expect(reconnectDelayMs(3, 1500, 30_000)).toBe(6000);
        expect(reconnectDelayMs(10, 1500, 30_000)).toBe(30_000);
    });
});
