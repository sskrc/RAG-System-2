import type { PeopleDropTarget } from '../peopleTypes';

/** Where a person drag started. */
export interface PersonDragSource {
  personId: number;
  /** The open folder the person was dragged out of. */
  sourceGroupId: number | null;
  /** The unnamed cluster that is being dragged as a person. */
  sourceClusterId: number | null;
}

export interface DropBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

const DROP_SELECTOR = '[data-people-drop-kind][data-people-drop-id]';

/** The tile under an element, read from its `data-people-drop-*` attributes. */
export const dropTargetFromElement = (element: Element | null): PeopleDropTarget | null => {
  const dropElement = element?.closest<HTMLElement>(DROP_SELECTOR);
  const kind = dropElement?.dataset.peopleDropKind;
  const id = Number(dropElement?.dataset.peopleDropId);
  if (!Number.isInteger(id)) return null;
  if (kind === 'person' || kind === 'cluster' || kind === 'group') return { kind, id };
  return null;
};

/**
 * A person dragged out of a folder only goes into another folder, and nothing
 * drops onto itself.
 */
export const canUseDropTarget = (
  source: PersonDragSource,
  target: PeopleDropTarget | null,
): target is PeopleDropTarget => {
  if (!target) return false;
  if (source.sourceGroupId != null && target.kind !== 'group') return false;
  if (target.kind === 'person' && source.sourceClusterId == null && target.id === source.personId) {
    return false;
  }
  if (target.kind === 'cluster' && target.id === source.sourceClusterId) return false;
  return true;
};

/**
 * The part of the screen the dragged tile covers: its size, clamped to
 * 64–96 px at 78%, centred on the pointer.
 */
export const dragFootprint = (
  pointerX: number,
  pointerY: number,
  sourceWidth: number,
  sourceHeight: number,
): DropBox => {
  const width = Math.min(96, Math.max(64, sourceWidth * 0.78));
  const height = Math.min(96, Math.max(64, sourceHeight * 0.78));
  return {
    left: pointerX - width / 2,
    right: pointerX + width / 2,
    top: pointerY - height / 2,
    bottom: pointerY + height / 2,
  };
};

const area = (box: DropBox) => (box.right - box.left) * (box.bottom - box.top);

/**
 * Root-level tiles behave like phone home-screen icons: overlapping the
 * dragged tile with another tile is enough even when the pointer itself
 * finishes just outside the target's bounds. The target is the candidate
 * covered the most, measured against the smaller of the two areas, and at
 * least 28% of it.
 */
export const bestOverlapTarget = (
  footprint: DropBox,
  candidates: readonly { target: PeopleDropTarget; bounds: DropBox }[],
): PeopleDropTarget | null => {
  const footprintArea = area(footprint);
  let best: PeopleDropTarget | null = null;
  let bestRatio = 0;
  for (const { target, bounds } of candidates) {
    const overlapWidth = Math.max(0, Math.min(footprint.right, bounds.right) - Math.max(footprint.left, bounds.left));
    const overlapHeight = Math.max(0, Math.min(footprint.bottom, bounds.bottom) - Math.max(footprint.top, bounds.top));
    const ratio = (overlapWidth * overlapHeight) / Math.min(footprintArea, area(bounds));
    if (ratio >= 0.28 && ratio > bestRatio) {
      best = target;
      bestRatio = ratio;
    }
  }
  return best;
};

/**
 * The tile a drag would drop on: the one under the pointer, else (at the
 * root, not out of a folder) the one the dragged tile overlaps the most.
 */
export const resolveDropTarget = (
  source: PersonDragSource,
  sourceElement: Element,
  clientX: number,
  clientY: number,
): PeopleDropTarget | null => {
  for (const element of document.elementsFromPoint(clientX, clientY)) {
    const target = dropTargetFromElement(element);
    if (canUseDropTarget(source, target)) return target;
  }
  if (source.sourceGroupId != null) return null;
  const sourceBounds = sourceElement.getBoundingClientRect();
  const candidates = Array.from(document.querySelectorAll<HTMLElement>(DROP_SELECTOR)).flatMap((element) => {
    const target = dropTargetFromElement(element);
    return canUseDropTarget(source, target) ? [{ target, bounds: element.getBoundingClientRect() }] : [];
  });
  return bestOverlapTarget(
    dragFootprint(clientX, clientY, sourceBounds.width, sourceBounds.height),
    candidates,
  );
};
