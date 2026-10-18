import { describe, expect, it } from 'vitest';
import { pickUiLanguage } from '../i18n';

// architecture-review-ui-shell-2026-10-18.md: one rule for every page.
describe('the UI language', () => {
    it('is the person\'s own choice first, then the instance\'s, then the browser\'s', () => {
        expect(pickUiLanguage('en', 'ja', 'ja-JP')).toBe('en');
        expect(pickUiLanguage(null, 'ja', 'en-US')).toBe('ja');
        expect(pickUiLanguage(null, null, 'ja-JP')).toBe('ja');
        expect(pickUiLanguage(undefined, undefined, undefined)).toBe('en');
    });

    it('passes over what the UI is not written in', () => {
        expect(pickUiLanguage('fr', 'de', 'ja')).toBe('ja');
        expect(pickUiLanguage(' JA ', null, null)).toBe('ja');
    });
});
