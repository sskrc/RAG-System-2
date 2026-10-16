// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

// security-review-fixes-2026-10-10.md SD-81: opening a .torrent reads it; WebTorrent
// (which connects to the trackers the file names the moment it has the
// metadata) starts only when the reader presses start.

const constructed: unknown[] = [];
const added: unknown[] = [];

vi.mock('webtorrent/dist/webtorrent.min.js', () => ({
    default: class FakeWebTorrent {
        constructor() {
            constructed.push(this);
        }
        add(bytes: Uint8Array) {
            added.push(bytes);
        }
        on() {}
        destroy() {}
    },
}));

const encoder = new TextEncoder();
const TRACKER = 'wss://tracker.example/announce';
const torrentBytes = encoder.encode(
    `d8:announce${TRACKER.length}:${TRACKER}4:infod6:lengthi1234e4:name10:sample.bin12:piece lengthi16384e6:pieces20:` +
        '\0'.repeat(20) +
        'ee',
);

vi.mock('../../../../../lib/api', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../../../../lib/api')>()),
    apiFetch: async () => ({ arrayBuffer: async () => torrentBytes.buffer.slice(torrentBytes.byteOffset, torrentBytes.byteOffset + torrentBytes.byteLength) }),
}));

import TorrentPreview from '../TorrentPreview';
import { ExternalServicesContext } from '../../../../../config/ExternalServicesContext';
import { DEFAULT_EXTERNAL_SERVICES } from '../../../../../config/externalServices';

const settle = async () => {
    for (let i = 0; i < 20; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
};

describe('TorrentPreview', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        constructed.length = 0;
        added.length = 0;
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
    });

    const render = async (services = DEFAULT_EXTERNAL_SERVICES) => {
        await act(async () => {
            root.render(
                <ExternalServicesContext.Provider value={{ config: services, isLoading: false, applyShellValue: () => {} }}>
                    <TorrentPreview fileUuid="00000000-0000-4000-8000-000000000001" />
                </ExternalServicesContext.Provider>,
            );
        });
        await settle();
    };

    const startButton = () => Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('torrent.start'));

    it('shows what the file says without starting WebTorrent', async () => {
        await render();
        expect(container.textContent).toContain('sample.bin');
        expect(container.textContent).toContain('tracker.example');
        expect(constructed).toHaveLength(0);
        expect(added).toHaveLength(0);
    });

    it('starts WebTorrent when the reader presses start, and only then', async () => {
        await render();
        const button = startButton();
        expect(button).toBeDefined();
        await act(async () => { button?.click(); });
        await settle();
        expect(constructed).toHaveLength(1);
        expect(added).toHaveLength(1);
    });

    it('does not start it at all when the administrator turned the feature off', async () => {
        await render({ ...DEFAULT_EXTERNAL_SERVICES, services: { ...DEFAULT_EXTERNAL_SERVICES.services, torrent: false } });
        expect(container.querySelector('.external-service-unavailable')).not.toBeNull();
        const button = startButton();
        expect(button?.disabled).toBe(true);
        await act(async () => { button?.click(); });
        await settle();
        expect(constructed).toHaveLength(0);
    });
});
