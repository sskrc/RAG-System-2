import { describe, expect, it } from 'vitest';
import { buildVersionLabel, buildVersionTitle } from '../buildVersion';

const commit = '8a4adb3da50068eca400498567af8213a2a20d02';
// The label's spaces that do not break (inside the date, before a `·`).
const label = (text: string) => text.replace(/ ·/g, '\u00a0·').replace(/(\d\d\/\d\d) /, '$1\u00a0');

describe('buildVersionLabel', () => {
    it('shows the version, the short commit and when it was committed', () => {
        const build = { version: '0.1.0', commit, committed_at: '2026-10-29T08:54:23+09:00', dirty: false };
        expect(buildVersionLabel(build)).toBe(label('v0.1.0 · 8a4adb3 · 10/29 08:54'));
        expect(buildVersionTitle(build)).toBe(`${commit} 2026-10-29T08:54:23+09:00`);
    });

    it('marks a build with changes not yet committed', () => {
        const build = { version: '0.1.0', commit, committed_at: '2026-10-29T08:54:23+09:00', dirty: true };
        expect(buildVersionLabel(build)).toBe(label('v0.1.0 · 8a4adb3-dirty · 10/29 08:54'));
        expect(buildVersionTitle(build)).toBe(`${commit}-dirty 2026-10-29T08:54:23+09:00`);
    });

    it('keeps the time as committed, whatever the browser zone is', () => {
        const build = { version: '0.2.0', commit, committed_at: '2026-12-31T23:59:59-08:00', dirty: false };
        expect(buildVersionLabel(build)).toBe(label('v0.2.0 · 8a4adb3 · 12/31 23:59'));
    });

    it('is the version alone for a build that found no commit', () => {
        const build = { version: '0.1.0', commit: null, committed_at: null, dirty: false };
        expect(buildVersionLabel(build)).toBe('v0.1.0');
        expect(buildVersionTitle(build)).toBeUndefined();
    });
});
