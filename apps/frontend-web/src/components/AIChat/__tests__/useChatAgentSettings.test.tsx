// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const get = vi.fn();
vi.mock('../../../lib/api', async () => {
    const { apiUrl, routes } = await vi.importActual<typeof import('../../../lib/api/routes')>('../../../lib/api/routes');
    return { apiClient: { get: (...args: unknown[]) => get(...args) }, apiUrl, routes };
});
vi.mock('../../../contexts/ConfigContext', () => ({ useConfig: () => ({ config: null }) }));
vi.mock('../../UserContext', () => ({ useUser: () => ({ user: { uid: 1000 } }) }));

const { useChatAgentSettings } = await import('../useChatAgentSettings');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Settings = ReturnType<typeof useChatAgentSettings>;
const row = (id: string, chatDefault = false, thinking: string | null = null) => ({ id, label: id, provider: 'ollama', model: id, chat_default: chatDefault, thinking });
const status = { data: { models: { chat: { provider: 'ollama', model: 'a', available: [row('a', true), row('b')] } } } };
const levelStatus = { data: { models: { chat: { provider: 'ollama', model: 'a', available: [
    { ...row('a', true, 'toggle'), thinking_levels: ['low', 'medium', 'high'], thinking_level: 'medium' },
    { ...row('b', false, 'always'), thinking_levels: ['medium'] },
    row('c', false, 'toggle'),
] } } } };
const thinkingStatus = { data: { models: { chat: { provider: 'ollama', model: 'a', available: [row('a', true, 'toggle'), row('b', false, 'always')] } } } };

let host: HTMLElement;
let root: Root;
let settings: Settings;

const Probe = ({ out }: { out: (value: Settings) => void }) => {
    out(useChatAgentSettings(null, async () => undefined));
    return null;
};

beforeEach(() => {
    window.localStorage.clear();
    vi.useFakeTimers();
    get.mockReset();
    host = document.createElement('div');
    root = createRoot(host);
});

afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
});

describe('useChatAgentSettings', () => {
    it('reads the rows the table has', async () => {
        get.mockResolvedValue(status);
        await act(async () => root.render(<Probe out={(value) => { settings = value; }} />));
        expect(get).toHaveBeenCalledWith('/api/fs/ai/status', { timeout: 3000 });
        expect(settings.models.map((model) => model.id)).toEqual(['a', 'b']);
        expect(settings.activeModel?.id).toBe('a');
    });

    it('keeps the rows it read when a later read fails', async () => {
        get.mockResolvedValueOnce(status).mockRejectedValue(new Error('timeout of 3000ms exceeded'));
        await act(async () => root.render(<Probe out={(value) => { settings = value; }} />));
        await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
        expect(get).toHaveBeenCalledTimes(2);
        expect(settings.models.map((model) => model.id)).toEqual(['a', 'b']);
    });

    // chat-features-2026-10-22.md T 5: "off" is a step on a row that can be
    // switched, is kept per user, and rides in every request.
    it('offers "off" on a toggle row only, and sends the switch only there', async () => {
        get.mockResolvedValue(thinkingStatus);
        await act(async () => root.render(<Probe out={(value) => { settings = value; }} />));
        expect(settings.thinking.efforts).toEqual(['off', 'default']);
        expect(settings.thinking.effort).toBe('default');
        expect(settings.current().thinking).toBe(true);
        act(() => settings.thinking.select('off'));
        expect(settings.thinking.effort).toBe('off');
        expect(settings.current().thinking).toBe(false);
        expect(window.localStorage.getItem('aiChat.thinking.1000')).toBe('off');
        // A row that always thinks and offers no depth has nothing to choose, and the request leaves the field out.
        act(() => settings.selectModel('b'));
        expect(settings.thinking.efforts).toEqual(['default']);
        expect(settings.thinking.effort).toBe('default');
        expect(settings.current().thinking).toBeNull();
    });

    it('starts on from nothing saved, and off from a saved off', async () => {
        get.mockResolvedValue(thinkingStatus);
        window.localStorage.setItem('aiChat.thinking.1000', 'off');
        await act(async () => root.render(<Probe out={(value) => { settings = value; }} />));
        expect(settings.thinking.effort).toBe('off');
        act(() => settings.thinking.select('default'));
        expect(window.localStorage.getItem('aiChat.thinking.1000')).toBeNull();
    });

    it('sends no thinking for a row the server has not answered for', async () => {
        get.mockResolvedValue(status);
        await act(async () => root.render(<Probe out={(value) => { settings = value; }} />));
        expect(settings.thinking.efforts).toEqual(['default']);
        expect(settings.current().thinking).toBeNull();
    });

    // chat-features-2026-10-22.md T (10-24): off, then the depths the row
    // offers with its own marked; the pick is kept per user, and a pick the
    // row does not offer is not sent.
    it('lists off and the offered depths, keeps the pick, and sends only an offered one', async () => {
        get.mockResolvedValue(levelStatus);
        await act(async () => root.render(<Probe out={(value) => { settings = value; }} />));
        // The row's own depth is one of the steps: no separate "default".
        expect(settings.thinking.efforts).toEqual(['off', 'low', 'medium', 'high']);
        expect(settings.thinking.defaultLevel).toBe('medium');
        expect(settings.thinking.effort).toBe('medium');
        expect(settings.current().thinkingLevel).toBeNull();
        act(() => settings.thinking.select('high'));
        expect(settings.thinking.effort).toBe('high');
        expect(settings.current().thinkingLevel).toBe('high');
        expect(window.localStorage.getItem('aiChat.thinkingLevel.1000')).toBe('high');
        // 'high' is not offered by the row that always thinks (it lists medium, has no own): back to the row's own.
        act(() => settings.selectModel('b'));
        expect(settings.thinking.efforts).toEqual(['default', 'medium']);
        expect(settings.thinking.effort).toBe('default');
        expect(settings.current().thinkingLevel).toBeNull();
        // A row that offers none: off or on.
        act(() => settings.selectModel('c'));
        expect(settings.thinking.efforts).toEqual(['off', 'default']);
        expect(settings.current().thinkingLevel).toBeNull();
        // Back on the first row the saved pick is still there.
        act(() => settings.selectModel('a'));
        expect(settings.current().thinkingLevel).toBe('high');
        // Picking the row's own by name saves no depth: it follows the admin.
        act(() => settings.thinking.select('medium'));
        expect(settings.thinking.effort).toBe('medium');
        expect(window.localStorage.getItem('aiChat.thinkingLevel.1000')).toBeNull();
        // Off keeps the depth for when thinking comes back.
        act(() => settings.thinking.select('high'));
        act(() => settings.thinking.select('off'));
        expect(settings.current()).toMatchObject({ thinking: false, thinkingLevel: 'high' });
    });

    it('ignores a saved depth that means nothing', async () => {
        get.mockResolvedValue(levelStatus);
        window.localStorage.setItem('aiChat.thinkingLevel.1000', 'xhigh');
        await act(async () => root.render(<Probe out={(value) => { settings = value; }} />));
        expect(settings.thinking.effort).toBe('medium');
        expect(settings.current().thinkingLevel).toBeNull();
    });
});
