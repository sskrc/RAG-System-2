import { useCallback, useEffect, useState } from 'react';
import { isAbortLike } from '../../../lib/api';
import type { PhotoAsset, PhotoListPage } from '../photoShared';

/**
 * One photo list the server pages by `next_offset` / `has_more`: the
 * timeline and the search results, a person's or a face cluster's photos, an
 * album.
 *
 * Each of those had its own copy of "first page, then more on scroll", and
 * each copy got a different part wrong (PA-238, PA-240, PA-277, PA-281,
 * PA-239): a person's photos stopped at the first 300; a page that came back
 * empty stopped the list for good; a slow answer for the previous person or
 * album was written over the current one; a removed photo shifted the next
 * page by one; a live-update reload cut a scrolled list back to one page.
 * The list logic lives here once, in a class with no React in it so the
 * tests can drive it directly, behind a thin hook.
 *
 * - **Generations.** Opening another key or reloading starts a new
 *   generation and aborts the request in flight; a response from an older
 *   generation is dropped whatever order the answers arrive in.
 * - **`next_offset`, not the count.** The server filters by ACL after the SQL
 *   query, so a page can hold fewer rows than asked for, or none, while
 *   `has_more` is still true. The next page starts at `next_offset`.
 * - **Empty pages are followed**, up to `maxEmptyPages` per call, so a page
 *   that the filter emptied does not read as the end (PA-240). `requestCount`
 *   moves on every call so a scroll sentinel that is still in view asks again
 *   after a call that added nothing.
 * - **Reload keeps what is loaded.** `reload({ keepLoaded: true })` reads
 *   from the top until it has as many as are loaded now and replaces the list
 *   once, so the rows (and the scroll position) stay put (PA-239).
 */

export interface PagedPhotoPage<T, M> extends PhotoListPage<T> {
  /** Whatever else the first page of a load carries (the album, the people a search resolved). */
  meta?: M;
}

export type PagedPhotoFetcher<T, M> = (offset: number, signal: AbortSignal) => Promise<PagedPhotoPage<T, M>>;

export interface PagedPhotoState<T, M> {
  items: T[];
  hasMore: boolean;
  /** A load that replaces the list (another key, or a reload that is not silent) is open. */
  loading: boolean;
  loadingMore: boolean;
  /**
   * Requests answered so far. An infinite-scroll sentinel re-observes when it
   * changes: after a page that added nothing, `items.length` is the same and
   * an observer keyed on it never fires again (PA-240).
   */
  requestCount: number;
  /** `meta` of the first page of the latest load. */
  meta: M | null;
}

export type PagedPhotoPhase = 'open' | 'more' | 'reload';

export interface PagedPhotoReloadOptions {
  /** Read as many as are loaded now (at least one page), not just the first page. */
  keepLoaded?: boolean;
  /** Leave `loading` alone: the list stays as it is until the answer replaces it. */
  silent?: boolean;
}

export interface PagedPhotoListOptions<T, M> {
  fetchPage: PagedPhotoFetcher<T, M>;
  /** The `limit` the fetcher asks for; a keep-loaded reload reads `ceil(loaded / pageSize)` pages. */
  pageSize: number;
  /** Put a batch after what is loaded. The batch is already de-duplicated by id. Default: append. */
  merge?: (loaded: T[], batch: T[]) => T[];
  onChange: (state: PagedPhotoState<T, M>) => void;
  /** A load (not `loadMore`) is starting. */
  onStart?: () => void;
  /** Not called for a request that was cancelled or went stale. */
  onError?: (error: unknown, phase: PagedPhotoPhase) => void;
  /** Pages one call reads past the ones it needs while they come back empty. */
  maxEmptyPages?: number;
}

const DEFAULT_MAX_EMPTY_PAGES = 5;

const emptyPagedPhotoState = <T, M>(): PagedPhotoState<T, M> => ({
  items: [],
  hasMore: false,
  loading: false,
  loadingMore: false,
  requestCount: 0,
  meta: null,
});

/** The `assets` page of `POST …/search`, `POST …/assets` and `GET …/albums/:id`. */
export const photoAssetsPage = (data: unknown, offset: number): PhotoListPage<PhotoAsset> => {
  const body = (data ?? {}) as Record<string, unknown>;
  const items = Array.isArray(body.assets) ? (body.assets as PhotoAsset[]) : [];
  const nextOffset = Number(body.next_offset);
  return {
    items,
    nextOffset: Number.isFinite(nextOffset) ? nextOffset : offset + items.length,
    hasMore: body.has_more === true,
  };
};

interface Collected<T, M> {
  items: T[];
  hasMore: boolean;
  offset: number;
  meta: M | undefined;
  pages: number;
}

export class PagedPhotoList<T extends { id: number }, M = undefined> {
  private state: PagedPhotoState<T, M> = emptyPagedPhotoState<T, M>();
  private key: string | null = null;
  /** The loaded list is not `key`'s any more (a failed open, a reload while hidden): open it again. */
  private stale = false;
  /** The key the loaded rows answer, which is not `key` until its first page came back. */
  private loadedKey: string | null = null;
  private generation = 0;
  private nextOffset = 0;
  private abort: AbortController | null = null;
  private busy: 'replace' | 'more' | null = null;
  private options: PagedPhotoListOptions<T, M>;

  constructor(options: PagedPhotoListOptions<T, M>) {
    this.options = options;
  }

  /** Swap the callbacks (they close over the caller's current filters); the list keeps its state. */
  configure = (callbacks: Pick<PagedPhotoListOptions<T, M>, 'fetchPage' | 'merge' | 'onStart' | 'onError'>) => {
    this.options = { ...this.options, ...callbacks };
  };

  get snapshot(): PagedPhotoState<T, M> {
    return this.state;
  }

  /** Show `key`'s list; `null` shows nothing. The key already shown is not read again. */
  open = (key: string | null, { clear = false }: { clear?: boolean } = {}) => {
    if (key === this.key && !this.stale) return;
    const sameKey = key === this.key;
    this.key = key;
    this.stale = false;
    this.cancel();
    this.nextOffset = 0;
    if (key === null) {
      this.loadedKey = null;
      this.set({ items: [], hasMore: false, loading: false, loadingMore: false, meta: null });
      return;
    }
    // The same list, changed while it was hidden: read back as many rows as are on screen and swap
    // them in once. Reading only the first page cut a scrolled list short (PA-239).
    if (sameKey && this.loadedKey === key) {
      void this.replace('open', Math.max(1, this.state.items.length), true);
      return;
    }
    // Whether another key's rows may stay on screen until this one answers:
    // yes while a search is being typed, no when they are another person's.
    if (clear && !sameKey) this.set({ items: [], hasMore: false, meta: null });
    void this.replace('open', 1, false);
  };

  /** Read the open list again from the top. */
  reload = ({ keepLoaded = false, silent = false }: PagedPhotoReloadOptions = {}) => {
    if (this.key === null) return;
    this.cancel();
    const target = keepLoaded ? Math.max(1, this.state.items.length) : 1;
    void this.replace('reload', target, silent);
  };

  /** The next `open` of the same key reads it again (it changed while nobody was looking). */
  invalidate = () => {
    this.cancel();
    this.stale = true;
    if (this.state.loading || this.state.loadingMore) this.set({ loading: false, loadingMore: false });
  };

  loadMore = () => {
    if (this.key === null || this.busy !== null || !this.state.hasMore) return;
    const generation = this.generation;
    const controller = new AbortController();
    this.abort = controller;
    this.busy = 'more';
    this.set({ loadingMore: true });
    void (async () => {
      try {
        const result = await this.collect(generation, controller.signal, this.nextOffset, 1);
        if (!result) return;
        this.nextOffset = result.offset;
        this.set({
          items: this.merge(this.state.items, result.items),
          hasMore: result.hasMore,
          loadingMore: false,
          requestCount: this.state.requestCount + result.pages,
        });
      } catch (error: unknown) {
        if (generation !== this.generation) return;
        // No requestCount bump: a sentinel still in view would ask again at
        // once and turn one failure into a loop. Scrolling asks again.
        this.set({ loadingMore: false });
        if (!isAbortLike(error)) this.options.onError?.(error, 'more');
      } finally {
        if (generation === this.generation) this.settle();
      }
    })();
  };

  /** Patch the loaded rows in place (a live update, a removal). */
  setItems = (update: T[] | ((items: T[]) => T[])) => {
    const items = typeof update === 'function' ? update(this.state.items) : update;
    if (items !== this.state.items) this.set({ items });
  };

  setMeta = (update: M | null | ((meta: M | null) => M | null)) => {
    const meta = typeof update === 'function' ? (update as (meta: M | null) => M | null)(this.state.meta) : update;
    if (meta !== this.state.meta) this.set({ meta });
  };

  /**
   * Rows before `next_offset` were removed on the server (`delta` < 0), so
   * the next page starts that much earlier; otherwise it skips as many rows
   * as were removed (PA-281). A page in flight was asked for at the old
   * offset, so it is dropped (the sentinel or the button asks again).
   */
  shiftNextOffset = (delta: number) => {
    // A load from the top reads the list as it is now; nothing to correct.
    if (this.busy === 'replace') return;
    if (this.busy === 'more') {
      this.cancel();
      this.set({ loadingMore: false });
    }
    this.nextOffset = Math.max(0, this.nextOffset + delta);
  };

  /** Drop what is in flight; the next open of the same key reads it again. */
  dispose = () => {
    this.cancel();
    this.stale = true;
  };

  private cancel() {
    this.generation += 1;
    this.abort?.abort();
    this.abort = null;
    this.busy = null;
  }

  private settle() {
    this.abort = null;
    this.busy = null;
  }

  private async replace(phase: PagedPhotoPhase, target: number, silent: boolean) {
    const generation = this.generation;
    const controller = new AbortController();
    this.abort = controller;
    this.busy = 'replace';
    this.options.onStart?.();
    if (!silent) this.set({ loading: true, loadingMore: false });
    try {
      const result = await this.collect(generation, controller.signal, 0, target);
      if (!result) return;
      this.nextOffset = result.offset;
      this.loadedKey = this.key;
      this.set({
        items: this.merge([], result.items),
        hasMore: result.hasMore,
        meta: result.meta ?? null,
        loading: false,
        loadingMore: false,
        requestCount: this.state.requestCount + result.pages,
      });
    } catch (error: unknown) {
      if (generation !== this.generation) return;
      // What is on screen is not this key's answer; let the next open retry.
      if (phase === 'open') this.stale = true;
      this.set({ loading: false });
      if (!isAbortLike(error)) this.options.onError?.(error, phase);
    } finally {
      if (generation === this.generation) this.settle();
    }
  }

  /**
   * Read pages from `from` until `target` rows came back, the server has no
   * more, or the page budget is spent: the pages `target` needs plus
   * `maxEmptyPages` more. `null` when a newer generation took over.
   */
  private async collect(generation: number, signal: AbortSignal, from: number, target: number): Promise<Collected<T, M> | null> {
    const maxPages = Math.ceil(target / Math.max(1, this.options.pageSize))
      + (this.options.maxEmptyPages ?? DEFAULT_MAX_EMPTY_PAGES);
    const items: T[] = [];
    let offset = from;
    let hasMore = false;
    let meta: M | undefined;
    let pages = 0;
    while (pages < maxPages) {
      const page = await this.options.fetchPage(offset, signal);
      if (generation !== this.generation) return null;
      if (pages === 0) meta = page.meta;
      pages += 1;
      items.push(...page.items);
      // An offset that does not move would ask for the same page forever.
      const advanced = page.nextOffset > offset;
      hasMore = page.hasMore && advanced;
      if (advanced) offset = page.nextOffset;
      if (!hasMore || items.length >= target) break;
    }
    return { items, hasMore, offset, meta, pages };
  }

  private merge(loaded: T[], batch: T[]): T[] {
    const seen = new Set(loaded.map((item) => item.id));
    const fresh: T[] = [];
    for (const item of batch) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      fresh.push(item);
    }
    if (fresh.length === 0 && loaded.length > 0) return loaded;
    return this.options.merge ? this.options.merge(loaded, fresh) : [...loaded, ...fresh];
  }

  private set(patch: Partial<PagedPhotoState<T, M>>) {
    this.state = { ...this.state, ...patch };
    this.options.onChange(this.state);
  }
}

/** A reload for a change made elsewhere: keep the loaded rows and the scroll position (PA-239). */
export const LIVE_RELOAD: PagedPhotoReloadOptions = { keepLoaded: true, silent: true };

export interface UsePagedPhotoQueryOptions<T, M> {
  /** What is listed. A new key starts over; `null` lists nothing. */
  key: string | null;
  /** While false nothing is read, and what is loaded stays for when it comes back. */
  enabled?: boolean;
  fetchPage: PagedPhotoFetcher<T, M>;
  pageSize: number;
  merge?: (loaded: T[], batch: T[]) => T[];
  /** Empty the list as soon as the key changes, instead of when the new key answers. */
  clearOnKeyChange?: boolean;
  onStart?: () => void;
  onError?: (error: unknown, phase: PagedPhotoPhase) => void;
  maxEmptyPages?: number;
}

export interface PagedPhotoQuery<T, M> extends PagedPhotoState<T, M> {
  loadMore: () => void;
  /** While disabled this only marks the list to be read again when it is enabled. */
  reload: (options?: PagedPhotoReloadOptions) => void;
  setItems: (update: T[] | ((items: T[]) => T[])) => void;
  setMeta: (update: M | null | ((meta: M | null) => M | null)) => void;
  shiftNextOffset: (delta: number) => void;
}

export function usePagedPhotoQuery<T extends { id: number }, M = undefined>({
  key,
  enabled = true,
  fetchPage,
  pageSize,
  merge,
  clearOnKeyChange = false,
  onStart,
  onError,
  maxEmptyPages,
}: UsePagedPhotoQueryOptions<T, M>): PagedPhotoQuery<T, M> {
  // Loading from the first paint when there is something to load, so the
  // view does not flash its "no photos" state before the open effect runs.
  const [state, setState] = useState<PagedPhotoState<T, M>>(() => ({
    ...emptyPagedPhotoState<T, M>(),
    loading: enabled && key !== null,
  }));
  const [list] = useState(() => new PagedPhotoList<T, M>({
    pageSize,
    maxEmptyPages,
    fetchPage,
    merge,
    onStart,
    onError,
    onChange: setState,
  }));

  // The callbacks close over the caller's current filters. Declared before
  // the open effect, so an open in the same commit already reads this
  // render's fetcher.
  useEffect(() => {
    list.configure({ fetchPage, merge, onStart, onError });
  });

  useEffect(() => {
    if (!enabled) return;
    list.open(key, { clear: clearOnKeyChange });
  }, [clearOnKeyChange, enabled, key, list]);

  useEffect(() => () => list.dispose(), [list]);

  const reload = useCallback((options?: PagedPhotoReloadOptions) => {
    if (enabled) list.reload(options);
    else list.invalidate();
  }, [enabled, list]);

  return {
    ...state,
    loadMore: list.loadMore,
    reload,
    setItems: list.setItems,
    setMeta: list.setMeta,
    shiftNextOffset: list.shiftNextOffset,
  };
}
