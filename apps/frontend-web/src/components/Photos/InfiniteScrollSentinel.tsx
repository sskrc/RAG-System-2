import React, { useEffect, useRef } from 'react';
import { Loader2 } from 'lucide-react';

/**
 * Fires `onVisible` when the bottom of the list scrolls into view.
 *
 * Split out of PhotoExplorer with the other leaf components: none of them
 * touch its state, and keeping them inline made the file 3,797 lines.
 */
const InfiniteScrollSentinel: React.FC<{
  active: boolean;
  loading: boolean;
  /**
   * The observer is made again whenever this changes. Pass the list's
   * request count (`usePagedPhotoQuery`'s `requestCount`), not its length: an
   * observer only reports a change of intersection, so after a page that
   * added nothing the sentinel is still in view, the length is the same, and
   * a length-keyed observer never asks again (PA-240).
   */
  observeKey: number;
  rootRef: React.RefObject<HTMLElement | null>;
  onLoadMore: () => void;
}> = ({ active, loading, observeKey, rootRef, onLoadMore }) => {
  const nodeRef = useRef<HTMLDivElement | null>(null);
  const onLoadMoreRef = useRef(onLoadMore);

  useEffect(() => {
    onLoadMoreRef.current = onLoadMore;
  }, [onLoadMore]);

  useEffect(() => {
    if (!active) return undefined;
    const node = nodeRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          onLoadMoreRef.current();
        }
      },
      // A new observer reports the current state at once, so a sentinel that
      // stays inside the margin after a request asks for the next page.
      { root: rootRef.current ?? null, rootMargin: '900px 0px', threshold: 0 },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [active, observeKey, rootRef]);

  if (!active && !loading) return null;

  return (
    <div
      ref={nodeRef}
      style={{
        minHeight: '1px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: loading ? 'var(--space-6) 0' : 0,
        color: 'var(--text-muted)',
      }}
    >
      {loading && <Loader2 size={18} className="animate-spin" />}
    </div>
  );
};

export default InfiniteScrollSentinel;
