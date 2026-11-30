import { describe, expect, it } from 'vitest';
import { backendSource } from '../../__tests__/backendSource';
import { ApiError } from '../../lib/api/errors';
import { BATCH_COPY_MAX_INOS, BATCH_MOVE_MAX_INOS, UPLOAD_DIRS_MAX_PATHS, chunkInos, copyFailureKey } from '../batchCopy';

describe('chunkInos', () => {
    it('keeps each request within what the backend takes', () => {
        const inos = Array.from({ length: BATCH_COPY_MAX_INOS * 2 + 5 }, (_, index) => index);
        const chunks = chunkInos(inos);
        expect(chunks.map((chunk) => chunk.length)).toEqual([BATCH_COPY_MAX_INOS, BATCH_COPY_MAX_INOS, 5]);
        expect(chunks.flat()).toEqual(inos);
    });

    it('sends one request for a small selection and none for an empty one', () => {
        expect(chunkInos([3, 4])).toEqual([[3, 4]]);
        expect(chunkInos([])).toEqual([]);
    });

    it('is the number the backend refuses past (MAX_BATCH_COPY_INOS)', async () => {
        const source = backendSource('src/api/files/crud.rs');
        expect(source).toContain(`pub const MAX_BATCH_COPY_INOS: usize = ${BATCH_COPY_MAX_INOS};`);
    });

    it('moves and empty folders are split at the numbers the backend refuses past', () => {
        expect(backendSource('src/api/files/crud.rs')).toContain(`pub const MAX_BATCH_MOVE_INOS: usize = ${BATCH_MOVE_MAX_INOS};`);
        expect(backendSource('src/api/upload.rs')).toContain(`pub const MAX_UPLOAD_DIR_PATHS: usize = ${UPLOAD_DIRS_MAX_PATHS};`);
    });
});

describe('copyFailureKey', () => {
    const failure = (status: number) => new ApiError({ kind: status >= 500 ? 'server' : 'client', message: 'failed', status });

    it('names the reason for a full disk and for too many items', () => {
        expect(copyFailureKey(failure(507))).toBe('hooks.copyNoSpace');
        expect(copyFailureKey(failure(413))).toBe('hooks.copyTooMany');
    });

    it('keeps the general message for everything else', () => {
        expect(copyFailureKey(failure(500))).toBe('hooks.copyFailed');
        expect(copyFailureKey(new Error('network'))).toBe('hooks.copyFailed');
    });
});
