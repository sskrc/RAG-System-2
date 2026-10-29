import { useEffect, useRef, useState } from 'react';
import { apiClient, apiUrl, errorStatus, isAbortLike, routes } from '../../../../../lib/api';
import type { ScoreRender, ScoreRenderRequest } from '../../../../../types/api.generated';

/**
 * How long an edit waits before it is drawn: a bar typed is one request, not
 * one per key. The text first loaded is drawn at once.
 */
export const SCORE_RENDER_DEBOUNCE_MS = 400;

/** Why the server drew nothing: the text is past its limit, or the request failed. */
export type ScoreRenderFailure = 'tooLong' | 'failed';

interface Drawn {
    text: string;
    render: ScoreRender | null;
    failure: ScoreRenderFailure | null;
}

/**
 * The score as the server draws `text` (`POST music/score/render`,
 * yue2-music-backends-2026-10-29.md §6): its MusicXML and summary, or its
 * problems. The server holds the one reader of the dialect, so what is drawn
 * here is what the music engines are sent. A share's visitor asks under the
 * share. An answer for text that has changed since is dropped.
 */
export const useScoreRender = (text: string | null, shareToken?: string) => {
    const [drawn, setDrawn] = useState<Drawn | null>(null);
    const drawnOnce = useRef(false);

    useEffect(() => {
        if (text === null) return undefined;
        const controller = new AbortController();
        const send = () => {
            const body: ScoreRenderRequest = { abc: text };
            apiClient
                .post<ScoreRender>(apiUrl(routes.musicScoreRender, { share: shareToken }), body, { signal: controller.signal })
                .then(({ data }) => {
                    drawnOnce.current = true;
                    setDrawn({ text, render: data, failure: null });
                })
                .catch((error: unknown) => {
                    if (controller.signal.aborted || isAbortLike(error)) return;
                    drawnOnce.current = true;
                    // The last score drawn stays: a failed request says nothing of the text.
                    setDrawn((previous) => ({
                        text,
                        render: previous?.render ?? null,
                        failure: errorStatus(error) === 413 ? 'tooLong' : 'failed',
                    }));
                });
        };
        const timer = window.setTimeout(send, drawnOnce.current ? SCORE_RENDER_DEBOUNCE_MS : 0);
        return () => {
            window.clearTimeout(timer);
            controller.abort();
        };
    }, [text, shareToken]);

    return {
        render: drawn?.render ?? null,
        failure: drawn?.failure ?? null,
        /** The text on screen has not been drawn yet. */
        pending: text !== null && drawn?.text !== text,
    };
};
