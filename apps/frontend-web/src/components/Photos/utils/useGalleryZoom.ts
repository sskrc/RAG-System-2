import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import {
  GALLERY_WHEEL_ZOOM_SENSITIVITY,
  GALLERY_ZOOM_MAX,
  GALLERY_ZOOM_MIN,
  clamp,
} from '../photoGallery';
import { normalizeWheelDelta } from '../photoUiHistory';

/** 拡大の前後で指 (またはポインタ) の下に留めるタイル上の一点。 */
interface GalleryZoomAnchor {
  itemId: number;
  clientX: number;
  clientY: number;
  relativeX: number;
  relativeY: number;
}

export const DEFAULT_GALLERY_ZOOM = 0.65;

export interface UseGalleryZoomOptions {
  /** 拡大対象のスクロールコンテナ。タイルは `[data-photo-gallery-item]` を持つ。 */
  scrollRef: RefObject<HTMLElement | null>;
  /**
   * `scrollRef` が指す DOM ノードが差し替わることを知らせる値。人物詳細と
   * 通常ギャラリーは別の `<main>` を描くので、これが変わるとリスナーを貼り直す。
   */
  containerKey?: unknown;
  initialZoom?: number;
}

export interface UseGalleryZoomResult {
  /** `buildGalleryColumns` に渡す現在の倍率。 */
  zoom: number;
}

/**
 * 写真ギャラリーのピンチ / Shift+ホイール拡大。
 *
 * 1 クラスタとして切り出せるのは、3 つの状態 (倍率・その ref ミラー・次に
 * 補正するアンカー) が「拡大しても指の下のタイルを動かさない」という 1 つの
 * 不変条件のためだけに存在し、外からは倍率しか読まれないため。
 * DOM を触るのは `scrollRef` 経由だけで、写真の選択・絞り込み・読み込みには
 * 一切触れない。
 *
 * ホイールは `window` の capture 段階で拾う: コンテナに直接貼ると、間に挟まる
 * 要素が先にスクロールしてしまい `preventDefault` が間に合わない。
 */
export const useGalleryZoom = ({
  scrollRef,
  containerKey,
  initialZoom = DEFAULT_GALLERY_ZOOM,
}: UseGalleryZoomOptions): UseGalleryZoomResult => {
  const [zoom, setZoom] = useState(initialZoom);
  // ハンドラは再生成せずに最新の倍率を読む必要があるので ref に写す。
  const zoomRef = useRef(zoom);
  const pendingAnchorRef = useRef<GalleryZoomAnchor | null>(null);

  useEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);

  useLayoutEffect(() => {
    const container = scrollRef.current;
    const anchor = pendingAnchorRef.current;
    if (!container || !anchor) return;

    const tile = container.querySelector<HTMLElement>(`[data-photo-gallery-item="${anchor.itemId}"]`);
    if (!tile) {
      pendingAnchorRef.current = null;
      return;
    }

    const rect = tile.getBoundingClientRect();
    const desiredLeft = anchor.clientX - (anchor.relativeX * rect.width);
    const desiredTop = anchor.clientY - (anchor.relativeY * rect.height);
    const maxScrollLeft = Math.max(0, container.scrollWidth - container.clientWidth);
    const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);

    const nextScrollLeft = clamp(container.scrollLeft + (rect.left - desiredLeft), 0, maxScrollLeft);
    const nextScrollTop = clamp(container.scrollTop + (rect.top - desiredTop), 0, maxScrollTop);

    if (Math.abs(nextScrollLeft - container.scrollLeft) > 0.5) {
      container.scrollLeft = nextScrollLeft;
    }
    if (Math.abs(nextScrollTop - container.scrollTop) > 0.5) {
      container.scrollTop = nextScrollTop;
    }

    pendingAnchorRef.current = null;
  }, [scrollRef, zoom]);

  const isInteractiveTarget = useCallback((target: EventTarget | null) => {
    if (!(target instanceof Element)) return false;
    // Photo tiles and people cards are the zoomable surface itself, even though
    // they behave as buttons. Controls layered on top of tiles (e.g. the
    // preview-retry button) stay interactive.
    return Boolean(
      target.closest(
        'input, textarea, select, a, [contenteditable="true"], button:not([data-photo-gallery-item]), [role="button"]:not([data-photo-gallery-item])',
      ),
    );
  }, []);

  const buildAnchor = useCallback((clientX: number, clientY: number): GalleryZoomAnchor | null => {
    const container = scrollRef.current;
    if (!container || typeof document === 'undefined') return null;

    const hit = document.elementsFromPoint(clientX, clientY).find((element): element is HTMLElement => (
      element instanceof HTMLElement && Boolean(element.closest('[data-photo-gallery-item]'))
    ));
    let tile = (hit?.closest('[data-photo-gallery-item]') as HTMLElement | null) ?? null;

    if (!tile) {
      const containerRect = container.getBoundingClientRect();
      let closestDistance = Number.POSITIVE_INFINITY;
      for (const candidate of Array.from(container.querySelectorAll<HTMLElement>('[data-photo-gallery-item]'))) {
        const rect = candidate.getBoundingClientRect();
        if (
          rect.right < containerRect.left - 24 ||
          rect.left > containerRect.right + 24 ||
          rect.bottom < containerRect.top - 24 ||
          rect.top > containerRect.bottom + 24
        ) {
          continue;
        }

        const candidateX = rect.left + (rect.width / 2);
        const candidateY = rect.top + (rect.height / 2);
        const distance = ((candidateX - clientX) ** 2) + ((candidateY - clientY) ** 2);
        if (distance < closestDistance) {
          closestDistance = distance;
          tile = candidate;
        }
      }
    }

    if (!tile || !container.contains(tile)) return null;

    const itemId = Number(tile.dataset.photoGalleryItem);
    if (!Number.isFinite(itemId)) return null;

    const rect = tile.getBoundingClientRect();
    return {
      itemId,
      clientX,
      clientY,
      relativeX: rect.width > 0 ? clamp((clientX - rect.left) / rect.width, 0, 1) : 0.5,
      relativeY: rect.height > 0 ? clamp((clientY - rect.top) / rect.height, 0, 1) : 0.5,
    };
  }, [scrollRef]);

  const queueZoom = useCallback((targetZoom: number, anchor: GalleryZoomAnchor | null) => {
    const nextZoom = clamp(targetZoom, GALLERY_ZOOM_MIN, GALLERY_ZOOM_MAX);
    const currentZoom = zoomRef.current;
    if (Math.abs(nextZoom - currentZoom) < 0.0001) {
      return false;
    }

    zoomRef.current = nextZoom;
    if (anchor) {
      pendingAnchorRef.current = anchor;
    }
    setZoom(nextZoom);
    return true;
  }, []);

  const handleWheel = useCallback((event: WheelEvent) => {
    if (!event.shiftKey && !event.ctrlKey && !event.metaKey) return;

    event.preventDefault();
    if (isInteractiveTarget(event.target)) return;

    const anchor = buildAnchor(event.clientX, event.clientY);
    const normalizedDelta = normalizeWheelDelta(event);
    if (!Number.isFinite(normalizedDelta) || normalizedDelta === 0) return;

    const factor = Math.exp(-normalizedDelta * GALLERY_WHEEL_ZOOM_SENSITIVITY);
    queueZoom(zoomRef.current * factor, anchor);
  }, [buildAnchor, isInteractiveTarget, queueZoom]);

  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return undefined;

    let pinchActive = false;
    let pinchStartDistance = 0;
    let pinchStartZoom = zoomRef.current;

    const handleTouchStart = (event: TouchEvent) => {
      if (isInteractiveTarget(event.target)) return;
      if (event.touches.length < 2) return;

      const [firstTouch, secondTouch] = Array.from(event.touches).slice(0, 2);
      const distance = Math.hypot(
        secondTouch.clientX - firstTouch.clientX,
        secondTouch.clientY - firstTouch.clientY,
      );
      if (distance <= 0) return;

      pinchActive = true;
      pinchStartDistance = distance;
      pinchStartZoom = zoomRef.current;
      const centerX = (firstTouch.clientX + secondTouch.clientX) / 2;
      const centerY = (firstTouch.clientY + secondTouch.clientY) / 2;
      const anchor = buildAnchor(centerX, centerY);
      if (anchor) {
        pendingAnchorRef.current = anchor;
      }
      event.preventDefault();
    };

    const handleTouchMove = (event: TouchEvent) => {
      if (!pinchActive) return;
      if (event.touches.length < 2) {
        pinchActive = false;
        return;
      }

      const [firstTouch, secondTouch] = Array.from(event.touches).slice(0, 2);
      const distance = Math.hypot(
        secondTouch.clientX - firstTouch.clientX,
        secondTouch.clientY - firstTouch.clientY,
      );
      if (distance <= 0) return;

      event.preventDefault();
      const centerX = (firstTouch.clientX + secondTouch.clientX) / 2;
      const centerY = (firstTouch.clientY + secondTouch.clientY) / 2;
      const anchor = buildAnchor(centerX, centerY);
      queueZoom(pinchStartZoom * (distance / pinchStartDistance), anchor);
    };

    const handleTouchEnd = (event: TouchEvent) => {
      if (event.touches.length < 2) {
        pinchActive = false;
      }
    };

    const handleWindowWheel = (event: WheelEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (!container.contains(target)) return;
      handleWheel(event);
    };

    window.addEventListener('wheel', handleWindowWheel, { passive: false, capture: true });
    container.addEventListener('touchstart', handleTouchStart, { passive: false });
    container.addEventListener('touchmove', handleTouchMove, { passive: false });
    container.addEventListener('touchend', handleTouchEnd);
    container.addEventListener('touchcancel', handleTouchEnd);

    return () => {
      window.removeEventListener('wheel', handleWindowWheel, true);
      container.removeEventListener('touchstart', handleTouchStart);
      container.removeEventListener('touchmove', handleTouchMove);
      container.removeEventListener('touchend', handleTouchEnd);
      container.removeEventListener('touchcancel', handleTouchEnd);
    };
  }, [buildAnchor, containerKey, handleWheel, isInteractiveTarget, queueZoom, scrollRef]);

  return { zoom };
};

export default useGalleryZoom;
