import { describe, expect, it } from 'vitest';
import { buildUploadForm } from '../uploadForm';
import { ApiError, errorStatus, isAbortLike } from '../errors';

describe('buildUploadForm', () => {
    it('puts every steering field before the file (PA-11)', () => {
        const form = buildUploadForm({
            parentId: 7,
            path: 'photos/2026',
            overwrite: true,
            file: new File(['x'], 'a.txt'),
        });
        expect([...form.keys()]).toEqual(['parent_id', 'path', 'overwrite', 'file']);
        expect(form.get('overwrite')).toBe('true');
        expect((form.get('file') as File).name).toBe('a.txt');
    });

    it('leaves out what was not given, and names a Blob when asked', () => {
        const form = buildUploadForm({ parentUuid: 'uuid-1', file: new Blob(['x']), filename: 'b.bin' });
        expect([...form.keys()]).toEqual(['parent_uuid', 'file']);
        expect((form.get('file') as File).name).toBe('b.bin');
    });
});

describe('errorStatus / isAbortLike', () => {
    it('read the ApiError apiClient throws, not an axios response (PA-242)', () => {
        const conflict = new ApiError({ kind: 'client', status: 409, message: 'File already exists' });
        expect(errorStatus(conflict)).toBe(409);
        expect(errorStatus({ response: { status: 409 } })).toBeUndefined();
        expect(isAbortLike(conflict)).toBe(false);
        expect(isAbortLike(new ApiError({ kind: 'canceled', message: 'Request canceled' }))).toBe(true);
        expect(isAbortLike(new DOMException('aborted', 'AbortError'))).toBe(true);
        expect(isAbortLike(null)).toBe(false);
    });
});
