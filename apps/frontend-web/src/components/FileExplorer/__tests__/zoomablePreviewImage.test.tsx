// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-i18next', () => {
    const t = (key: string) => key;
    return { useTranslation: () => ({ t }) };
});

const { default: ZoomablePreviewImage } = await import('../ZoomablePreviewImage');

let host: HTMLDivElement;
let root: Root;
let preloads: Array<{ src: string; onerror: (() => void) | null; onload: (() => void) | null }>;

beforeEach(() => {
    preloads = [];
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal('Image', class { src = ''; onerror = null; onload = null; constructor() { preloads.push(this); } });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
});

const Picture = ({ preview, original }: { preview?: string; original: string }) => {
    const [requested, setRequested] = useState(false);
    return (
        <ZoomablePreviewImage sourceKey="u-1" previewSrc={preview} originalSrc={original} alt="a.jpg"
            loadOriginalRequested={requested} onLoadOriginal={() => setRequested(true)} onOriginalLoadError={() => setRequested(false)} />
    );
};
const breakShown = () => act(() => { host.querySelector('img')!.dispatchEvent(new Event('error')); });
const says = () => host.textContent!.includes('preview.imageLoadFailed');

describe('an image that cannot be shown (feature-gaps-2026-12-28.md 76)', () => {
    it('says so when there is only the original', () => {
        act(() => root.render(<Picture original="/o.jpg" />));
        expect(says()).toBe(false);
        breakShown();
        expect(says()).toBe(true);
    });

    it('tries the original after a broken preview before it says so', () => {
        act(() => root.render(<Picture preview="/p.jpg" original="/o.jpg" />));
        breakShown();
        expect(says()).toBe(false);
        expect(preloads.map((image) => image.src)).toEqual(['/o.jpg']);
        act(() => preloads[0].onerror?.());
        expect(says()).toBe(true);
    });
});
