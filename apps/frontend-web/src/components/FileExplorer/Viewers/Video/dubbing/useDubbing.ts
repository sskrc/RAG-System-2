import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useUserJobs } from '../../../../../contexts/UserJobsContext';
import { synthesizeSpeech } from '../../../../../lib/speech/speechApi';
import { streamTranslation } from '../../Common/subtitleTranslation/streamTranslation';
import { DubSession, type DubDeps, type DubState, type FilmElement } from './dubSession';
import { fetchInstrumental, startDub } from './dubClient';

/**
 * A dub of the video being watched (chat-features-2026-10-22.md I4): the
 * one session of the file, what it is doing, and what starts and ends it.
 * What it fetches and plays is `DubSession`; this is its place in the page:
 * the jobs the page follows (the instrumental is one), the audio of the
 * browser, and the end of it all when the video goes away.
 */
export const useDubbing = (fileUuid: string, getFilm: () => FilmElement | null) => {
    const { track, cancel, jobs } = useUserJobs();
    // What the session reads of the page when it starts: the language and the voice.
    const choice = useRef({ lang: 'ja', voice: '' });
    const handles = useRef({ track, cancel });
    handles.current = { track, cancel };

    const session = useMemo(() => {
        const deps: DubDeps = {
            start: async () => {
                const job = await startDub(fileUuid);
                // Followed, and never downloaded as a finished job is.
                handles.current.track(job, { downloaded: true });
                return job;
            },
            cancelJob: (id) => void handles.current.cancel(id),
            fetchInstrumental,
            translate: (request, signal, onCues) => streamTranslation(fileUuid, choice.current.lang, request, signal, onCues, 'dub'),
            synthesize: (text, asked, signal) => synthesizeSpeech(text, choice.current.voice, asked, signal),
            createContext: () => new AudioContext(),
            wait: (milliseconds) => new Promise((resolve) => window.setTimeout(resolve, milliseconds)),
        };
        return new DubSession(deps, getFilm);
        // A session is of a file; the film element is read through `getFilm` when needed.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [fileUuid]);

    useEffect(() => () => session.stop(), [session]);

    // The server's word on the instrumental job reaches the session as the page hears it.
    const job = jobs.find((candidate) => candidate.id === session.getJobId());
    useEffect(() => {
        if (job) session.updateJob(job);
    }, [job, session]);

    const state: DubState = useSyncExternalStore(session.subscribe, session.getState);
    // The language of the dub going: what the player compares its subtitles' with.
    const [chosen, setChosen] = useState<string | null>(null);
    const start = useCallback(
        (lang: string, voice: string) => {
            choice.current = { lang, voice };
            setChosen(lang);
            void session.start();
        },
        [session],
    );
    const speaking = state.phase === 'on' || state.phase === 'waiting';
    return { state, lang: speaking ? chosen : null, start, stop: useCallback(() => session.stop(), [session]) };
};
