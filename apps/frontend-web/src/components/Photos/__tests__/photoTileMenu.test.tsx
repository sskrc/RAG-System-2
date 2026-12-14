// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PhotoTileMenu, { type PhotoTileMenuActions } from '../PhotoTileMenu';
import PhotoAssetTile from '../PhotoAssetTile';
import { PhotoGridContext, type PhotoGridContextValue } from '../photoGridContext';
import type { PhotoAsset } from '../photoShared';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The photo's right-click menu (photo-context-menu-2026-12-15.md).

const asset = { id: 7, ino: 70, file_uuid: 'uuid-7', filename: 'beach.jpg', content_url: '/api/fs/files/uuid-7/content', media_type: 'image' } as unknown as PhotoAsset;

let host: HTMLElement;
let root: Root;

beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});

afterEach(() => {
    act(() => root.unmount());
    host.remove();
});

const rows = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitem"]'));
const labels = () => rows().map((row) => row.textContent);

const draw = (actions: PhotoTileMenuActions, onClose = () => undefined) => act(() => root.render(
    <PhotoTileMenu target={{ x: 10, y: 20, asset }} actions={actions} onClose={onClose} />,
));

describe('the photo\'s right-click menu', () => {
    it('offers what the gallery can do with the photo, and runs a row after closing', () => {
        const actions = {
            open: vi.fn(),
            toggleSelected: vi.fn(),
            isSelected: () => false,
            selectedCount: 0,
            addToAlbum: vi.fn(),
            showInExplorer: vi.fn(),
            download: vi.fn(),
            regeneratePreview: vi.fn(),
        };
        const onClose = vi.fn();
        draw(actions, onClose);
        expect(labels()).toEqual([
            'photos.menu.open',
            'photos.menu.select',
            'photos.albums.addToAlbum',
            'photos.menu.showInExplorer',
            'common.download',
            'photos.menu.regeneratePreview',
        ]);
        expect(document.querySelector('[role="menu"]')!.getAttribute('aria-label')).toBe('photos.menu.label');
        act(() => rows()[3].click());
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(actions.showInExplorer).toHaveBeenCalledWith(asset);
        act(() => rows()[0].click());
        expect(actions.open).toHaveBeenCalledWith(asset);
    });

    it('offers no more than it was given (a shared gallery: open and download)', () => {
        draw({ open: vi.fn(), download: vi.fn() });
        expect(labels()).toEqual(['photos.menu.open', 'common.download']);
    });

    it('says the picked photos when the photo is one of several picked', () => {
        draw({ open: vi.fn(), toggleSelected: vi.fn(), isSelected: () => true, selectedCount: 3, addToAlbum: vi.fn() });
        expect(labels()).toEqual(['photos.menu.open', 'photos.menu.unselect', 'photos.albums.addSelected']);
    });

    it('has an album\'s own rows in an album, the removal in the danger tone', () => {
        draw({ open: vi.fn(), setAlbumCover: vi.fn(), removeFromAlbum: vi.fn() });
        expect(labels()).toEqual(['photos.menu.open', 'photos.albums.setCover', 'photos.albums.remove']);
        expect(rows()[2].className).toContain('file-context-menu-item-danger');
    });
});

describe('a photo tile', () => {
    const grid = (openMenu?: PhotoGridContextValue['openMenu']): PhotoGridContextValue => ({
        selectionMode: false,
        selectedIds: new Set(),
        activate: () => undefined,
        openMenu,
        derivativeGenerationEnabled: true,
        regeneratingIds: new Set(),
        regenerate: null,
    });

    it('asks its view for the menu on a right-click, and keeps the browser\'s own menu shut', () => {
        const openMenu = vi.fn();
        act(() => root.render(<PhotoGridContext.Provider value={grid(openMenu)}><PhotoAssetTile asset={asset} items={[asset]} /></PhotoGridContext.Provider>));
        const tile = host.querySelector<HTMLElement>('[data-photo-gallery-item="7"]')!;
        const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 6 });
        act(() => { tile.dispatchEvent(event); });
        expect(openMenu).toHaveBeenCalledTimes(1);
        expect(openMenu.mock.calls[0][1]).toBe(asset);
        expect(event.defaultPrevented).toBe(true);
    });
});
