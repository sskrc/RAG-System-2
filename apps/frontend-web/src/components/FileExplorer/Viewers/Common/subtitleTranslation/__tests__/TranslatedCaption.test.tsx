// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import TranslatedCaption from '../TranslatedCaption';
import { RETRY_AFTER_MS, useSubtitleTranslation } from '../useSubtitleTranslation';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const cue = (index: number) => ({ index, last: index, start: index * 2, end: index * 2 + 1.5, text: `T${index}`, fallback: false });
/** The server's answer to one request: a batch line and then `done`. */
const streamOf = (from: number, to: number, total: number) =>
    new Response(
        `${JSON.stringify({ total, from, cues: Array.from({ length: to - from }, (_, at) => cue(from + at)) })}\n${JSON.stringify({ done: true, total })}\n`,
        { status: 200 },
    );

let host: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;

/** The player's part: it asks (`useSubtitleTranslation`) and the caption draws what is known. */
const Player: React.FC<{ lang: string | null; currentTime: number }> = ({ lang, currentTime }) => {
    const { cues, status } = useSubtitleTranslation('f1', lang, currentTime);
    return <TranslatedCaption lang={lang} cues={cues} status={status} currentTime={currentTime} />;
};

const render = async (lang: string | null, currentTime: number) => {
    await act(async () => {
        root.render(<Player lang={lang} currentTime={currentTime} />);
    });
};

const bodies = () => fetchMock.mock.calls.map(([, init]) => JSON.parse((init as RequestInit).body as string));

beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
});

describe('TranslatedCaption', () => {
    it('asks and draws nothing while no language is chosen', async () => {
        await render(null, 1);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(host.textContent).toBe('');
    });

    it('asks for the cues at the playhead, shows the one on screen, and asks ahead', async () => {
        fetchMock.mockImplementation((_url: string, init: RequestInit) => {
            const { at, from } = JSON.parse(init.body as string);
            return Promise.resolve(at !== undefined ? streamOf(0, 20, 60) : streamOf(from, Math.min(60, from + 20), 60));
        });
        await render('en', 0.5);
        expect(fetchMock.mock.calls[0][0]).toBe('/api/fs/files/f1/subtitle-translate');
        expect(JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string)).toEqual({ lang: 'en', at: 0.5, count: 20 });
        expect(host.textContent).toBe('T0');
        // The next batch is asked for by number, once the first is there.
        await vi.waitFor(() => expect(bodies()).toContainEqual({ lang: 'en', from: 20, count: 20 }));
        await render('en', 2.2);
        expect(host.textContent).toBe('T1');
    });

    it('asks again where the playhead went after a seek, and not for what it has', async () => {
        fetchMock.mockImplementation((_url: string, init: RequestInit) => {
            const { at, from } = JSON.parse(init.body as string);
            return Promise.resolve(at !== undefined ? streamOf(40, 60, 100) : streamOf(from, from + 20, 100));
        });
        await render('en', 80.5);
        expect(bodies()[0]).toEqual({ lang: 'en', at: 80.5, count: 20 });
        expect(host.textContent).toBe('T40');
    });

    it('says so when the server fails, and stops asking', async () => {
        fetchMock.mockResolvedValue(new Response(`${JSON.stringify({ error: 'translation_failed' })}\n`, { status: 200 }));
        await render('en', 1);
        await vi.waitFor(() => expect(host.textContent).toBe('preview.subtitleTranslateFailed'));
        const asked = fetchMock.mock.calls.length;
        await render('en', 30);
        expect(fetchMock.mock.calls.length).toBe(asked);
    });

    it('tries the same request again a while after a failure, and shows the cues when it works', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            fetchMock.mockResolvedValueOnce(new Response(`${JSON.stringify({ error: 'translation_failed' })}\n`, { status: 200 }));
            fetchMock.mockImplementation(() => Promise.resolve(streamOf(0, 20, 60)));
            await render('en', 0.5);
            await vi.waitFor(() => expect(host.textContent).toBe('preview.subtitleTranslateFailed'));
            expect(fetchMock).toHaveBeenCalledTimes(1);
            await act(async () => {
                vi.advanceTimersByTime(RETRY_AFTER_MS + 1);
            });
            await vi.waitFor(() => expect(host.textContent).toBe('T0'));
            expect(bodies()[1]).toEqual({ lang: 'en', at: 0.5, count: 20 });
        } finally {
            vi.useRealTimers();
        }
    });
});
