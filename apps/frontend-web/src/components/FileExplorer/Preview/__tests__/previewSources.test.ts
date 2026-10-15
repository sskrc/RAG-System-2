import { describe, expect, it } from 'vitest';
import { previewEndpoint } from '../previewEndpoint';
import { previewMediaSources, type PreviewMediaSourceInput } from '../previewMediaSources';

describe('previewEndpoint', () => {
    const owner = { fileUuid: 'u-1', physicalStorage: false };

    it("reads the owner's file under files/:uuid", () => {
        expect(previewEndpoint('content', owner)).toBe('/api/fs/files/u-1');
        expect(previewEndpoint('thumbnail', owner)).toBe('/api/fs/files/u-1/thumbnail');
        expect(previewEndpoint('metadata', owner)).toBe('/api/fs/files/u-1/metadata/rich');
        expect(previewEndpoint('ocr', owner)).toBe('/api/fs/files/u-1/metadata/ocr');
        expect(previewEndpoint('archive', owner)).toBe('/api/fs/files/u-1/archive/contents');
        expect(previewEndpoint('rom-detect', owner)).toBe('/api/fs/files/u-1/rom/detect');
    });

    it("reads a shared file through the share, naming the file", () => {
        const shared = { ...owner, shareToken: 'tok' };
        expect(previewEndpoint('content', shared)).toBe('/api/v1/public/shares/tok/content?uuid=u-1');
        expect(previewEndpoint('metadata', shared)).toBe('/api/v1/public/shares/tok/metadata/rich?uuid=u-1');
        expect(previewEndpoint('content', { ...shared, fileUuid: ' ' })).toBe('/api/v1/public/shares/tok/content');
    });

    it('has no thumbnail for a file on a plain file system', () => {
        expect(previewEndpoint('thumbnail', { ...owner, physicalStorage: true })).toBe('');
        expect(previewEndpoint('content', { ...owner, physicalStorage: true })).toBe('/api/fs/files/u-1');
    });
});

describe('previewMediaSources', () => {
    const base: PreviewMediaSourceInput = {
        filename: 'a.jpg',
        photoAsset: { preview_url: '/p.webp', thumbnail_url: '/t.webp', derivative_status: 'ready' },
        derivativeGenerationEnabled: true,
        heicHighQualityEnabled: true,
        showsAsVideo: false,
        originalRequested: false,
        contentUrl: '/c',
        thumbnailUrl: '/th',
    };

    it('shows a finished preview first, with the original one step away', () => {
        const sources = previewMediaSources(base);
        expect(sources.readyPreviewUrl).toBe('/p.webp');
        expect(sources.previewSourceVisible).toBe(true);
        expect(sources.showPreviewSourceMenu).toBe(true);
        expect(sources.imageHighResolutionUrl).toBe('/c');
    });

    it('never points at a preview that is not finished', () => {
        const pending = previewMediaSources({ ...base, photoAsset: { ...base.photoAsset, derivative_status: 'pending' } });
        expect(pending.readyPreviewUrl).toBeNull();
        expect(pending.previewUrl).toBe('/p.webp');
        expect(previewMediaSources({ ...base, derivativeGenerationEnabled: false }).readyPreviewUrl).toBeNull();
    });

    it('drops the preview once the original was asked for', () => {
        const sources = previewMediaSources({ ...base, originalRequested: true });
        expect(sources.previewSourceVisible).toBe(false);
        expect(sources.showPreviewSourceMenu).toBe(false);
        expect(sources.readyPreviewUrl).toBe('/p.webp');
    });

    it('offers the HEIC high-quality rendering as the original', () => {
        const heic = previewMediaSources({
            ...base,
            filename: 'a.HEIC',
            photoAsset: { ...base.photoAsset, high_quality_url: '/hq.jpg' },
        });
        expect(heic.canLoadHeicHighQuality).toBe(true);
        expect(heic.imageHighResolutionUrl).toBe('/hq.jpg');
        expect(heic.showPreviewSourceMenu).toBe(true);
        const off = previewMediaSources({ ...base, filename: 'a.heic', heicHighQualityEnabled: false, photoAsset: { ...base.photoAsset, high_quality_url: '/hq.jpg' } });
        expect(off.imageHighResolutionUrl).toBe('/th');
        expect(off.showPreviewSourceMenu).toBe(false);
    });

    it('shows an image the browser cannot draw by its thumbnail', () => {
        expect(previewMediaSources({ ...base, filename: 'a.tiff', photoAsset: null }).imageHighResolutionUrl).toBe('/th');
        expect(previewMediaSources({ ...base, filename: 'a.eps', photoAsset: null }).imageHighResolutionUrl).toBe('/th');
    });

    it('falls back to the URLs the listing gave', () => {
        const sources = previewMediaSources({ ...base, photoAsset: null, fileUrls: { preview_url: '/lp', thumbnail_url: '/lt' } });
        expect(sources.previewUrl).toBe('/lp');
        expect(sources.posterUrl).toBe('/lt');
        expect(sources.readyPreviewUrl).toBeNull();
    });
});
