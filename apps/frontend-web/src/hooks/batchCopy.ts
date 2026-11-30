import { isApiError } from '../lib/api';

/**
 * 一括コピーで 1 回の要求に載せられる項目数。バックエンドの MAX_BATCH_COPY_INOS
 * (api/files/crud.rs) と同じ値で、超えると 413 になる (security-review-2026-10-12.md SE-59)。
 */
export const BATCH_COPY_MAX_INOS = 1000;

/**
 * 一括移動で 1 回の要求に載せられる項目数。バックエンドの MAX_BATCH_MOVE_INOS (api/files/crud.rs)。
 * 空のフォルダを作る要求 (`uploadDirs`) のパスの数も同じ値 (MAX_UPLOAD_DIR_PATHS、api/upload.rs)。
 * 超えると 413 になる (github-issues-2-13-2026-11-24.md A4)。
 */
export const BATCH_MOVE_MAX_INOS = 1000;
export const UPLOAD_DIRS_MAX_PATHS = 1000;

/** `items` を要求 1 回の上限ごとに分ける。 */
export function chunked<T>(items: readonly T[], size: number): T[][] {
    const chunks: T[][] = [];
    for (let start = 0; start < items.length; start += size) {
        chunks.push(items.slice(start, start + size));
    }
    return chunks;
}

/** `inos` を一括コピーの要求 1 回の上限ごとに分ける。 */
export function chunkInos(inos: readonly number[], size: number = BATCH_COPY_MAX_INOS): number[][] {
    return chunked(inos, size);
}

/** コピーの失敗を利用者に伝える文言のキー。空き容量不足 (507) と件数超過 (413) は理由が分かる文言にする。 */
export function copyFailureKey(error: unknown): 'hooks.copyNoSpace' | 'hooks.copyTooMany' | 'hooks.copyFailed' {
    if (isApiError(error)) {
        if (error.status === 507) return 'hooks.copyNoSpace';
        if (error.status === 413) return 'hooks.copyTooMany';
    }
    return 'hooks.copyFailed';
}
