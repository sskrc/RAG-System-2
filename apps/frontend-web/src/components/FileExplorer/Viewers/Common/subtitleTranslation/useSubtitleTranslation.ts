import { useEffect, useRef, useState } from 'react';
import { apiFetch } from '../../../../../lib/api';
import { apiUrl, routes } from '../../../../../lib/api/routes';
import {
    lineSplitter,
    mergeCues,
    parseStreamLine,
    planRequest,
    type TranslatedCue,
    type TranslationRequest,
} from './translationCues';

export type TranslationStatus = 'idle' | 'working' | 'failed';

/** Reads one request's stream, handing each batch to `onCues`; `false` when the server said it failed. */
const readStream = async (
    fileUuid: string,
    lang: string,
    request: TranslationRequest,
    signal: AbortSignal,
    onCues: (cues: TranslatedCue[], total: number) => void,
): Promise<boolean> => {
    const response = await apiFetch(apiUrl(routes.fileSubtitleTranslate, { uuid: fileUuid }), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        signal,
        body: JSON.stringify({ lang, ...request }),
    });
    const reader = response.body?.getReader();
    if (!reader) return false;
    const decoder = new TextDecoder();
    const lines = lineSplitter();
    let ok = true;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        for (const line of lines.push(decoder.decode(value, { stream: true }))) {
            const parsed = parseStreamLine(line);
            if (parsed?.kind === 'cues') onCues(parsed.cues, parsed.total);
            else if (parsed?.kind === 'error') ok = false;
        }
    }
    return ok;
};

/**
 * The translated cues of a video's subtitles while it plays
 * (chat-features-2026-10-22.md I2): off while `lang` is `null`; otherwise
 * asks the server for the cues at the playhead and a little ahead, one
 * request at a time, so a rewind uses what is already here and a seek asks
 * where the playhead went. Nothing is stored. A failure stops asking until
 * the language or the file changes.
 */
export const useSubtitleTranslation = (fileUuid: string, lang: string | null, currentTime: number) => {
    const key = `${fileUuid}|${lang ?? ''}`;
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

    // What is missing at the playhead, looked at on every render (it is a
    // few hundred cues at most) and acted on when it changes.
    const request = lang && fileUuid && owner === key && status !== 'failed' ? planRequest(cues, total, currentTime) : null;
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
            try {
                failed = !(await readStream(fileUuid, lang, JSON.parse(requestKey) as TranslationRequest, controller.signal, (more, size) => {
                    setTotal(size);
                    setCues((known) => mergeCues(known, more));
                }));
            } catch (error) {
                if (controller.signal.aborted) return;
                failed = true;
                console.error('Failed to translate the subtitles:', error);
            } finally {
                if (inFlight.current === controller) inFlight.current = null;
            }
            if (!controller.signal.aborted) setStatus(failed ? 'failed' : 'idle');
        })();
    }, [fileUuid, lang, requestKey, status]);

    return { cues: lang && owner === key ? cues : [], status: lang ? status : ('idle' as const) };
};
