// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import TranscriptPanel from '../TranscriptPanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The panel's words are its translation keys, so the assertions name the state.
vi.mock('react-i18next', () => {
    const t = (key: string) => key;
    return { useTranslation: () => ({ t }) };
});

const answer = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status }));
const emptyReport = { file_uuid: 'f1', units: [] };
const spokenReport = {
    file_uuid: 'f1',
    units: [{
        unit_type: 'media_transcript',
        source_text: 'こんにちは。',
        custom_fields: { transcription_chunks: [{ text: 'こんにちは。', start: 0, end: 1.5 }] },
    }],
};

let host: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;
let consoleError: ReturnType<typeof vi.spyOn>;

const render = async (open: boolean) => {
    await act(async () => {
        root.render(<TranscriptPanel open={open} fileUuid="f1" currentTime={0} />);
    });
};

beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    consoleError.mockRestore();
});

describe('TranscriptPanel', () => {
    it('shows a file with no transcript as empty, not as a failure', async () => {
        fetchMock.mockImplementation(() => answer(200, emptyReport));
        await render(true);
        expect(host.textContent).toContain('preview.transcriptEmpty');
        expect(host.textContent).not.toContain('preview.transcriptUnavailable');
        expect(consoleError).not.toHaveBeenCalled();
    });

    it('reports a request that failed as unavailable', async () => {
        fetchMock.mockImplementation(() => answer(500, { error: 'boom' }));
        await render(true);
        expect(host.textContent).toContain('preview.transcriptUnavailable');
        expect(consoleError).toHaveBeenCalledTimes(1);
    });

    it('lists the spoken lines', async () => {
        fetchMock.mockImplementation(() => answer(200, spokenReport));
        await render(true);
        expect(host.textContent).toContain('こんにちは。');
        expect(host.textContent).not.toContain('preview.transcriptEmpty');
    });

    it('asks again when reopened after an empty answer, but not after lines arrived', async () => {
        fetchMock.mockImplementation(() => answer(200, emptyReport));
        await render(true);
        expect(fetchMock).toHaveBeenCalledTimes(1);

        // The transcription finished while the panel was closed.
        fetchMock.mockImplementation(() => answer(200, spokenReport));
        await render(false);
        await render(true);
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(host.textContent).toContain('こんにちは。');

        await render(false);
        await render(true);
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });
});
