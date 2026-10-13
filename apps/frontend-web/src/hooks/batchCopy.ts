import { isApiError } from '../lib/api';

/**
 * 一括コピーで 1 回の要求に載せられる項目数。バックエンドの MAX_BATCH_COPY_INOS
 * (api/files.rs) と同じ値で、超えると 413 になる (security-review-2026-10-12.md SE-59)。
 */
export const BATCH_COPY_MAX_INOS = 1000;

/** `inos` を要求 1 回の上限ごとに分ける。 */
export function chunkInos(inos: readonly number[], size: number = BATCH_COPY_MAX_INOS): number[][] {
    const chunks: number[][] = [];
    for (let start = 0; start < inos.length; start += size) {
        chunks.push(inos.slice(start, start + size));
    }
    return chunks;
}

/** コピーの失敗を利用者に伝える文言のキー。空き容量不足 (507) と件数超過 (413) は理由が分かる文言にする。 */
export function copyFailureKey(error: unknown): 'hooks.copyNoSpace' | 'hooks.copyTooMany' | 'hooks.copyFailed' {
    if (isApiError(error)) {
        if (error.status === 507) return 'hooks.copyNoSpace';
        if (error.status === 413) return 'hooks.copyTooMany';
    }
    return 'hooks.copyFailed';
}
