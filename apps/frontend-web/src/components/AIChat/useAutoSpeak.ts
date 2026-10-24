import { useEffect, useRef } from 'react';
import useEventCallback from '../../hooks/useEventCallback';
import { useSpeech } from '../../hooks/useSpeech';
import { speechPlayer } from '../../lib/speech/audioPlayer';
import { CHAT_OWNER_PREFIX, chatReadingOwner } from './chatMessages';
import type { Message } from './chatTypes';

const chatIsReading = (): boolean => Boolean(speechPlayer.getState().owner?.startsWith(CHAT_OWNER_PREFIX));

/**
 * Reads an answer aloud by itself when it is done and the user has the switch
 * on (chat-features-2026-10-22.md F). Only an answer that was seen coming is
 * read: opening a conversation reads nothing. While `suspended` (the spoken
 * conversation reads its own answers) nothing is read from here. A new answer, a conversation
 * left or the chat gone stops the reading of the chat that is still going.
 */
export const useAutoSpeak = (messages: readonly Message[], suspended = false): void => {
    const speech = useSpeech();
    const lastIndex = messages.length - 1;
    const last: Message | undefined = messages[lastIndex];
    const owner = last ? chatReadingOwner(last, lastIndex) : null;
    const streaming = last?.role === 'assistant' && Boolean(last.isStreaming);
    // The answer seen streaming, until it is done.
    const streamed = useRef<string | null>(null);

    const onAnswer = useEventCallback(() => {
        if (!last || owner === null || last.role !== 'assistant') return;
        if (streaming) {
            streamed.current = owner;
            if (chatIsReading()) speech.stop();
        } else if (streamed.current === owner) {
            streamed.current = null;
            if (!suspended && speech.autoRead && speech.available && last.content) speech.speak(owner, last.content);
        }
    });
    useEffect(() => onAnswer(), [owner, streaming, onAnswer]);

    // The conversation was left: what the chat is reading is no longer on screen.
    const reading = speech.state.owner;
    const stopIfGone = useEventCallback(() => {
        if (!reading?.startsWith(CHAT_OWNER_PREFIX)) return;
        if (!messages.some((message, index) => chatReadingOwner(message, index) === reading)) speech.stop();
    });
    useEffect(() => stopIfGone(), [messages, reading, stopIfGone]);

    // This chat is gone (the tab changed): its reading goes with it.
    useEffect(() => () => {
        if (chatIsReading()) speechPlayer.stop();
    }, []);
};
