// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const listeners = new Map<string, (payload: unknown) => void>();
vi.mock('react-i18next', () => {
    const t = (key: string) => key;
    return { useTranslation: () => ({ t }) };
});
vi.mock('@monaco-editor/react', () => ({ default: () => null }));
vi.mock('y-monaco', () => ({ MonacoBinding: class {} }));
vi.mock('../../../../UserContext', () => ({ useUser: () => ({ user: null }) }));
vi.mock('../../../../../theme', () => ({ useTheme: () => ({ theme: 'light' }), schemeOfTheme: () => 'light' }));
vi.mock('../collabSession', () => ({
    LOCAL_ORIGIN: {},
    rebaseDraft: () => ({}),
    acquireCollabSession: () => ({
        on: (event: string, listener: (payload: unknown) => void) => {
            listeners.set(event, listener);
            return () => {};
        },
        isReady: () => false,
        getStatus: () => 'connected',
        getPeerCount: () => 1,
        release: () => {},
        awareness: { setLocalStateField: () => {}, getStates: () => new Map() },
        doc: { clientID: 1 },
        clientId: 'c',
    }),
}));

const { default: CollaborativeMonacoEditor } = await import('../CollaborativeMonacoEditor');

let host: HTMLDivElement;
let root: Root;
beforeEach(async () => {
    vi.useFakeTimers();
    host = document.createElement('div');
    root = createRoot(host);
    await act(async () => root.render(<CollaborativeMonacoEditor value="" onChange={() => {}} fileUuid="u" language="plaintext" />));
});
afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
});

// feature-gaps-2026-12-28.md 22
it('the notice that the file\'s version was taken stays until it is closed; an error still goes', async () => {
    await act(async () => {
        listeners.get('notice')!('external_conflict');
        listeners.get('error')!('passing');
    });
    expect(host.textContent).toContain('passing');
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(host.textContent).not.toContain('passing');
    expect(host.textContent).toContain('preview.collabExternalConflict');
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="common.close"]')!.click());
    expect(host.textContent).not.toContain('preview.collabExternalConflict');
});
