// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import VideoPlayer from '../VideoPlayer';
import type { AttachMedia } from '../mediaSources';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom lays nothing out: the player's width is never measured.
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
};

vi.mock('react-i18next', () => {
    const t = (key: string) => key;
    return { useTranslation: () => ({ t }) };
});

// The dub needs the user and the jobs of the page; it is not the subject here.
vi.mock('../dubbing/DubControl', () => ({ default: () => null }));
vi.mock('../dubbing/useDubbing', () => {
    const state = { phase: 'idle', failure: null, segments: 0, ready: 0, cues: 0, lines: 0, spoken: [] };
    const dub = { state, lang: null, start: () => {}, stop: () => {} };
    return { useDubbing: () => dub };
});

// An attached source (MPEG-TS, HLS) plays in the app's own player
// (architecture-review-video-source-2026-10-18.md).

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    // Nothing here answers; the transcript and the thumbnail are not the subject.
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
});

afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
});

describe('VideoPlayer with an attached source', () => {
    it('hands the library its one video element, with no URL on it, and undoes it on unmount', () => {
        const undo = vi.fn();
        const attach = vi.fn<AttachMedia>(() => undo);
        act(() => root.render(<VideoPlayer fileUuid="f1" filename="clip.m2ts" posterUrl={null} attach={attach} />));

        const videos = host.querySelectorAll('video');
        expect(videos).toHaveLength(1);
        expect(attach).toHaveBeenCalledTimes(1);
        expect(attach.mock.calls[0][0]).toBe(videos[0]);
        expect(videos[0].getAttribute('src')).toBeNull();
        expect(videos[0].hasAttribute('controls')).toBe(false);
        expect(videos[0].getAttribute('poster')).toBeNull();
        // The app's transport, not the browser's.
        expect(host.querySelector('button[aria-label="preview.play"], button[title="preview.play"]')).not.toBeNull();

        act(() => root.render(<VideoPlayer fileUuid="f1" filename="clip.m2ts" posterUrl={null} attach={attach} />));
        expect(attach).toHaveBeenCalledTimes(1);
        act(() => root.render(<div />));
        expect(undo).toHaveBeenCalledTimes(1);
    });

    it('shows what the library reported, with the file to download', () => {
        let fail: (message: string) => void = () => {};
        const attach: AttachMedia = (_video, report) => {
            fail = report;
            return () => {};
        };
        act(() => root.render(<VideoPlayer fileUuid="f1" filename="clip.flv" attach={attach} />));
        act(() => fail('NetworkError: HttpStatusCodeInvalid'));

        expect(host.textContent).toContain('NetworkError: HttpStatusCodeInvalid');
        const link = host.querySelector<HTMLAnchorElement>('a[download]');
        expect(link?.getAttribute('download')).toBe('clip.flv');
        expect(host.querySelector('video')).toBeNull();
    });
});
