import { describe, expect, it } from 'vitest';
import { CHAT_KEYS_SELECTOR, isChatKey } from '../chatKeys';

/**
 * The app's half of the chat's promise about the keyboard: a key pressed inside
 * the chat's own dialog or menu is not the app's (chatKeys.ts). The test runs in
 * Node, so the elements are stood in for by what `isChatKey` asks of them.
 */
class FakeElement {
    constructor(private readonly insideChat: boolean) {}
    closest(selector: string): FakeElement | null {
        return selector === CHAT_KEYS_SELECTOR && this.insideChat ? this : null;
    }
}

describe('isChatKey', () => {
    it('asks for the chat\'s layer and for what holds the keys itself', () => {
        expect(CHAT_KEYS_SELECTOR).toBe('[data-ai-chat-layer], [data-chat-keys]');
    });

    it('is true for a target inside the chat and false anywhere else', () => {
        const globalElement = globalThis as { Element?: unknown };
        const before = globalElement.Element;
        globalElement.Element = FakeElement;
        try {
            expect(isChatKey({ target: new FakeElement(true) as unknown as EventTarget })).toBe(true);
            expect(isChatKey({ target: new FakeElement(false) as unknown as EventTarget })).toBe(false);
            expect(isChatKey({ target: null })).toBe(false);
        } finally {
            globalElement.Element = before;
        }
    });
});
