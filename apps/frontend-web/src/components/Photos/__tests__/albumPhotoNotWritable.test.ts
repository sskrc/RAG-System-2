import { describe, expect, it } from 'vitest';
import { ApiError } from '../../../lib/api';
import { isAlbumPhotoNotWritable } from '../photoShared';

describe('isAlbumPhotoNotWritable (SR-57)', () => {
    it('recognises the refusal of a shared album photo the owner cannot write', () => {
        const refused = new ApiError({
            kind: 'auth',
            status: 403,
            code: 'album_photo_not_writable',
            message: 'Request failed with status code 403',
            detail: 'A shared album can hold only photos its owner may write',
        });
        expect(isAlbumPhotoNotWritable(refused)).toBe(true);
    });

    it('leaves every other failure to the generic message', () => {
        expect(isAlbumPhotoNotWritable(new ApiError({ kind: 'auth', status: 403, message: 'x' }))).toBe(false);
        expect(isAlbumPhotoNotWritable(new ApiError({ kind: 'client', status: 404, code: 'album_photo_not_writable', message: 'x' }))).toBe(false);
        expect(isAlbumPhotoNotWritable(new Error('album_photo_not_writable'))).toBe(false);
    });
});
