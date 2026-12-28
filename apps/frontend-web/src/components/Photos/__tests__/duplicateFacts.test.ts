import { describe, expect, it } from 'vitest';
import type { PhotoAsset } from '../photoShared';
import { duplicateFacts } from '../utils/duplicateFacts';

const asset = (fields: Partial<PhotoAsset>) => ({ size: 0, width: null, height: null, captured_at: null, virtual_path: '', ...fields }) as PhotoAsset;

describe('what tells near duplicates apart (feature-gaps-2026-12-28.md 30)', () => {
    it('is the pixels, the bytes, the second and the folder', () => {
        const facts = duplicateFacts(asset({ size: 3 * 1024 * 1024, width: 4000, height: 3000, captured_at: '2026-05-01T10:20:31', virtual_path: '/photos/trip/a.jpg' }), 'en-GB');
        expect(facts).toMatchObject({ pixels: '4000 × 3000', size: '3 MB', folder: '/photos/trip' });
        expect(facts.captured).toContain('10:20:31');
        expect(duplicateFacts(asset({ virtual_path: '/a.jpg' }), 'en').folder).toBe('/');
    });

    it('leaves out what is not known, as the path of a shared gallery', () => {
        expect(duplicateFacts(asset({ width: 10 }), 'en')).toEqual({ pixels: null, size: '0 B', captured: null, folder: null });
        expect(duplicateFacts(asset({ virtual_path: undefined }), 'en').folder).toBeNull();
        expect(duplicateFacts(asset({ captured_at: 'some day' }), 'en').captured).toBe('some day');
    });
});
