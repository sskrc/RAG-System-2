import { describe, expect, it } from 'vitest';
import { latestThinkingLine, thinkingTail } from '../thinkingText';

describe('the thinking card', () => {
    it('folds to the last line that is not blank', () => {
        expect(latestThinkingLine('一\r\n二\n\n  \n')).toBe('二');
        expect(latestThinkingLine('')).toBe('');
    });

    it('opens on the last lines and counts the ones before', () => {
        const text = Array.from({ length: 30 }, (_, index) => `行 ${index + 1}`).join('\n') + '\n\n';
        const tail = thinkingTail(text, 20);
        expect(tail.hidden).toBe(10);
        expect(tail.text.split('\n')).toHaveLength(20);
        expect(tail.text.startsWith('行 11\n')).toBe(true);
        expect(thinkingTail('短い', 20)).toEqual({ text: '短い', hidden: 0 });
    });
});
