import type React from 'react';
import { useRef } from 'react';
import useEventCallback from '@rag-system/ui-kit/hooks/useEventCallback';
import { below } from '@rag-system/ui-kit/theme/breakpoints';
import { isPreviewGestureIgnored } from './useInlineMediaPage';

const SWIPE_NAV_MEDIA_QUERY = below('COMPACT');

/**
 * A horizontal swipe on a phone steps to the previous or next file. Only a
 * clearly sideways swipe counts (wider than 48–96 px, scaled to the screen,
 * and well over its height), and not one that starts on a control or a
 * canvas that takes touches itself.
 */
export const useSwipeNavigation = ({ onPrev, onNext }: { onPrev: (() => void) | null; onNext: (() => void) | null }) => {
  const startRef = useRef<{ x: number; y: number } | null>(null);
  const swipeAllowed = () => typeof window !== 'undefined' && window.matchMedia(SWIPE_NAV_MEDIA_QUERY).matches;

  const onTouchStart = useEventCallback((e: React.TouchEvent<HTMLElement>) => {
    if (!swipeAllowed() || e.touches.length !== 1 || isPreviewGestureIgnored(e.target)) {
      startRef.current = null;
      return;
    }
    const touch = e.touches[0];
    startRef.current = { x: touch.clientX, y: touch.clientY };
  });

  const onTouchEnd = useEventCallback((e: React.TouchEvent<HTMLElement>) => {
    const start = startRef.current;
    startRef.current = null;
    if (!start || !swipeAllowed() || e.changedTouches.length !== 1) return;
    const touch = e.changedTouches[0];
    const deltaX = touch.clientX - start.x;
    const absX = Math.abs(deltaX);
    const absY = Math.abs(touch.clientY - start.y);
    const threshold = Math.min(96, Math.max(48, window.innerWidth * 0.14));
    if (absX < threshold || absX < absY * 1.35) return;
    if (deltaX < 0) onNext?.();
    else onPrev?.();
  });

  const cancel = useEventCallback(() => {
    startRef.current = null;
  });

  return { onTouchStart, onTouchEnd, onTouchCancel: cancel };
};
