import { describe, expect, it } from 'vitest';
import { DEFAULT_CHAT_THEME, isChatTheme } from '../chatTheme';

describe('the chat theme', () => {
    it('is dark or light, and nothing else', () => {
        expect(isChatTheme('dark')).toBe(true);
        expect(isChatTheme('light')).toBe(true);
        for (const other of ['', 'Dark', 'auto', 'system', null, undefined, 1, {}]) expect(isChatTheme(other), String(other)).toBe(false);
    });

    it('starts dark, as the chat\'s defaults do', () => {
        expect(DEFAULT_CHAT_THEME).toBe('dark');
    });
});
