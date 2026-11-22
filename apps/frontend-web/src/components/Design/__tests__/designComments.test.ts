import { describe, expect, it } from 'vitest';
import { commentMessage } from '../designComments';

describe('the message the comments go as', () => {
    it('names the version and, for each element, where it is and what to change', () => {
        const text = commentMessage('file_v2', [
            { id: '1', target: { designId: 'hero', selector: 'section[data-design-id="hero"] > h1', excerpt: '大きな見出し' }, text: 'もっと短く' },
            { id: '2', target: { designId: null, selector: 'footer > p', excerpt: '' }, text: '消す' },
        ]);
        expect(text).toContain('chat:file_v2');
        expect(text).toContain('1. 要素: data-design-id="hero" / セレクタ section[data-design-id="hero"] > h1 / 文字「大きな見出し」');
        expect(text).toContain('   コメント: もっと短く');
        expect(text).toContain('2. 要素: セレクタ footer > p\n   コメント: 消す');
    });
});
