// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { PhotoAsset } from '../photoShared';
import { PhotoGridContext, type PhotoGridContextValue } from '../photoGridContext';

// A page more of a long list, or one photo picked, draws the tiles it changes and not every one of them
// (project-review-fixes-2026-12-26.md).

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const drawn: string[] = [];
vi.mock('../PhotoThumbnails', () => ({
    SmartThumbnailImage: ({ src }: { src: string }) => { drawn.push(src); return null; },
    VideoDurationBadge: () => null,
}));
const { default: PhotoTiles } = await import('../PhotoTiles');

const asset = (id: number) => ({ id, filename: `${id}.jpg`, file_uuid: `u${id}`, media_type: 'image' }) as unknown as PhotoAsset;
const activate = vi.fn();
const grid = (selected: number[] = []): PhotoGridContextValue => ({
    selectionMode: true, selectedIds: new Set(selected), activate, derivativeGenerationEnabled: true, regeneratingIds: new Set(), regenerate: null,
});

it('draws only the tiles that changed, and opens a photo among the list as it is then', () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    const show = (assets: PhotoAsset[], value: PhotoGridContextValue) => act(() => root.render(
        <PhotoGridContext.Provider value={value}><PhotoTiles assets={assets} items={assets} /></PhotoGridContext.Provider>,
    ));
    const first = [asset(1), asset(2), asset(3)];
    show(first, grid());
    expect(drawn).toHaveLength(3);
    drawn.length = 0;
    const longer = [...first, asset(4)];
    show(longer, grid());
    expect(drawn).toHaveLength(1);
    drawn.length = 0;
    show(longer, grid([2]));
    expect(drawn).toHaveLength(1);
    expect([...host.querySelectorAll('[aria-pressed="true"]')].map((tile) => tile.getAttribute('data-file-id'))).toEqual(['2']);
    document.body.append(host);
    act(() => host.querySelector<HTMLElement>('[data-file-id="1"]')!.click());
    expect(activate.mock.calls.at(-1)?.slice(1)).toEqual([longer[0], longer, null]);
    act(() => root.unmount());
    host.remove();
});
