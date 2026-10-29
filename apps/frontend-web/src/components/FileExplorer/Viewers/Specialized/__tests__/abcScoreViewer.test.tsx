// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ScoreRender } from '../../../../../types/api.generated';

// yue2-music-backends-2026-10-29.md §6: the ABC viewer draws what the server
// answers for the text: the score and its summary, or the problems — in the
// text tab as a list, over the score as a notice.

const post = vi.fn();
const fetched = vi.fn();
const edits: Array<(value: string) => void> = [];

vi.mock('../../../../../lib/api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../../lib/api')>();
    return {
        ...actual,
        apiFetch: async (url: string) => {
            fetched(url);
            return { arrayBuffer: async () => new TextEncoder().encode('% rag-music seed: 7\nX:1\n').buffer };
        },
        apiClient: { ...actual.apiClient, post: (...args: unknown[]) => post(...args) },
    };
});
vi.mock('../../Audio/ScoreView', () => ({
    default: ({ xmlContent }: { xmlContent: string }) => <div data-testid="score">{xmlContent}</div>,
}));
vi.mock('../../Audio/ScorePlayback', () => ({
    default: ({ musicXml }: { musicXml: string }) => <div data-testid="player">{musicXml}</div>,
}));
vi.mock('../../Code/TextEditor', () => ({
    default: ({ value, onChange, readOnly }: { value: string; onChange: (value: string) => void; readOnly?: boolean }) => {
        edits.push(onChange);
        return <pre data-testid="editor" data-readonly={String(Boolean(readOnly))}>{value}</pre>;
    },
}));

import AbcScoreViewer from '../AbcScoreViewer';

const DRAWN: ScoreRender = {
    musicxml: '<score-partwise/>',
    summary: {
        sections: [{ name: 'verse', bars: 2 }, { name: 'chorus', bars: 2 }],
        bars: 4,
        key: 'C',
        meter: '4/4',
        tempo_bpm: 96,
        chords: ['C', 'G', 'F'],
        nominal_seconds: 10,
        vocal_notes: 9,
        ins_notes: 0,
        has_chords: true,
    },
    problems: [],
};

const BROKEN: ScoreRender = {
    musicxml: null,
    summary: null,
    problems: [
        { code: 'duration', voice: 'Vocal', bar: 2, line: 13, message: 'Vocal bar 2 lasts 15/16 of its meter' },
        { code: 'header', voice: null, bar: null, line: 3, message: 'the header needs M:' },
    ],
};

describe('AbcScoreViewer', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        post.mockReset();
        fetched.mockReset();
        edits.length = 0;
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
    });

    const settle = async (ms = 20) => {
        for (let i = 0; i < 5; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
    };
    const tab = (key: string) => Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.includes(key));
    const click = async (button: HTMLButtonElement | undefined) => {
        expect(button).toBeDefined();
        await act(async () => { button!.click(); });
        await settle();
    };

    it('draws the score the server answers, with what it is', async () => {
        post.mockResolvedValue({ data: DRAWN });
        await act(async () => { root.render(<AbcScoreViewer fileUuid="u-1" filename="song.abc" />); });
        await settle();
        expect(fetched).toHaveBeenCalledWith('/api/fs/files/u-1');
        expect(post.mock.calls[0][1]).toEqual({ abc: '% rag-music seed: 7\nX:1\n' });
        expect(container.querySelector('[data-testid="score"]')?.textContent).toBe('<score-partwise/>');
        expect(container.textContent).toContain('preview.abcScore.bars');
        expect(container.textContent).toContain('preview.abcScore.chords');
        await click(tab('preview.daw'));
        expect(container.querySelector('[data-testid="player"]')?.textContent).toBe('<score-partwise/>');
    });

    it('lists the problems in the text tab, and says so over the score', async () => {
        post.mockResolvedValue({ data: BROKEN });
        await act(async () => { root.render(<AbcScoreViewer fileUuid="u-1" filename="song.abc" />); });
        await settle();
        expect(container.querySelector('[data-testid="score"]')).toBeNull();
        expect(container.textContent).toContain('preview.abcScore.invalid');
        await click(tab('preview.abcScore.showProblems'));
        expect(container.querySelector('[data-testid="editor"]')?.getAttribute('data-readonly')).toBe('false');
        const rows = Array.from(container.querySelectorAll('li')).map((row) => row.textContent);
        expect(rows).toHaveLength(2);
        expect(rows[0]).toContain('preview.abcScore.problemLine');
        expect(rows[0]).toContain('preview.abcScore.problemBar');
        expect(rows[0]).toContain('Vocal bar 2 lasts 15/16 of its meter');
        expect(rows[1]).toContain('the header needs M:');
    });

    it('draws an edit before it is saved', async () => {
        post.mockResolvedValueOnce({ data: BROKEN }).mockResolvedValue({ data: DRAWN });
        await act(async () => { root.render(<AbcScoreViewer fileUuid="u-1" filename="song.abc" />); });
        await settle();
        await click(tab('preview.code'));
        await act(async () => { edits[edits.length - 1]('X:1\nfixed\n'); });
        await settle(150);
        expect(post).toHaveBeenCalledTimes(2);
        expect(post.mock.calls[1][1]).toEqual({ abc: 'X:1\nfixed\n' });
        expect(container.querySelectorAll('li')).toHaveLength(0);
        await click(tab('preview.score'));
        expect(container.querySelector('[data-testid="score"]')?.textContent).toBe('<score-partwise/>');
    });

    it('reads bytes in hand without the server, and does not save them over the file', async () => {
        post.mockResolvedValue({ data: DRAWN });
        const bytes = new TextEncoder().encode('X:1\n');
        await act(async () => { root.render(<AbcScoreViewer fileUuid="" filename="song.abc" bytes={bytes} />); });
        await settle();
        expect(fetched).not.toHaveBeenCalled();
        expect(post.mock.calls[0][1]).toEqual({ abc: 'X:1\n' });
        await click(tab('preview.code'));
        expect(container.querySelector('[data-testid="editor"]')?.getAttribute('data-readonly')).toBe('true');
    });
});
