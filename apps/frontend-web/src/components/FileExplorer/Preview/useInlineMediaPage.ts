import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import useEventCallback from '@rag-system/ui-kit/hooks/useEventCallback';

type Section = 'media' | 'info';

/** Elements that keep their own pointer: a drag starting on one does not scroll the page. */
const PREVIEW_GESTURE_IGNORED_SELECTOR = [
  'input',
  'textarea',
  'select',
  'button',
  'a',
  'iframe',
  'canvas',
  'audio',
  '[contenteditable="true"]',
  '[role="button"]',
  '.monaco-editor',
  '.no-preview-swipe',
].join(',');

export const isPreviewGestureIgnored = (target: EventTarget | null) => (
  target instanceof Element && Boolean(target.closest(PREVIEW_GESTURE_IGNORED_SELECTOR))
);

/**
 * A ref callback that holds the newest element it was given. Navigating to
 * another file mounts the next card while the last one slides out; when the
 * old card finally unmounts, a plain ref object was set to null under the new
 * card, and the page stopped scrolling to its sections. The cleanup only lets
 * go of its own element.
 */
const useLatestElement = <T extends HTMLElement>() => {
  const ref = useRef<T | null>(null);
  const bind = useCallback((element: T | null) => {
    ref.current = element;
    return () => {
      if (ref.current === element) ref.current = null;
    };
  }, []);
  return [ref, bind] as const;
};

/**
 * The page a photo or video opens on: the picture above, its information
 * below, scrolled between by the `i` key, the header button, the wheel, a
 * mouse drag on the page, or a touch swipe. Which of the two is showing is
 * kept per file, so the next file starts on the picture.
 */
export const useInlineMediaPage = (enabled: boolean, fileKey: string) => {
  const [settled, setSettled] = useState<{ fileKey: string; section: Section } | null>(null);
  const section: Section = settled?.fileKey === fileKey ? settled.section : 'media';
  // What a toggle flips from: the scroll position decides it before the
  // 90 ms settle has updated `section`.
  const liveSectionRef = useRef<{ fileKey: string; section: Section }>({ fileKey: '', section: 'media' });
  const settleTimerRef = useRef<number | null>(null);
  const dragRef = useRef<{ pointerId: number; startY: number; startScrollTop: number } | null>(null);
  const [scrollRef, bindScroll] = useLatestElement<HTMLDivElement>();
  const [mediaRef, bindMedia] = useLatestElement<HTMLElement>();
  const [infoRef, bindInfo] = useLatestElement<HTMLElement>();

  useEffect(() => () => {
    if (settleTimerRef.current !== null) window.clearTimeout(settleTimerRef.current);
  }, []);

  const liveSection = (): Section => (liveSectionRef.current.fileKey === fileKey ? liveSectionRef.current.section : 'media');
  const sectionAt = (container: HTMLDivElement): Section => (
    container.scrollTop >= container.clientHeight * 0.5 ? 'info' : 'media'
  );

  const scrollTo = (target: Section) => {
    const container = scrollRef.current;
    const element = target === 'info' ? infoRef.current : mediaRef.current;
    if (container && element) container.scrollTo({ top: element.offsetTop, behavior: 'smooth' });
  };

  const onScroll = useEventCallback(() => {
    if (!enabled) return;
    const container = scrollRef.current;
    if (!container) return;
    liveSectionRef.current = { fileKey, section: sectionAt(container) };
    if (settleTimerRef.current !== null) window.clearTimeout(settleTimerRef.current);
    const key = fileKey;
    settleTimerRef.current = window.setTimeout(() => {
      settleTimerRef.current = null;
      const now = scrollRef.current;
      if (!now) return;
      const next = sectionAt(now);
      liveSectionRef.current = { fileKey: key, section: next };
      setSettled((prev) => (prev?.fileKey === key && prev.section === next ? prev : { fileKey: key, section: next }));
    }, 90);
  });

  /** The `i` key and the header button. False when there is no page, so the key is not swallowed. */
  const toggle = useEventCallback((): boolean => {
    if (!enabled) return false;
    const next: Section = liveSection() === 'info' ? 'media' : 'info';
    liveSectionRef.current = { fileKey, section: next };
    setSettled({ fileKey, section: next });
    scrollTo(next);
    return true;
  });

  const onPointerDown = useEventCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse' || e.button !== 0 || isPreviewGestureIgnored(e.target)) return;
    const container = scrollRef.current;
    if (!container) return;
    dragRef.current = { pointerId: e.pointerId, startY: e.clientY, startScrollTop: container.scrollTop };
    e.currentTarget.setPointerCapture(e.pointerId);
    e.preventDefault();
  });

  const onPointerMove = useEventCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const container = scrollRef.current;
    if (container) container.scrollTop = drag.startScrollTop - (e.clientY - drag.startY);
  });

  const onPointerUp = useEventCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId === e.pointerId) dragRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  });

  const cancelDrag = useEventCallback(() => {
    dragRef.current = null;
  });

  return {
    section,
    toggle,
    /** Ref callbacks for the scrolling page and its two sections. */
    scrollPageRef: bindScroll,
    mediaSectionRef: bindMedia,
    infoSectionRef: bindInfo,
    pageHandlers: {
      onScroll,
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel: onPointerUp,
    },
    cancelDrag,
  };
};
