// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readUserChange, watchUserChanges } from '../userChanges';

// chat-live-sync-2026-12-15.md: one stream of the user's changes for the page, however many parts listen.

class FakeSource {
    static made: FakeSource[] = [];
    onopen: (() => void) | null = null;
    onmessage: ((event: MessageEvent<string>) => void) | null = null;
    onerror: (() => void) | null = null;
    closed = false;
    constructor(readonly url: string) {
        FakeSource.made.push(this);
    }
    close() {
        this.closed = true;
    }
    say(data: object) {
        this.onmessage?.({ data: JSON.stringify(data) } as MessageEvent<string>);
    }
}

const listener = () => ({ onChange: vi.fn(), onResync: vi.fn() });

beforeEach(() => {
    FakeSource.made = [];
    vi.useFakeTimers();
    vi.stubGlobal('EventSource', FakeSource);
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('readUserChange', () => {
    it('reads a change of a conversation, and a call to read everything again', () => {
        expect(readUserChange('{"type":"chat","session_id":"s1","change":"turn_started"}')).toEqual({ sessionId: 's1', change: 'turn_started' });
        expect(readUserChange('{"type":"resync"}')).toBe('resync');
    });

    it('passes over what it does not know', () => {
        expect(readUserChange('not json')).toBeNull();
        expect(readUserChange('{"type":"photo","id":"x"}')).toBeNull();
        expect(readUserChange('{"type":"chat","session_id":"s1","change":"exploded"}')).toBeNull();
        expect(readUserChange('{"type":"chat","change":"created"}')).toBeNull();
        expect(readUserChange('null')).toBeNull();
    });
});

describe('watchUserChanges', () => {
    it('opens one stream for every listener, and closes it with the last', () => {
        const first = listener();
        const second = listener();
        const stopFirst = watchUserChanges(first);
        const stopSecond = watchUserChanges(second);
        expect(FakeSource.made).toHaveLength(1);
        expect(FakeSource.made[0].url).toContain('/api/fs/user/events');

        FakeSource.made[0].say({ type: 'chat', session_id: 's1', change: 'created' });
        expect(first.onChange).toHaveBeenCalledWith({ sessionId: 's1', change: 'created' });
        expect(second.onChange).toHaveBeenCalledWith({ sessionId: 's1', change: 'created' });

        stopFirst();
        expect(FakeSource.made[0].closed).toBe(false);
        stopSecond();
        expect(FakeSource.made[0].closed).toBe(true);
    });

    it('comes back after a drop and has everything read again', () => {
        const heard = listener();
        const stop = watchUserChanges(heard);
        FakeSource.made[0].onopen?.();
        expect(heard.onResync).not.toHaveBeenCalled();

        FakeSource.made[0].onerror?.();
        expect(FakeSource.made[0].closed).toBe(true);
        vi.advanceTimersByTime(30_000);
        expect(FakeSource.made).toHaveLength(2);
        FakeSource.made[1].onopen?.();
        expect(heard.onResync).toHaveBeenCalledTimes(1);

        // The server says this reader fell behind.
        FakeSource.made[1].say({ type: 'resync' });
        expect(heard.onResync).toHaveBeenCalledTimes(2);
        stop();
    });

    it('does not come back once nobody listens', () => {
        const stop = watchUserChanges(listener());
        FakeSource.made[0].onerror?.();
        stop();
        vi.advanceTimersByTime(60_000);
        expect(FakeSource.made).toHaveLength(1);
    });
});
