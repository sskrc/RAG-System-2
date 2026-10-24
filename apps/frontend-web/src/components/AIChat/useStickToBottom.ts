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
    const lastTopRef = useRef(0);
    const lastHeightRef = useRef(0);

    // Only the reader scrolling up lets go of the bottom. The list getting
    // shorter does not: rows off the newest six give up the height they were
    // drawn at (content-visibility), the browser clamps scrollTop to the new
    // end, and a scroll event after the stream has grown the list again saw a
    // smaller scrollTop and a bottom far away: a fast stream stopped being
    // followed about one run in three under load
    // (chat-history-light-2026-10-23.md).
    const onScroll = useEventCallback(() => {
        const element = scrollRef.current;
        if (!element) return;
        const top = element.scrollTop;
        const shrank = element.scrollHeight < lastHeightRef.current;
        if (element.scrollHeight - top - element.clientHeight < NEAR_BOTTOM_PX) stickRef.current = true;
        else if (top < lastTopRef.current && !shrank) stickRef.current = false;
        lastTopRef.current = top;
        lastHeightRef.current = element.scrollHeight;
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
