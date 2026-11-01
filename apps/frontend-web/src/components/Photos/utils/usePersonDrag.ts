import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import useEventCallback from '@rag-system/ui-kit/hooks/useEventCallback';
import type { PeopleDropTarget, PeopleWorkspacePerson } from '../peopleTypes';
import { resolveDropTarget } from './peopleDropTarget';

/** What the drag ghost and the tiles show while a person is being dragged. */
export interface PersonDragVisual {
  person: PeopleWorkspacePerson;
  x: number;
  y: number;
  target: PeopleDropTarget | null;
  /** Dragged out of a folder and now outside its sheet: letting go takes the person out. */
  outsideFolder: boolean;
}

interface PersonDragSession {
  pointerId: number;
  pointerType: string;
  person: PeopleWorkspacePerson;
  sourceGroupId: number | null;
  sourceClusterId: number | null;
  element: HTMLElement;
  startX: number;
  startY: number;
  started: boolean;
  target: PeopleDropTarget | null;
  outsideFolder: boolean;
  activationTimer: number | null;
}

interface UsePersonDragOptions {
  /** Editing is allowed and nothing is loading or saving. */
  enabled: boolean;
  /** The open folder's sheet: a person dragged out of it is outside when the pointer leaves it. */
  folderSheetRef: React.RefObject<HTMLElement | null>;
  onDrop: (person: PeopleWorkspacePerson, sourceClusterId: number | null, target: PeopleDropTarget) => void;
  onDropOutsideFolder: (person: PeopleWorkspacePerson) => void;
}

const sourceOf = (session: PersonDragSession) => ({
  personId: session.person.id,
  sourceGroupId: session.sourceGroupId,
  sourceClusterId: session.sourceClusterId,
});

/**
 * Dragging a person (or an unnamed cluster) onto another tile or folder.
 *
 * A mouse drag starts after 7 px. A touch drag starts after a 260 ms press
 * and is called off if the finger moves more than 10 px first, so a swipe
 * still scrolls the page. The pointer is captured on the tile, so its key
 * must not change mid-drag. A click right after a drag is swallowed:
 * `clickSuppressed()` is true until the task after the pointer is released.
 */
export const usePersonDrag = ({
  enabled,
  folderSheetRef,
  onDrop,
  onDropOutsideFolder,
}: UsePersonDragOptions) => {
  const [dragVisual, setDragVisual] = useState<PersonDragVisual | null>(null);
  const sessionRef = useRef<PersonDragSession | null>(null);
  const suppressClickRef = useRef(false);

  const releaseClickAfterThisTask = () => {
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 0);
  };

  const cancelPointer = (pointerId: number) => {
    const session = sessionRef.current;
    if (!session || session.pointerId !== pointerId) return;
    if (session.activationTimer != null) window.clearTimeout(session.activationTimer);
    if (session.element.hasPointerCapture(pointerId)) session.element.releasePointerCapture(pointerId);
    sessionRef.current = null;
    setDragVisual(null);
    releaseClickAfterThisTask();
  };

  const start = useEventCallback((
    event: React.PointerEvent<HTMLElement>,
    person: PeopleWorkspacePerson,
    sourceGroupId: number | null,
    sourceClusterId: number | null = null,
  ) => {
    if (!enabled) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const session: PersonDragSession = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      person,
      sourceGroupId,
      sourceClusterId,
      element: event.currentTarget,
      startX: event.clientX,
      startY: event.clientY,
      started: false,
      target: null,
      outsideFolder: false,
      activationTimer: null,
    };
    sessionRef.current = session;
    if (event.pointerType === 'mouse') {
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    session.activationTimer = window.setTimeout(() => {
      if (sessionRef.current !== session) return;
      session.started = true;
      suppressClickRef.current = true;
      try {
        session.element.setPointerCapture(session.pointerId);
      } catch {
        sessionRef.current = null;
        suppressClickRef.current = false;
        return;
      }
      setDragVisual({ person: session.person, x: session.startX, y: session.startY, target: null, outsideFolder: false });
    }, 260);
  });

  const move = useEventCallback((event: React.PointerEvent<HTMLElement>) => {
    const session = sessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    const distance = Math.hypot(event.clientX - session.startX, event.clientY - session.startY);
    if (!session.started) {
      if (session.pointerType !== 'mouse') {
        if (distance > 10) cancelPointer(event.pointerId);
        return;
      }
      if (distance < 7) return;
      session.started = true;
      suppressClickRef.current = true;
    }
    event.preventDefault();
    session.target = resolveDropTarget(sourceOf(session), session.element, event.clientX, event.clientY);
    const folderBounds = session.sourceGroupId != null ? folderSheetRef.current?.getBoundingClientRect() : null;
    session.outsideFolder = Boolean(
      folderBounds
      && (
        event.clientX < folderBounds.left
        || event.clientX > folderBounds.right
        || event.clientY < folderBounds.top
        || event.clientY > folderBounds.bottom
      ),
    );
    setDragVisual({
      person: session.person,
      x: event.clientX,
      y: event.clientY,
      target: session.target,
      outsideFolder: session.outsideFolder,
    });
  });

  const cancel = useEventCallback((event: React.PointerEvent<HTMLElement>) => cancelPointer(event.pointerId));

  const finish = useEventCallback((event: React.PointerEvent<HTMLElement>) => {
    const session = sessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    const releaseTarget = session.started
      ? resolveDropTarget(sourceOf(session), session.element, event.clientX, event.clientY)
      : null;
    if (session.activationTimer != null) window.clearTimeout(session.activationTimer);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    sessionRef.current = null;
    setDragVisual(null);
    if (session.started) {
      event.preventDefault();
      if (releaseTarget) {
        onDrop(session.person, session.sourceClusterId, releaseTarget);
      } else if (session.sourceGroupId != null && session.outsideFolder) {
        onDropOutsideFolder(session.person);
      }
    }
    releaseClickAfterThisTask();
  });

  const clickSuppressed = useCallback(() => suppressClickRef.current, []);

  // A touch drag must not scroll the page under it. React registers
  // `touchmove` as passive, so the `preventDefault` the tiles used to call
  // there did nothing; this listener is not passive. It is there only while
  // a drag is showing, so a swipe that never became a drag still scrolls.
  const dragging = dragVisual !== null;
  useEffect(() => {
    if (!dragging) return undefined;
    const holdPage = (event: TouchEvent) => {
      if (event.cancelable) event.preventDefault();
    };
    document.addEventListener('touchmove', holdPage, { passive: false });
    return () => document.removeEventListener('touchmove', holdPage);
  }, [dragging]);

  return { dragVisual, start, move, cancel, finish, clickSuppressed };
};
