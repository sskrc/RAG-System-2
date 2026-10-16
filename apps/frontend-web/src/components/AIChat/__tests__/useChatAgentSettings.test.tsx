// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const get = vi.fn();
vi.mock('../../../lib/api', () => ({ apiClient: { get: (...args: unknown[]) => get(...args) }, api: { fs: (path: string) => `/api/fs/${path}` } }));
vi.mock('../../../contexts/ConfigContext', () => ({ useConfig: () => ({ config: null }) }));
vi.mock('../../UserContext', () => ({ useUser: () => ({ user: { uid: 1000 } }) }));

const { useChatAgentSettings } = await import('../useChatAgentSettings');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Settings = ReturnType<typeof useChatAgentSettings>;
const row = (id: string, chatDefault = false) => ({ id, label: id, service: 'ollama', provider: 'ollama', model: id, chat_default: chatDefault });
const status = { data: { models: { chat: { provider: 'ollama', model: 'a', available: [row('a', true), row('b')] } } } };

let host: HTMLElement;
let root: Root;
let settings: Settings;

const Probe = ({ out }: { out: (value: Settings) => void }) => {
    out(useChatAgentSettings(null, async () => undefined));
    return null;
};

beforeEach(() => {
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
    it('waits longer than the backend checks the services', async () => {
        get.mockResolvedValue(status);
        await act(async () => root.render(<Probe out={(value) => { settings = value; }} />));
        expect(get).toHaveBeenCalledWith('/api/fs/ai/status', { timeout: 5000 });
        expect(settings.models.map((model) => model.id)).toEqual(['a', 'b']);
        expect(settings.activeModel?.id).toBe('a');
    });

    it('keeps the rows it read when a later read fails', async () => {
        get.mockResolvedValueOnce(status).mockRejectedValue(new Error('timeout of 5000ms exceeded'));
        await act(async () => root.render(<Probe out={(value) => { settings = value; }} />));
        await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
        expect(get).toHaveBeenCalledTimes(2);
        expect(settings.models.map((model) => model.id)).toEqual(['a', 'b']);
    });
});
