import { describe, expect, it } from 'vitest';
import { previewEndpoint } from '../previewEndpoint';
import { previewMediaSources, type PreviewMediaSourceInput } from '../previewMediaSources';

describe('previewEndpoint', () => {
    const owner = { fileUuid: 'u-1' };

    it("reads the owner's file under files/:uuid", () => {
        expect(previewEndpoint('content', owner)).toBe('/api/fs/files/u-1');
        expect(previewEndpoint('thumbnail', owner)).toBe('/api/fs/files/u-1/thumbnail');
        expect(previewEndpoint('metadata', owner)).toBe('/api/fs/files/u-1/metadata/rich');
        expect(previewEndpoint('ocr', owner)).toBe('/api/fs/files/u-1/metadata/ocr');
        expect(previewEndpoint('archive', owner)).toBe('/api/fs/files/u-1/archive/contents');
        expect(previewEndpoint('rom-detect', owner)).toBe('/api/fs/files/u-1/rom/detect');
    });

    it("reads a shared file by the same routes, from the share's root", () => {
        const shared = { ...owner, shareToken: 'tok' };
        expect(previewEndpoint('content', shared)).toBe('/api/v1/public/shares/tok/files/u-1');
        expect(previewEndpoint('metadata', shared)).toBe('/api/v1/public/shares/tok/files/u-1/metadata/rich');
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

    it('offers the full-resolution PNG the server made as the original', () => {
        // The server names one for the photos the browser cannot draw (HEIC, JPEG XR, JPEG XL, OpenEXR, DDS).
        for (const filename of ['a.HEIC', 'a.hif', 'a.jxr', 'a.wdp', 'a.jxl', 'a.exr', 'a.dds']) {
            const sources = previewMediaSources({
                ...base,
                filename,
                photoAsset: { ...base.photoAsset, high_quality_url: '/hq.png' },
            });
            expect(sources.canLoadHighQuality, filename).toBe(true);
            expect(sources.imageHighResolutionUrl, filename).toBe('/hq.png');
            expect(sources.showPreviewSourceMenu, filename).toBe(true);
        }
        // With the setting off, nothing is offered: the preview stays, the thumbnail is the original.
        const off = previewMediaSources({ ...base, filename: 'a.jxr', heicHighQualityEnabled: false, photoAsset: { ...base.photoAsset, high_quality_url: '/hq.png' } });
        expect(off.canLoadHighQuality).toBe(false);
        expect(off.imageHighResolutionUrl).toBe('/th?whole=1');
        expect(off.showPreviewSourceMenu).toBe(false);
        // A photo the server made none for (no URL) has none.
        expect(previewMediaSources({ ...base, filename: 'a.exr' }).canLoadHighQuality).toBe(false);
    });

    it('shows an image the browser cannot draw by its whole thumbnail, not the square one', () => {
        expect(previewMediaSources({ ...base, filename: 'a.tiff', photoAsset: null }).imageHighResolutionUrl).toBe('/th?whole=1');
        expect(previewMediaSources({ ...base, filename: 'a.eps', photoAsset: null }).imageHighResolutionUrl).toBe('/th?whole=1');
    });

    it('falls back to the URLs the listing gave', () => {
        const sources = previewMediaSources({ ...base, photoAsset: null, fileUrls: { preview_url: '/lp', thumbnail_url: '/lt' } });
        expect(sources.previewUrl).toBe('/lp');
        expect(sources.posterUrl).toBe('/lt?whole=1');
        expect(sources.readyPreviewUrl).toBeNull();
    });
});
