import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { useUser } from '../components/UserContext';
import { speechPlayer } from '../lib/speech/audioPlayer';
import type { PlayerState } from '../lib/speech/audioPlayer';
import { fetchSpeechEngine } from '../lib/speech/speechApi';
import { speechSettings } from '../lib/speech/speechSettings';
import { speechSegments } from '../lib/speech/speechText';
import type { SpeechEngine, Voice } from '../types/api.generated';

/** How long what the engine said of itself is trusted before it is asked again. */
const ENGINE_TTL_MS = 60_000;

let engineAsked: { at: number; answer: Promise<SpeechEngine | null> } | null = null;

/** The engine's answer, asked once for every reader of it in a minute; null when it cannot be asked. */
const askEngine = (): Promise<SpeechEngine | null> => {
    if (!engineAsked || Date.now() - engineAsked.at > ENGINE_TTL_MS) {
        engineAsked = { at: Date.now(), answer: fetchSpeechEngine().catch(() => null) };
    }
    return engineAsked.answer;
};

/** The voice to read with: the one chosen if the engine has it, else the first of the page's language. */
export const pickVoice = (voices: readonly Voice[], chosen: string | null, language: string): string | null => {
    if (chosen && voices.some((voice) => voice.id === chosen)) return chosen;
    const primary = language.toLowerCase().split('-')[0];
    return (voices.find((voice) => voice.lang === primary) ?? voices[0])?.id ?? null;
};

/**
 * Reading aloud, for the screens that offer it: whether there is an engine,
 * its voices, the choices kept (voice, reading each answer by itself), the one
 * player's state and what starts and stops a reading. `speak` takes Markdown
 * or plain text: what is not spoken (code, addresses, the marks Markdown
 * draws with) is left out, and the rest is read piece by piece.
 */
export const useSpeech = () => {
    const { i18n } = useTranslation();
    const { user } = useUser();
    const uid = user?.uid;
    const [engine, setEngine] = useState<SpeechEngine | null>(null);
    const settings = useSyncExternalStore(speechSettings.subscribe, () => speechSettings.get(uid));
    const state: PlayerState = useSyncExternalStore(speechPlayer.subscribe, speechPlayer.getState);

    useEffect(() => {
        let mounted = true;
        void askEngine().then((answer) => {
            if (mounted) setEngine(answer);
        });
        return () => {
            mounted = false;
        };
    }, []);

    const voices = engine?.voices ?? [];
    const voice = pickVoice(voices, settings.voice, i18n.language);
    const available = Boolean(engine?.available && voice);

    const speak = useCallback((owner: string, text: string) => {
        if (!voice) return;
        void speechPlayer.read({ owner, segments: speechSegments(text), voice, speed: 1 });
    }, [voice]);

    return {
        engine,
        available,
        voices,
        voice,
        setVoice: (id: string) => speechSettings.setVoice(uid, id),
        autoRead: settings.autoRead,
        setAutoRead: (on: boolean) => speechSettings.setAutoRead(uid, on),
        state,
        speak,
        stop: () => speechPlayer.stop(),
    };
};

export type Speech = ReturnType<typeof useSpeech>;
