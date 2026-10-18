import { useEffect, useRef, useState } from 'react';
import useEventCallback from '../../../hooks/useEventCallback';
import { continuePreviewText, type PreviewHead, type PreviewText } from '../utils/previewText';
import type { TextEditorChangeMeta } from './previewTypes';

type SaveHandler = () => Promise<boolean>;

interface UsePreviewTextOptions {
  /** The file (and share) on screen: everything below belongs to one of these. */
  contentKey: string;
  contentUrl: string;
  /** The file's head (`usePreviewHead`): the text goes on from it. */
  head: PreviewHead | null;
  /** The head could not be read: neither can the text. */
  headFailed: boolean;
  /** The preview shows the file in the text editor. */
  wantsText: boolean;
  /** The parent keeps the text (the explorer, to save it); otherwise the preview does. */
  editContent?: string;
  setEditContent?: (content: string) => void;
  /** The parent's save of that text: what `saveText` runs for the text editor. */
  onSave?: () => boolean | void | Promise<boolean | void>;
  /** Something else still loads (the archive's listing, the head): no baseline yet. */
  otherLoading: boolean;
}

interface EditSession {
  contentKey: string;
  localContent?: string;
  dirty: boolean;
  /** People in the collaborative session, this one included. */
  peers: number;
}

interface TextBaseline {
  contentKey: string;
  /** The text as last saved (or as loaded): unsaved means different from this. */
  saved: string | null;
  latest: string | undefined;
}

/**
 * The text of the file in the preview: read once, edited, saved.
 *
 * The text is read here and nowhere else: the explorer used to read it too,
 * in full, for every disk image and model it opened
 * (virtual-disk-preview-oom-2026-09-29.md). It goes on from the head the
 * overlay has read (`usePreviewHead`), only up to a cap (previewText.ts). A parent that
 * owns the content (the explorer, for saving) gets it through `setEditContent`
 * exactly as the editor's edits reach it.
 *
 * Saving goes one way: whatever is on screen and can save registers its
 * save (`registerSaveHandler`), and the save button, Ctrl+S and the
 * unsaved-changes dialog run that and nothing else. The text editor registers
 * `saveText` (the parent's save); a viewer that keeps its own document
 * registers its own. With nothing registered there is no save at all. Before,
 * a missing registration fell through to the parent's text save, which wrote
 * the text the preview had read (none, for an Office document or a diagram)
 * over the file (AR-81). Everything is kept per file: another file starts
 * unread and clean, without a reset.
 */
export const usePreviewText = ({
  contentKey,
  contentUrl,
  head,
  headFailed,
  wantsText,
  editContent,
  setEditContent,
  onSave,
  otherLoading,
}: UsePreviewTextOptions) => {
  // What the head read found for one file. It only counts while its key
  // matches, so switching files reads as "not loaded yet" without a reset.
  const [read, setRead] = useState<{ contentKey: string; result: PreviewText | { kind: 'error' } } | null>(null);
  const result = read?.contentKey === contentKey ? read.result : (wantsText && headFailed ? { kind: 'error' as const } : null);
  const pending = wantsText && !result;

  const [session, setSession] = useState<EditSession | null>(null);
  const current = session?.contentKey === contentKey ? session : null;
  const patchSession = (patch: Partial<Omit<EditSession, 'contentKey'>>) => setSession((prev) => ({
    ...(prev?.contentKey === contentKey ? prev : { contentKey, dirty: false, peers: 1 }),
    ...patch,
  }));
  const content = editContent !== undefined ? editContent : current?.localContent;

  const baselineRef = useRef<TextBaseline>({ contentKey: '', saved: null, latest: undefined });
  const baseline = () => {
    if (baselineRef.current.contentKey !== contentKey) baselineRef.current = { contentKey, saved: null, latest: undefined };
    return baselineRef.current;
  };
  // State, not a ref: the save button shows once something registered.
  const [saver, setSaver] = useState<{ contentKey: string; handler: SaveHandler } | null>(null);
  const currentSaver = saver?.contentKey === contentKey ? saver.handler : null;

  const putText = useEventCallback((text: string) => {
    if (setEditContent) setEditContent(text);
    else patchSession({ localContent: text });
  });

  const readKey = read?.contentKey;
  useEffect(() => {
    if (!wantsText || !head || readKey === contentKey) return;
    const controller = new AbortController();
    continuePreviewText(contentUrl, head, { signal: controller.signal })
      .catch((e: unknown): { kind: 'error' } | null => {
        if (controller.signal.aborted) return null;
        console.error('Failed to read the text:', e);
        return { kind: 'error' };
      })
      .then((loaded) => {
        if (!loaded || controller.signal.aborted) return;
        if (loaded.kind === 'text') putText(loaded.text);
        setRead({ contentKey, result: loaded });
      });
    return () => controller.abort();
  }, [contentKey, contentUrl, head, putText, readKey, wantsText]);

  // The text as it stands is the saved one until the user changes it.
  const loading = otherLoading || pending;
  const dirty = current?.dirty ?? false;
  useEffect(() => {
    const state = baseline();
    state.latest = content;
    if (content === undefined || loading || dirty) return;
    state.saved = content;
  });

  const setIsDirty = useEventCallback((next: boolean) => patchSession({ dirty: next }));
  const setPeerCount = useEventCallback((peers: number) => patchSession({ peers }));

  /**
   * Makes `handler` the save of the file on screen. Returns the undo, which
   * takes it back only while it is still the one registered: a viewer of the
   * previous file that unmounts late does not take the next file's save.
   */
  const registerSaveHandler = useEventCallback((handler: SaveHandler) => {
    const slot = { contentKey, handler };
    setSaver(slot);
    return () => setSaver((current) => (current === slot ? null : current));
  });

  const onEditorChange = useEventCallback((value: string, meta?: TextEditorChangeMeta) => {
    const state = baseline();
    state.latest = value;
    putText(value);
    if (typeof meta?.savedContent === 'string') state.saved = meta.savedContent;
    if (typeof meta?.isDirty === 'boolean') {
      setIsDirty(meta.isDirty);
      return;
    }
    if (meta?.source === 'initial' || meta?.source === 'reset') {
      state.saved = value;
      setIsDirty(false);
      return;
    }
    if (meta?.source === 'local' || meta?.source === 'remote') {
      setIsDirty(state.saved === null ? true : value !== state.saved);
    }
  });

  /**
   * Saves through what registered. Resolves whether it saved; the save clears
   * the unsaved state itself, since only it knows whether an edit came in
   * while it ran.
   */
  const save = useEventCallback(async (): Promise<boolean> => (currentSaver ? currentSaver() : false));

  /**
   * The text editor's save: the parent's, with the text it saved as the new
   * baseline. An edit made while it ran stays unsaved.
   */
  const saveText = useEventCallback(async (): Promise<boolean> => {
    if (!onSave) return false;
    const state = baseline();
    const contentBeingSaved = state.latest;
    if ((await onSave()) === false) return false;
    if (contentBeingSaved !== undefined) state.saved = contentBeingSaved;
    setIsDirty(contentBeingSaved !== undefined && state.latest !== undefined ? state.latest !== contentBeingSaved : false);
    return true;
  });

  const peers = current?.peers ?? 1;
  return {
    content,
    /** What the read found: the text (maybe cut, maybe not UTF-8), binary, or an error. */
    result,
    pending,
    onEditorChange,
    isDirty: dirty,
    setIsDirty,
    setPeerCount,
    registerSaveHandler,
    /** Something on screen can save. */
    canSave: currentSaver !== null,
    save,
    saveText,
    /** Leaving would lose an edit: dirty, and nobody else in the collaborative session holds it. */
    shouldWarn: dirty && peers <= 1,
  };
};
