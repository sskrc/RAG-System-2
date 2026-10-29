import { PREVIEW_SNIFF_BYTES } from '../../../utils/previewText';

/**
 * Whether the head of a `.abc` file is a score in ABC notation rather than
 * Alembic, a 3D scene's binary container (yue2-music-backends-2026-10-29.md
 * §6): text with a line that begins `X:`, a tune's first header. A head cut
 * before any such line is one still while every whole line of it is a `%`
 * comment or blank: a score made here starts with the request that made it
 * (`% rag-music …`, the lyrics among it), which can outrun the head. The
 * backend decides the same way (`media_types::is_abc_head`).
 */
export const looksLikeAbcScore = (head: Uint8Array): boolean => {
    if (head.includes(0)) return false;
    let text: string;
    try {
        // `stream`: the head may end inside a character.
        text = new TextDecoder('utf-8', { fatal: true }).decode(head, { stream: true });
    } catch {
        return false;
    }
    const lines = text.split('\n');
    if (lines.some((line) => line.startsWith('X:'))) return true;
    if (head.length < PREVIEW_SNIFF_BYTES) return false;
    // The last line may be cut; the whole ones are asked.
    lines.pop();
    return lines.some((line) => line.startsWith('%')) && lines.every((line) => line.startsWith('%') || line.trim() === '');
};
