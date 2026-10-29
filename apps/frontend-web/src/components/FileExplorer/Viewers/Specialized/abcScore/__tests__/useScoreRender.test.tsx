// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ScoreRender } from '../../../../../../types/api.generated';

// yue2-music-backends-2026-10-29.md §6: the score viewer asks the server to
// draw the text as it stands: the first text at once, an edit once typing
// pauses, and only the last of several.

const post = vi.fn();

vi.mock('../../../../../../lib/api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../../../lib/api')>();
    return { ...actual, apiClient: { ...actual.apiClient, post: (...args: unknown[]) => post(...args) } };
});

import { ApiError } from '../../../../../../lib/api';
import { SCORE_RENDER_DEBOUNCE_MS, useScoreRender } from '../useScoreRender';

type Drawing = ReturnType<typeof useScoreRender>;
let latest: Drawing | null = null;
const keep = (drawing: Drawing) => {
    latest = drawing;
};

const Probe = ({ text, share, out }: { text: string | null; share?: string; out: (drawing: Drawing) => void }) => {
    out(useScoreRender(text, share));
    return null;
};

const drawn = (musicxml: string | null): ScoreRender => ({
    musicxml,
    summary: null,
    problems: musicxml ? [] : [{ code: 'duration', voice: 'Vocal', bar: 2, line: 11, message: 'bar 2 is short' }],
});

describe('useScoreRender', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        vi.useFakeTimers();
        post.mockReset();
        latest = null;
        container = document.createElement('div');
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
        vi.useRealTimers();
    });

    const show = async (text: string | null, share?: string) => {
        await act(async () => {
            root.render(<Probe text={text} share={share} out={keep} />);
        });
    };
    const wait = async (ms: number) => {
        await act(async () => {
            await vi.advanceTimersByTimeAsync(ms);
        });
    };

    it('draws the first text at once, and the last edit once typing pauses', async () => {
        post.mockImplementation(async (_url: string, body: { abc: string }) => ({ data: drawn(`<score-partwise>${body.abc}</score-partwise>`) }));
        await show(null);
        expect(post).not.toHaveBeenCalled();
        expect(latest?.pending).toBe(false);

        await show('X:1');
        await wait(0);
        expect(post).toHaveBeenCalledTimes(1);
        expect(post.mock.calls[0][0]).toBe('/api/fs/music/score/render');
        expect(post.mock.calls[0][1]).toEqual({ abc: 'X:1' });
        expect(latest?.render?.musicxml).toBe('<score-partwise>X:1</score-partwise>');
        expect(latest?.pending).toBe(false);

        await show('X:12');
        await wait(SCORE_RENDER_DEBOUNCE_MS / 2);
        await show('X:123');
        expect(latest?.pending).toBe(true);
        await wait(SCORE_RENDER_DEBOUNCE_MS / 2);
        expect(post).toHaveBeenCalledTimes(1);
        await wait(SCORE_RENDER_DEBOUNCE_MS);
        expect(post).toHaveBeenCalledTimes(2);
        expect(post.mock.calls[1][1]).toEqual({ abc: 'X:123' });
        expect(latest?.render?.musicxml).toBe('<score-partwise>X:123</score-partwise>');
    });

    it('answers a broken score with its problems and nothing to draw', async () => {
        post.mockResolvedValue({ data: drawn(null) });
        await show('X:1\nbroken');
        await wait(0);
        expect(latest?.render?.musicxml).toBeNull();
        expect(latest?.render?.problems[0]).toMatchObject({ voice: 'Vocal', bar: 2, line: 11 });
        expect(latest?.failure).toBeNull();
    });

    it("asks under a share for a share's visitor", async () => {
        post.mockResolvedValue({ data: drawn('<score-partwise/>') });
        await show('X:1', 'tok');
        await wait(0);
        expect(post.mock.calls[0][0]).toBe('/api/v1/public/shares/tok/music/score/render');
    });

    it('says a score is too long, and keeps the one drawn before', async () => {
        post.mockResolvedValueOnce({ data: drawn('<score-partwise/>') });
        await show('X:1');
        await wait(0);
        post.mockRejectedValueOnce(new ApiError({ kind: 'client', status: 413, message: 'too long' }));
        await show('X:1 and much more');
        await wait(SCORE_RENDER_DEBOUNCE_MS);
        expect(latest?.failure).toBe('tooLong');
        expect(latest?.render?.musicxml).toBe('<score-partwise/>');
        post.mockRejectedValueOnce(new ApiError({ kind: 'network', message: 'offline' }));
        await show('X:1 again');
        await wait(SCORE_RENDER_DEBOUNCE_MS);
        expect(latest?.failure).toBe('failed');
    });
});
