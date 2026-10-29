import { describe, expect, it } from 'vitest';
import { looksLikeAbcScore } from '../abcSniff';
import { PREVIEW_SNIFF_BYTES } from '../../../../utils/previewText';

// yue2-music-backends-2026-10-29.md §6: the same rule as the backend's
// `media_types::is_abc_head` (its test `an_abc_file_is_a_score_only_by_a_text_with_a_tune`).

const bytes = (text: string) => new TextEncoder().encode(text);
const SCORE = 'X:1\nT:\nM:4/4\nL:1/16\nQ:1/4=96\nK:C\n';

describe('looksLikeAbcScore', () => {
    it('takes a text with a tune, after the request it was made with', () => {
        expect(looksLikeAbcScore(bytes(SCORE))).toBe(true);
        expect(looksLikeAbcScore(bytes(`% rag-music engine: music-gen\n% rag-music lyrics: [verse]\n${SCORE}`))).toBe(true);
        expect(looksLikeAbcScore(bytes('%abc-2.1\r\nX:1\r\nT:Tune\r\n'))).toBe(true);
    });

    it('takes a head that ends inside a character', () => {
        const head = bytes(`${SCORE}% サビ`);
        expect(looksLikeAbcScore(head.subarray(0, head.length - 1))).toBe(true);
    });

    it('refuses Alembic and text with no tune', () => {
        const ogawa = new Uint8Array([0x4f, 0x67, 0x61, 0x77, 0x61, 0xff, 0x00, 0x00, 0x0a, 0x58, 0x3a, 0x31, 0x0a]);
        expect(looksLikeAbcScore(ogawa)).toBe(false);
        expect(looksLikeAbcScore(bytes('notes\n'))).toBe(false);
        expect(looksLikeAbcScore(bytes('see X:1\n'))).toBe(false);
        expect(looksLikeAbcScore(new Uint8Array([0xff, 0xfe, 0x58, 0x3a]))).toBe(false);
    });

    it('takes a request longer than the head, while all of the head is comments', () => {
        const long = bytes(`% rag-music tags: pop\n${'% rag-music lyrics: ラララ\n'.repeat(4000)}`);
        expect(looksLikeAbcScore(long.subarray(0, PREVIEW_SNIFF_BYTES))).toBe(true);
        const prose = bytes('a line of prose\n'.repeat(5000));
        expect(looksLikeAbcScore(prose.subarray(0, PREVIEW_SNIFF_BYTES))).toBe(false);
        expect(looksLikeAbcScore(bytes(' '.repeat(PREVIEW_SNIFF_BYTES)))).toBe(false);
        // A short file that is all comments has no tune.
        expect(looksLikeAbcScore(bytes('% just a comment\n'))).toBe(false);
    });
});
