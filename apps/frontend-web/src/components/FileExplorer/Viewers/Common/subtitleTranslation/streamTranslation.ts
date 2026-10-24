import { apiFetch } from '../../../../../lib/api';
import { apiUrl, routes } from '../../../../../lib/api/routes';
import { lineSplitter, parseStreamLine, type TranslatedCue, type TranslationRequest } from './translationCues';

/** What a translation is for: a subtitle (the default) or a dub, whose lines are made to be spoken in the room each cue has. */
export type TranslationPurpose = 'subtitle' | 'dub';

/**
 * Reads one request's stream, handing each batch to `onCues`; `false` when
 * the server said it failed. The one place that asks for a translation
 * (the subtitles' hook and the dub's).
 */
export const streamTranslation = async (
    fileUuid: string,
    lang: string,
    request: TranslationRequest,
    signal: AbortSignal,
    onCues: (cues: TranslatedCue[], total: number) => void,
    purpose: TranslationPurpose = 'subtitle',
): Promise<boolean> => {
    const response = await apiFetch(apiUrl(routes.fileSubtitleTranslate, { uuid: fileUuid }), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        signal,
        body: JSON.stringify({ lang, ...request, ...(purpose === 'dub' ? { purpose } : {}) }),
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
