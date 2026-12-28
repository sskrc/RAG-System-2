import { useEffect, useRef, useState } from 'react';
import { isApiError } from '../../../../../lib/api/errors';
import { streamTranslation } from './streamTranslation';
import { mergeCues, planRequest, type TranslatedCue, type TranslationRequest } from './translationCues';

/** How long a failure is left alone before the same request is tried again. */
export const RETRY_AFTER_MS = 15_000;

/** `no-model`: the server has no model to translate with (the chat's row is not on this machine and none is assigned). */
export type TranslationStatus = 'idle' | 'working' | 'failed' | 'no-model';

/**
 * The translated cues of a video's subtitles while it plays
 * (chat-features-2026-10-22.md I2): off while `lang` is `null`; otherwise
 * asks the server for the cues at the playhead and a little ahead, one
 * request at a time, so a rewind uses what is already here and a seek asks
 * where the playhead went. Nothing is stored. A failure stops asking for
 * [`RETRY_AFTER_MS`] (the model may be back by then) and until then says so.
 * With `whole` it goes on past the lookahead until all the cues are there (the
 * transcript list is open and shows all of them), and stops when it is off.
 * Another `revision` is other words of the same file (the transcript was
 * corrected): what was translated is of the old ones.
 */
export const useSubtitleTranslation = (fileUuid: string, lang: string | null, currentTime: number, whole = false, revision = 0) => {
    const key = `${fileUuid}|${lang ?? ''}|${revision}`;
    const [owner, setOwner] = useState(key);
    const [cues, setCues] = useState<TranslatedCue[]>([]);
    const [total, setTotal] = useState<number | null>(null);
    const [status, setStatus] = useState<TranslationStatus>('idle');
    const inFlight = useRef<AbortController | null>(null);
    const asked = useRef('');

    // A new file or language: what was known is of the old one.
    if (owner !== key) {
        setOwner(key);
        setCues([]);
        setTotal(null);
        setStatus('idle');
    }
    useEffect(
        () => () => {
            inFlight.current?.abort();
            inFlight.current = null;
            asked.current = '';
        },
        [key],
    );

    // A failure is not for good.
    useEffect(() => {
        if (status !== 'failed' && status !== 'no-model') return;
        const timer = setTimeout(() => {
            asked.current = '';
            setStatus('idle');
        }, RETRY_AFTER_MS);
        return () => clearTimeout(timer);
    }, [status, key]);

    // What is missing at the playhead, looked at on every render (it is a
    // few hundred cues at most) and acted on when it changes.
    const request = lang && fileUuid && owner === key && status !== 'failed' && status !== 'no-model' ? planRequest(cues, total, currentTime, whole) : null;
    const requestKey = request ? JSON.stringify(request) : '';

    useEffect(() => {
        if (!requestKey || !lang || inFlight.current) return;
        // The same request twice (one that brought nothing new, past the
        // end of the cues) is not asked again.
        if (asked.current === requestKey) return;
        asked.current = requestKey;
        const controller = new AbortController();
        inFlight.current = controller;
        setStatus('working');
        void (async () => {
            let failed = false;
            let noModel = false;
            try {
                failed = !(await streamTranslation(fileUuid, lang, JSON.parse(requestKey) as TranslationRequest, controller.signal, (more, size) => {
                    setTotal(size);
                    setCues((known) => mergeCues(known, more));
                }));
            } catch (error) {
                if (controller.signal.aborted) return;
                failed = true;
                noModel = isApiError(error) && error.code === 'unavailable';
                console.error('Failed to translate the subtitles:', error);
            } finally {
                if (inFlight.current === controller) inFlight.current = null;
            }
            if (!controller.signal.aborted) setStatus(failed ? (noModel ? 'no-model' : 'failed') : 'idle');
        })();
    }, [fileUuid, lang, requestKey, status]);

    return { cues: lang && owner === key ? cues : [], status: lang ? status : ('idle' as const) };
};
