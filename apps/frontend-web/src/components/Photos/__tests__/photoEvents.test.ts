import { describe, expect, it, vi } from 'vitest';
import { createPhotoEventBatch, PhotoEventHub, type PhotoEvent } from '../photoEvents';
import type { PhotoAssetDetail } from '../photoTypes';

const changed = (assetId: number): PhotoEvent => ({
    type: 'asset_changed',
    asset_id: assetId,
    ino: assetId * 10,
    file_uuid: `u${assetId}`,
    virtual_path: `/p/${assetId}.jpg`,
    media_type: 'image',
    status: 'ready',
    reason: 'preview_ready',
});
const deleted = (assetId: number, ino: number): PhotoEvent => ({
    type: 'asset_deleted',
    asset_id: assetId,
    ino,
    file_uuid: `u${assetId}`,
    virtual_path: `/p/${assetId}.jpg`,
    media_type: 'image',
});
const detail = (assetId: number) => ({ asset: { id: assetId }, faces: [] }) as unknown as PhotoAssetDetail;

describe('createPhotoEventBatch', () => {
    it('collects the changed and deleted assets and the kinds present', () => {
        const batch = createPhotoEventBatch(
            [changed(1), changed(2), changed(1), deleted(3, 30), { type: 'similarity_changed', reason: 'x' }],
            async () => null,
        );
        expect([...batch.changedAssetIds]).toEqual([1, 2]);
        expect(batch.anyDeleted).toBe(true);
        expect(batch.has('similarity_changed')).toBe(true);
        expect(batch.has('scan_completed')).toBe(false);
    });

    it('takes an asset as deleted by its id or by its inode', () => {
        const batch = createPhotoEventBatch([deleted(3, 30)], async () => null);
        expect(batch.isDeleted({ id: 3, ino: 99 })).toBe(true);
        expect(batch.isDeleted({ id: 4, ino: 30 })).toBe(true);
        expect(batch.isDeleted({ id: 4, ino: 40 })).toBe(false);
    });

    it('reads each changed asset once however many parts ask', async () => {
        const fetchDetail = vi.fn(async (assetId: number) => detail(assetId));
        const batch = createPhotoEventBatch([changed(1), changed(2)], fetchDetail);
        const [first, second] = await Promise.all([batch.details(), batch.details()]);
        expect(first).toBe(second);
        expect(fetchDetail).toHaveBeenCalledTimes(2);
        expect([...first.keys()]).toEqual([1, 2]);
    });

    it("keeps a 404 as 'gone' and leaves out other failures", async () => {
        const batch = createPhotoEventBatch([changed(1), changed(2), changed(3)], async (assetId) => (
            assetId === 1 ? 'gone' : assetId === 2 ? null : detail(assetId)
        ));
        const details = await batch.details();
        expect(details.get(1)).toBe('gone');
        expect(details.has(2)).toBe(false);
        expect(details.get(3)).toEqual(detail(3));
    });

    it('reads nothing until asked', () => {
        const fetchDetail = vi.fn(async () => null);
        createPhotoEventBatch([changed(1)], fetchDetail);
        expect(fetchDetail).not.toHaveBeenCalled();
    });
});

describe('PhotoEventHub', () => {
    it('hands each batch to the parts subscribed at the time', () => {
        const hub = new PhotoEventHub();
        const seen: string[] = [];
        const stopA = hub.subscribe(() => seen.push('a'));
        hub.subscribe(() => seen.push('b'));
        const batch = createPhotoEventBatch([changed(1)], async () => null);
        hub.publish(batch);
        stopA();
        hub.publish(batch);
        expect(seen).toEqual(['a', 'b', 'b']);
    });
});
