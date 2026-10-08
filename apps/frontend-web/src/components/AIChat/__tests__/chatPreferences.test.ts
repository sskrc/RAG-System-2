// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { readChatPreference, writeChatPreference } from '../chatPreferences';

// security-review-2026-10-07.md SC-70: the chat's model and permission mode
// are kept per user, and the shared keys of before are not inherited.

describe('chat preferences', () => {
    beforeEach(() => window.localStorage.clear());

    it('are kept per user', () => {
        writeChatPreference('permissionMode', 1000, 'full');
        writeChatPreference('modelId', 1000, 'remote-row');
        expect(readChatPreference('permissionMode', 1000)).toBe('full');
        expect(readChatPreference('permissionMode', 2000)).toBeNull();
        expect(readChatPreference('modelId', 2000)).toBeNull();
        writeChatPreference('modelId', 1000, null);
        expect(readChatPreference('modelId', 1000)).toBeNull();
    });

    it('drop the shared keys of before instead of handing them on', () => {
        window.localStorage.setItem('aiChat.permissionMode', 'full');
        window.localStorage.setItem('aiChat.modelId', 'remote-row');
        expect(readChatPreference('permissionMode', 2000)).toBeNull();
        expect(readChatPreference('modelId', 2000)).toBeNull();
        expect(window.localStorage.getItem('aiChat.permissionMode')).toBeNull();
        expect(window.localStorage.getItem('aiChat.modelId')).toBeNull();
    });

    it('keep nothing before the user is known', () => {
        writeChatPreference('permissionMode', undefined, 'full');
        expect(window.localStorage.length).toBe(0);
        expect(readChatPreference('permissionMode', undefined)).toBeNull();
    });
});
