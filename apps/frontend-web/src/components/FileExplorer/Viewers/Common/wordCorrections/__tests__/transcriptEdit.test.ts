import { describe, expect, it } from 'vitest';
import { transcriptEdit } from '../transcriptEdit';

const line = [
    { index: 4, text: '今日は' },
    { index: 5, text: '関司会' },
    { index: 7, text: 'です。' },
];

describe('transcriptEdit', () => {
    it('names only the chunk whose words change, so the others keep their times', () => {
        expect(transcriptEdit(line, '今日は関が司会です。')).toEqual({ at: '/chunks/5', was: '関司会', text: '関が司会' });
        expect(transcriptEdit(line, '明日は関司会です。')).toEqual({ at: '/chunks/4', was: '今日は', text: '明日は' });
        expect(transcriptEdit(line, '今日は関司会でした。')).toEqual({ at: '/chunks/7', was: 'です。', text: 'でした。' });
    });

    it('names a run of chunks when the change goes over several', () => {
        expect(transcriptEdit(line, '今日は、関が司会です。')).toEqual({ at: '/chunks/5', was: '関司会', text: '、関が司会' });
        expect(transcriptEdit(line, '明日は関が司会です。')).toEqual({ at: '/chunks/4', through: 5, was: '今日は関司会', text: '明日は関が司会' });
    });

    it('takes a line out, or a part of it', () => {
        expect(transcriptEdit(line, '  ')).toEqual({ at: '/chunks/4', through: 7, was: '今日は関司会です。', text: '' });
        expect(transcriptEdit(line, '今日はです。')).toEqual({ at: '/chunks/5', was: '関司会', text: '' });
    });

    it('is no edit when nothing changes', () => {
        expect(transcriptEdit(line, ' 今日は関司会です。\n')).toBeNull();
        expect(transcriptEdit([], 'x')).toBeNull();
    });

    it('does not take the same words for both ends', () => {
        expect(transcriptEdit([{ index: 0, text: 'はい' }, { index: 1, text: 'はい' }], 'はい')).toEqual({ at: '/chunks/1', was: 'はい', text: '' });
    });
});
