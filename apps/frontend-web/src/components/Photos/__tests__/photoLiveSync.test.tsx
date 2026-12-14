// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPhotoEventBatch, PhotoEventHub, PhotoEventsContext, type PhotoEvent, type PhotoEventBatch } from '../photoEvents';
import { usePhotoEventStream } from '../utils/usePhotoEventStream';
import { usePersonGroups } from '../utils/usePersonGroups';
import { usePhotoLightbox } from '../utils/usePhotoLightbox';
import type { PhotoAsset } from '../photoShared';
import AlbumsView from '../AlbumsView';
import PlacesView from '../PlacesView';
import { apiClient } from '../../../lib/api';

// live-sync-photos-2026-12-15.md: what changes in the photos on another screen, or what the stream may have
// missed, reaches every part of the view.

vi.mock('react-i18next', () => {
    // One `t`, as the real one is: a new one each render would read the folders again.
    const t = (key: string) => key;
    const i18n = { language: 'ja' };
    return { useTranslation: () => ({ t, i18n }) };
});

const listPersonGroups = vi.fn(async () => [] as never[]);
vi.mock('../photoPeopleApi', async (original) => ({
    ...(await original<typeof import('../photoPeopleApi')>()),
    listPersonGroups: () => listPersonGroups(),
}));

vi.mock('../PhotoMap', () => ({ default: () => null }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

const live = (part: string) => FakeSource.made.filter((source) => !source.closed && source.url.includes(part));

let host: HTMLElement;
let root: Root;

beforeEach(() => {
    FakeSource.made = [];
    vi.stubGlobal('EventSource', FakeSource);
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});

afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

const batchOf = (events: PhotoEvent[]) => createPhotoEventBatch(events, async () => null);

describe('a batch of photo events', () => {
    it('says when everything may have changed, and whose faces changed', () => {
        const batch = batchOf([
            { type: 'resync' },
            { type: 'people_changed', asset_id: 7, person_ids: [], cluster_ids: [], reason: 'face_moved' },
            { type: 'people_changed', asset_id: null, person_ids: [1], cluster_ids: [], reason: 'person_deleted' },
        ]);
        expect(batch.resync).toBe(true);
        expect([...batch.peopleChangedAssetIds]).toEqual([7]);
        expect(batchOf([{ type: 'scan_completed', scanned: 0, indexed: 0, queued: 0, skipped: 0 }]).resync).toBe(false);
    });
});

describe('the photos view\'s stream', () => {
    const mount = () => {
        const batches: PhotoEventBatch[] = [];
        let hub: PhotoEventHub | null = null;
        const Probe = ({ out }: { out: (value: PhotoEventHub) => void }) => {
            out(usePhotoEventStream(undefined, 'tab=timeline'));
            return null;
        };
        act(() => root.render(<Probe out={(value) => { hub = value; }} />));
        (hub as PhotoEventHub | null)?.subscribe((batch) => { batches.push(batch); });
        return batches;
    };

    it('has every part read again when it comes back, when the server says it fell behind, and when the photo settings change elsewhere', () => {
        vi.useFakeTimers();
        const batches = mount();
        const [photos] = live('photos/events');
        act(() => photos.onopen?.());
        act(() => { vi.advanceTimersByTime(400); });
        expect(batches.some((batch) => batch.resync)).toBe(false);

        // Dropped, and back.
        act(() => photos.onerror?.());
        act(() => { vi.advanceTimersByTime(2_000); });
        const [again] = live('photos/events');
        expect(again).not.toBe(photos);
        act(() => again.onopen?.());
        act(() => { vi.advanceTimersByTime(400); });
        expect(batches.filter((batch) => batch.resync)).toHaveLength(1);

        // The server says it fell behind.
        act(() => again.say({ type: 'resync' }));
        act(() => { vi.advanceTimersByTime(400); });
        expect(batches.filter((batch) => batch.resync)).toHaveLength(2);

        // The user's photo settings changed on another screen.
        const [user] = live('user/events');
        act(() => user.say({ type: 'photos', change: 'settings' }));
        act(() => { vi.advanceTimersByTime(400); });
        expect(batches.filter((batch) => batch.resync)).toHaveLength(3);
        // Their albums are the albums' news, not the whole view's.
        act(() => user.say({ type: 'photos', change: 'albums' }));
        act(() => { vi.advanceTimersByTime(400); });
        expect(batches.filter((batch) => batch.resync)).toHaveLength(3);
    });
});

describe('the person folders', () => {
    it('are read again, quietly, when the people change on another screen', async () => {
        const hub = new PhotoEventHub();
        const errors: Array<string | null> = [];
        const onError = (message: string | null) => { errors.push(message); };
        const Probe = () => {
            usePersonGroups(true, onError);
            return null;
        };
        await act(async () => root.render(<PhotoEventsContext.Provider value={hub}><Probe /></PhotoEventsContext.Provider>));
        expect(listPersonGroups).toHaveBeenCalledTimes(1);
        const cleared = errors.length;

        await act(async () => hub.publish(batchOf([{ type: 'people_changed', asset_id: null, person_ids: [], cluster_ids: [], reason: 'person_group_created' }])));
        expect(listPersonGroups).toHaveBeenCalledTimes(2);
        await act(async () => hub.publish(batchOf([{ type: 'resync' }])));
        expect(listPersonGroups).toHaveBeenCalledTimes(3);
        // The error line is the user's actions' to clear: a quiet read leaves it.
        expect(errors.length).toBe(cleared);
        await act(async () => hub.publish(batchOf([{ type: 'similarity_changed', reason: 'x' }])));
        expect(listPersonGroups).toHaveBeenCalledTimes(3);
    });
});

describe('the albums', () => {
    it('are read again when the user\'s albums change on another screen', async () => {
        let albums = [{ id: 1, title: '旅行', description: null, asset_count: 0, cover_asset_id: null, created_at: 1, updated_at: 1 }];
        const get = vi.spyOn(apiClient, 'get').mockImplementation(async () => ({ data: { albums } }) as never);
        const hub = new PhotoEventHub();
        await act(async () => root.render(
            <PhotoEventsContext.Provider value={hub}>
                <AlbumsView isMobile={false} gridColumns="1fr" gridGap="4px" onOpenAsset={() => undefined} selectionToolbarAlignRight={false} />
            </PhotoEventsContext.Provider>,
        ));
        expect(host.textContent).toContain('旅行');
        const reads = get.mock.calls.length;

        albums = [...albums, { id: 2, title: '別の画面で作った', description: null, asset_count: 0, cover_asset_id: null, created_at: 2, updated_at: 2 }];
        const [user] = live('user/events');
        await act(async () => user.say({ type: 'photos', change: 'albums' }));
        expect(get.mock.calls.length).toBe(reads + 1);
        expect(host.textContent).toContain('別の画面で作った');
        // Another's news, the chat's, is not the albums'.
        await act(async () => user.say({ type: 'chat', session_id: 's1', change: 'created' }));
        expect(get.mock.calls.length).toBe(reads + 1);
    });
});

describe('the open photo', () => {
    it('reads its faces again when who is in it changes on another screen', async () => {
        const photo = { id: 7, ino: 70, file_uuid: 'u7', filename: 'beach.jpg', media_type: 'image' } as unknown as PhotoAsset;
        let faces = [{ id: 1, person_name: null }];
        const get = vi.spyOn(apiClient, 'get').mockImplementation(async () => ({ data: { asset: photo, faces } }) as never);
        const hub = new PhotoEventHub();
        let lightbox: ReturnType<typeof usePhotoLightbox> | null = null;
        const onError = () => undefined;
        const Probe = ({ out }: { out: (value: ReturnType<typeof usePhotoLightbox>) => void }) => {
            out(usePhotoLightbox({ shareToken: undefined, isShared: false, subject: null, hub, onError }));
            return null;
        };
        await act(async () => root.render(<Probe out={(value) => { lightbox = value; }} />));
        const opened = () => lightbox as unknown as ReturnType<typeof usePhotoLightbox>;
        await act(async () => { opened().open(photo); });
        expect(opened().detail?.faces).toEqual([{ id: 1, person_name: null }]);
        const reads = get.mock.calls.length;

        faces = [{ id: 1, person_name: '太郎' }];
        await act(async () => hub.publish(batchOf([{ type: 'people_changed', asset_id: 7, person_ids: [3], cluster_ids: [], reason: 'face_moved' }])));
        expect(get.mock.calls.length).toBe(reads + 1);
        expect(opened().detail?.faces).toEqual([{ id: 1, person_name: '太郎' }]);
        // Another photo's faces are not this one's.
        await act(async () => hub.publish(batchOf([{ type: 'people_changed', asset_id: 8, person_ids: [], cluster_ids: [], reason: 'face_moved' }])));
        expect(get.mock.calls.length).toBe(reads + 1);
    });
});

describe('the places', () => {
    const asset = (reason: string): PhotoEvent => ({
        type: 'asset_changed', asset_id: 7, ino: 70, file_uuid: 'u7', virtual_path: '', media_type: 'image', status: 'ready', reason,
    });

    it('are read again, quietly and once, after photos that may have moved place change', async () => {
        const get = vi.spyOn(apiClient, 'get').mockImplementation(async () => ({ data: { places: [], pending_geocode: 0 } }) as never);
        const hub = new PhotoEventHub();
        await act(async () => root.render(
            <PhotoEventsContext.Provider value={hub}>
                <PlacesView gridColumns="1fr" gridGap="4px" onOpenAsset={() => undefined} />
            </PhotoEventsContext.Provider>,
        ));
        expect(get).toHaveBeenCalledTimes(1);

        // A preview being made moves no photo.
        await act(async () => hub.publish(batchOf([asset('preview_ready')])));
        // Indexing says much in a row: one read, after it goes quiet.
        await act(async () => hub.publish(batchOf([asset('analysed')])));
        await act(async () => hub.publish(batchOf([asset('analysed'), { type: 'resync' }])));
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 2_300)); });
        expect(get).toHaveBeenCalledTimes(2);
    });
});
