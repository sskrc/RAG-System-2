import { describe, expect, it } from 'vitest';
import { hostWord } from '../hostWords';

describe('hostWord', () => {
    const host = {
        words: {
            ja: { placesChipCount: '棚 {{count}}', placesChipHintSome: '書ける棚: {{places}}。{{other}}', save: '「{{name}}」を棚に置く' },
            en: { placesChip: 'Shelves' },
        },
    };

    it('fills each {{…}} from the values, and leaves one it is not given', () => {
        expect(hostWord(host, 'ja', 'placesChipCount', { count: 2 })).toBe('棚 2');
        expect(hostWord(host, 'ja-JP', 'placesChipHintSome', { places: '/a、/b' })).toBe('書ける棚: /a、/b。{{other}}');
        expect(hostWord(host, 'ja', 'save', { name: 'a $& b.txt' })).toBe('「a $& b.txt」を棚に置く');
    });

    it('takes the language of the screen, English for any but Japanese', () => {
        expect(hostWord(host, 'fr', 'placesChip')).toBe('Shelves');
        expect(hostWord(host, 'ja', 'placesChip')).toBeUndefined();
        expect(hostWord({}, 'en', 'placesChip')).toBeUndefined();
    });
});
