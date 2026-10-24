// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePlayerTranslation } from '../usePlayerTranslation';
import type { TranslatedCue } from '../translationCues';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const unit = (index: number, text: string): TranslatedCue => ({ index, last: index, start: index * 2, end: index * 2 + 1.5, text, fallback: false });
const subtitles = new Response(`${JSON.stringify({ total: 3, from: 0, cues: [unit(0, 'S0'), unit(1, 'S1'), unit(2, 'S2')] })}\n${JSON.stringify({ done: true, total: 3 })}\n`, { status: 200 });

let host: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;
let seen: ReturnType<typeof usePlayerTranslation>;

type Options = Partial<Parameters<typeof usePlayerTranslation>[0]>;
const Probe = ({ options, out }: { options: Options; out: (value: ReturnType<typeof usePlayerTranslation>) => void }) => {
    out(usePlayerTranslation({ fileUuid: 'f1', lang: 'ja', captionOn: true, listOpen: false, currentTime: 0.5, dubLang: null, dubLines: [], ...options }));
    return null;
};
const render = async (options: Options) => {
    await act(async () => {
        root.render(<Probe options={options} out={(value) => { seen = value; }} />);
    });
};

beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    fetchMock = vi.fn().mockImplementation(() => Promise.resolve(subtitles.clone()));
    vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
});

describe('usePlayerTranslation', () => {
    it('asks while the caption or the list shows, and not otherwise or on a share', async () => {
        await render({ captionOn: false, listOpen: false });
        expect(fetchMock).not.toHaveBeenCalled();
        expect(seen.lang).toBeNull();
        await render({ shareToken: 'tok' });
        expect(fetchMock).not.toHaveBeenCalled();
        await render({ captionOn: false, listOpen: true });
        await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
        expect(seen.lang).toBe('ja');
        // The list asks for all of it, in the larger size.
        expect(JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string).count).toBe(100);
    });

    it('lets the lines a dub of the same language speaks stand in for the subtitles', async () => {
        await render({});
        await vi.waitFor(() => expect(seen.cues.map((cue) => cue.text)).toEqual(['S0', 'S1', 'S2']));
        const spoken = [unit(1, 'D1')];
        await render({ dubLang: 'ja', dubLines: spoken });
        expect(seen.cues.map((cue) => cue.text)).toEqual(['S0', 'D1', 'S2']);
        // Another language's dub does not.
        await render({ dubLang: 'fr', dubLines: spoken });
        expect(seen.cues.map((cue) => cue.text)).toEqual(['S0', 'S1', 'S2']);
        await render({ dubLang: null, dubLines: spoken });
        expect(seen.cues.map((cue) => cue.text)).toEqual(['S0', 'S1', 'S2']);
    });
});
