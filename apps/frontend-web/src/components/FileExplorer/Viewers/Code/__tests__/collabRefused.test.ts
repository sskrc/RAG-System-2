import { afterEach, describe, expect, it, vi } from 'vitest';

// PA-82: a file the server will not open a session for is closed with 4400.
// The browser cannot read the status of a refused upgrade, so without the code
// the client reconnected every 15 s for as long as the file stayed open.

class FakeSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    static made: FakeSocket[] = [];
    readyState = 0;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: ((event: { code: number; reason: string }) => void) | null = null;
    constructor(public url: string) {
        FakeSocket.made.push(this);
    }
    send() {}
    close() {}
}

const loadSession = async () => {
    FakeSocket.made = [];
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeSocket);
    vi.stubGlobal('window', {
        addEventListener: () => {},
        removeEventListener: () => {},
        setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
        clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
        location: { href: 'http://app.example/' },
    });
    return import('../collabSession');
};

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetModules();
});

describe('a refused collaborative session', () => {
    it('stops reconnecting and leaves saving to the plain PUT', async () => {
        const { acquireCollabSession, saveCollabDocument } = await loadSession();
        const session = acquireCollabSession('too-big');
        expect(FakeSocket.made).toHaveLength(1);

        FakeSocket.made[0].onclose?.({ code: 4400, reason: 'File is too large for collaborative editing' });
        expect(session.getStatus()).toBe('refused');
        await vi.advanceTimersByTimeAsync(60_000);
        expect(FakeSocket.made).toHaveLength(1);
        expect(await saveCollabDocument('too-big')).toBe(false);
    });

    it('still reconnects after an ordinary close', async () => {
        const { acquireCollabSession } = await loadSession();
        const session = acquireCollabSession('dropped');
        FakeSocket.made[0].onclose?.({ code: 1006, reason: '' });
        expect(session.getStatus()).toBe('offline');
        await vi.advanceTimersByTimeAsync(20_000);
        expect(FakeSocket.made.length).toBeGreaterThan(1);
    });
});
