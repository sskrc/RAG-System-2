// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REVOKE_AFTER_MS, oneLine, savedStem, saveText } from '../saveFile';

describe('names that come from a file name', () => {
    it('make one line of plain characters: no line break, no control, no tab', () => {
        expect(oneLine('a\nb\r\nc\td')).toBe('a b c d');
        expect(oneLine('x\u0000y\u001bz‮w')).toBe('xyzw');
        expect(oneLine('  LOFI3.M2 ')).toBe('LOFI3.M2');
    });

    it('make a saved name with no extension, no slash and no backslash, and a fallback when nothing is left', () => {
        expect(savedStem('LOFI3.M2', 'tones')).toBe('LOFI3');
        expect(savedStem('a/b\\c.m2', 'tones')).toBe('abc');
        expect(savedStem('evil\n.opm.m2', 'tones')).toBe('evil .opm');
        expect(savedStem('../../x.m2', 'tones')).toBe('....x');
        expect(savedStem('.m2', 'tones')).toBe('tones');
        expect(savedStem('//', 'tones')).toBe('tones');
        expect(savedStem('', 'tones')).toBe('tones');
    });
});

describe('saveText', () => {
    const clicked: { download: string; href: string; inDocument: boolean }[] = [];
    let created: Blob[];

    beforeEach(() => {
        vi.useFakeTimers();
        clicked.length = 0;
        created = [];
        URL.createObjectURL = vi.fn((blob: Blob | MediaSource) => {
            created.push(blob as Blob);
            return 'blob:test';
        });
        URL.revokeObjectURL = vi.fn();
        vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
            clicked.push({ download: this.download, href: this.getAttribute('href') ?? '', inDocument: document.body.contains(this) });
        });
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('clicks a link to the text, named, that is in the page while it is clicked and out of it after', () => {
        saveText('LOFI3.opm', 'hello');
        expect(clicked).toEqual([{ download: 'LOFI3.opm', href: 'blob:test', inDocument: true }]);
        expect(document.querySelector('a[download]')).toBeNull();
        expect(created).toHaveLength(1);
        expect(created[0].size).toBe(5);
    });

    it('lets go of the address later, not in the click: a browser may start the save after it', () => {
        saveText('x.opm', 'hello');
        expect(URL.revokeObjectURL).not.toHaveBeenCalled();
        vi.advanceTimersByTime(REVOKE_AFTER_MS - 1);
        expect(URL.revokeObjectURL).not.toHaveBeenCalled();
        vi.advanceTimersByTime(2);
        expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:test');
    });
});
