import { useMemo } from 'react';
import { mergeCues, type TranslatedCue } from './translationCues';
import { useSubtitleTranslation } from './useSubtitleTranslation';

interface PlayerTranslationOptions {
    fileUuid: string;
    /** Goes up with each correction of the transcript, whose translation is made again. */
    wordsRevision?: number;
    /** A share's visitor has no translation: it spends the server's model. */
    shareToken?: string;
    /** The language chosen; `null` is the original. */
    lang: string | null;
    /** The caption over the frame is on. */
    captionOn: boolean;
    /** The transcript list is open: it shows all of the text, so all of it is translated. */
    listOpen: boolean;
    currentTime: number;
    /** The dub going, its language and the lines it speaks (`useDubbing`). */
    dubLang: string | null;
    dubLines: readonly TranslatedCue[];
}

/**
 * A video's translation as the player holds it, once for everything that
 * shows it (the caption over the frame and the transcript list). Asked only
 * while one of them is showing. While a dub in the same language is going, the
 * lines it speaks stand in for the subtitles' own: the dub is made to fit the
 * time and says things a little differently, and a caption that differs from
 * the voice is worse than one that matches it.
 */
export const usePlayerTranslation = ({ fileUuid, wordsRevision, shareToken, lang, captionOn, listOpen, currentTime, dubLang, dubLines }: PlayerTranslationOptions) => {
    const active = !shareToken && lang && (captionOn || listOpen) ? lang : null;
    const own = useSubtitleTranslation(fileUuid, active, currentTime, listOpen, wordsRevision);
    const cues = useMemo(
        () => (active && dubLang === active && dubLines.length > 0 ? mergeCues(own.cues, dubLines) : own.cues),
        [active, dubLang, dubLines, own.cues],
    );
    // What the transcript list is given: one object while nothing changes, so it is not made again at every tick of the clock.
    const list = useMemo(() => (active ? { cues, status: own.status } : undefined), [active, cues, own.status]);
    return { lang: active, cues, status: own.status, list };
};
