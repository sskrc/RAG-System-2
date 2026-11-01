import { useCallback, useEffect, useRef, useState } from 'react';
import type React from 'react';
import { isImeComposing } from '@rag-system/ui-kit/utils/ime';

/** Long enough to cover the gap between keys of a word, short enough to feel live. */
const INPUT_DEBOUNCE_MS = 350;

export interface ImeAwareDebouncedInput {
  /** Spread these onto the `<input>`. */
  value: string;
  onChange: (event: React.ChangeEvent<HTMLInputElement>) => void;
  onCompositionStart: () => void;
  onCompositionEnd: (event: React.CompositionEvent<HTMLInputElement>) => void;
  onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void;
}

export interface ImeAwareDebouncedInputControls {
  input: ImeAwareDebouncedInput;
  /** Set the value and hand it on now (a picked suggestion, a reset), dropping any pending edit. */
  commitNow: (next: string) => void;
}

/**
 * A text input whose value reaches its owner only once the typing pauses,
 * and never in the middle of an IME composition.
 *
 * The photo search box handed every keystroke to the search, including the
 * unconverted kana of a composition, and each one was a fused search on the
 * server (PA-241). Here the input shows what is typed at once; the owner gets
 * it `delayMs` after the last change, after a composition ends (not while its
 * candidates are being cycled), or at once on an Enter that is not the one
 * confirming a conversion (`isImeComposing`).
 *
 * The owner's value still wins: when it changes to something this input did
 * not hand on (the filters were cleared, a suggestion was picked), the input
 * shows it and a pending edit is dropped.
 */
export function useImeAwareDebouncedInput(
  value: string,
  onCommit: (next: string) => void,
  delayMs = INPUT_DEBOUNCE_MS,
): ImeAwareDebouncedInputControls {
  const [draft, setDraft] = useState(value);
  // The owner's value as last seen, and the last value handed on, so its own
  // commit coming back is not mistaken for a reset (which would drop keys
  // typed since).
  const [seenValue, setSeenValue] = useState(value);
  const [committed, setCommitted] = useState(value);
  const [resets, setResets] = useState(0);
  if (seenValue !== value) {
    setSeenValue(value);
    if (value !== committed) {
      setDraft(value);
      setCommitted(value);
      setResets((count) => count + 1);
    }
  }

  const composingRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRef = useRef<string | null>(null);
  const commitRef = useRef(onCommit);
  useEffect(() => {
    commitRef.current = onCommit;
  });

  const cancel = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    pendingRef.current = null;
  }, []);

  const flush = useCallback(() => {
    const next = pendingRef.current;
    cancel();
    if (next === null) return;
    setCommitted(next);
    commitRef.current(next);
  }, [cancel]);

  const schedule = useCallback((next: string) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    pendingRef.current = next;
    timerRef.current = setTimeout(flush, delayMs);
  }, [delayMs, flush]);

  // The owner reset the value: whatever was typed before that is void.
  useEffect(() => {
    if (resets > 0) cancel();
  }, [cancel, resets]);

  // Leaving (another tab) hands on what was typed rather than losing it.
  useEffect(() => () => flush(), [flush]);

  const commitNow = useCallback((next: string) => {
    cancel();
    setDraft(next);
    setCommitted(next);
    commitRef.current(next);
  }, [cancel]);

  const onChange = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    const next = event.target.value;
    setDraft(next);
    // Mid-composition the text is not the user's yet; compositionend
    // schedules it. Some browsers send this input after compositionend with
    // isComposing false, which schedules the same text again (harmless).
    if (composingRef.current || (event.nativeEvent as InputEvent).isComposing) {
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = null;
      return;
    }
    schedule(next);
  }, [schedule]);

  const onCompositionStart = useCallback(() => {
    composingRef.current = true;
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
  }, []);

  const onCompositionEnd = useCallback((event: React.CompositionEvent<HTMLInputElement>) => {
    composingRef.current = false;
    const next = event.currentTarget.value;
    setDraft(next);
    schedule(next);
  }, [schedule]);

  const onKeyDown = useCallback((event: React.KeyboardEvent<HTMLInputElement>) => {
    // The Enter that confirms a conversion is not a request to search.
    if (event.key !== 'Enter' || isImeComposing(event)) return;
    flush();
  }, [flush]);

  return {
    input: { value: draft, onChange, onCompositionStart, onCompositionEnd, onKeyDown },
    commitNow,
  };
}
