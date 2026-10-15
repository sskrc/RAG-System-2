import type React from 'react';
import { useEffect, useRef } from 'react';
import useEventCallback from '../../hooks/useEventCallback';
import type { Message } from './chatTypes';

const NEAR_BOTTOM_PX = 96;

/**
 * Keep a scrolling list at its bottom as messages grow, unless the reader
 * scrolled away from it. An empty list, or a last message that has just
 * started streaming (a message sent, a running turn joined), follows the
 * bottom again. Returns the list's scroll handler.
 */
export const useStickToBottom = (scrollRef: React.RefObject<HTMLDivElement | null>, messages: Message[]) => {
    const stickRef = useRef(true);
    const lastStreamingRef = useRef(false);

    const onScroll = useEventCallback(() => {
        const element = scrollRef.current;
        if (element) stickRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_BOTTOM_PX;
    });

    useEffect(() => {
        const last = messages.length > 0 ? messages[messages.length - 1] : undefined;
        const streaming = Boolean(last?.isStreaming);
        if (messages.length === 0 || (streaming && !lastStreamingRef.current)) stickRef.current = true;
        lastStreamingRef.current = streaming;
        if (!stickRef.current) return undefined;
        const frame = window.requestAnimationFrame(() => {
            const element = scrollRef.current;
            if (element) element.scrollTop = element.scrollHeight;
        });
        return () => window.cancelAnimationFrame(frame);
    }, [messages, scrollRef]);

    return onScroll;
};
