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
        const asked = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/transcript')).length;
        fetchMock.mockImplementation(() => answer(200, emptyReport));
        await render(true);
        expect(asked()).toBe(1);

        // The transcription finished while the panel was closed.
        fetchMock.mockImplementation(() => answer(200, spokenReport));
        await render(false);
        await render(true);
        expect(asked()).toBe(2);
        expect(host.textContent).toContain('こんにちは。');

        await render(false);
        await render(true);
        expect(asked()).toBe(2);
    });

    /** The server: a transcript of two chunks in one line, corrected by PATCH. */
    const correctableServer = (editable: boolean, patched: (edit: unknown) => Promise<Response>) => {
        let said = '関司会です。';
        fetchMock.mockImplementation((url: string, init?: RequestInit) => {
            if (!url.includes('/corrections')) {
                return answer(200, { units: [{ ...spokenReport.units[0], source_text: said, custom_fields: { transcription_chunks: [{ text: '今日は', start: 0, end: 1 }, { text: said, start: 1, end: 2 }] } }] });
            }
            if (init?.method !== 'PATCH') return answer(200, { state: 'none', reusable: false, editable });
            const edit = JSON.parse(String(init.body)) as { text: string };
            return patched(edit).then((response) => {
                if (response.ok) said = edit.text;
                return response;
            });
        });
    };
    const button = (name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)
        ?? [...host.querySelectorAll('button')].find((candidate) => candidate.textContent === name);
    const press = async (target?: HTMLElement | null) => { await act(async () => { target?.click(); }); };
    const type = async (text: string) => {
        await act(async () => {
            const field = host.querySelector('textarea')!;
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text);
            field.dispatchEvent(new Event('input', { bubbles: true }));
        });
    };

    it('corrects a line where it is, and shows what is kept', async () => {
        const patched = vi.fn(() => answer(200, { state: 'in_use', reusable: false, editable: true }));
        correctableServer(true, patched);
        await render(true);
        await press(button('preview.words.correctTranscript'));
        await press([...host.querySelectorAll('button')].find((row) => row.textContent?.includes('今日は関司会です。')));
        await type('今日は関が司会です。');
        await press(button('common.save'));
        expect(patched).toHaveBeenCalledWith({ at: '/chunks/1', was: '関司会です。', text: '関が司会です。' });
        expect(host.querySelector('textarea')).toBeNull();
        expect(host.textContent).toContain('今日は関が司会です。');
        expect(host.textContent).toContain('preview.words.inUse');
    });

    it('keeps what was typed when the words changed meanwhile', async () => {
        correctableServer(true, () => answer(409, { error: 'conflict' }));
        await render(true);
        await press(button('preview.words.correctTranscript'));
        await press([...host.querySelectorAll('button')].find((row) => row.textContent?.includes('今日は関司会です。')));
        await type('今日は関が司会です。');
        await press(button('common.save'));
        expect(host.querySelector('textarea')?.value).toBe('今日は関が司会です。');
        expect(host.textContent).toContain('preview.words.changed');
    });

    it('offers no correcting to who may not write the file', async () => {
        correctableServer(false, () => answer(403, {}));
        await render(true);
        expect(host.textContent).toContain('今日は関司会です。');
        expect(button('preview.words.correctTranscript')).toBeUndefined();
    });
});
