// Walk a parsed DXF's entities, expanding INSERT (block reference) entities
// into their block's entities, under an expansion budget.
//
// The renderer used to recurse into `block.entities.forEach(drawEntity)` on
// every INSERT with no limit of any kind, on every redraw (each pan and zoom
// step). A block that inserts itself only overflows the stack, but blocks
// that each insert the next one twice, a few dozen levels deep, are 2^n draws
// from a 3.6 KB file, and the tab froze (PA-230). The walk now keeps the
// ancestor stack (a block cannot insert itself, directly or through others),
// caps the depth, and charges every expanded entity (and its points) against one budget.

import { ExpansionBudget } from '../Common/parseLimits';

export interface DxfEntityLike {
    type: string;
    name?: string;
    /** Polyline and spline points: each is drawn on every redraw, so each is charged. */
    vertices?: readonly unknown[];
    controlPoints?: readonly unknown[];
}
export interface DxfBlockLike<E> { entities?: E[] }

/**
 * What block expansions may draw in one pass, top-level entities free: an
 * entity costs 1 and each point it strokes another (`entityCost`). Counting
 * entities alone let a block of one long polyline, inserted a few hundred
 * thousand times, draw billions of segments on every pan and zoom step.
 */
export const MAX_DXF_EXPANDED = 3_000_000;
/** Nesting of block references; real drawings stay in single digits. */
export const MAX_DXF_DEPTH = 32;

/** An expanded entity's cost: itself and the points it strokes. */
export const entityCost = (entity: DxfEntityLike): number =>
    1 + (entity.vertices?.length ?? 0) + (entity.controlPoints?.length ?? 0);

export interface DxfWalkResult {
    /** A limit left part of the drawing out. */
    truncated: boolean;
}

/**
 * Call `draw` for every entity in reading order. An INSERT whose block exists
 * is handed to `insert` with an `expand` callback that walks the block's
 * entities; `insert` sets up the transform around it (and may decline to call
 * it). Top-level entities are not charged, so a large flat drawing is never
 * cut; only what block references multiply is.
 */
export function walkDxfEntities<E extends DxfEntityLike>(
    entities: readonly E[],
    blocks: Record<string, DxfBlockLike<E>> | undefined,
    draw: (entity: E) => void,
    insert: (entity: E, block: DxfBlockLike<E>, expand: () => void) => void,
    budget: ExpansionBudget = new ExpansionBudget(MAX_DXF_EXPANDED, MAX_DXF_DEPTH),
): DxfWalkResult {
    const walk = (list: readonly E[], charged: boolean) => {
        for (const entity of list) {
            if (budget.exhausted) return;
            if (charged && !budget.take(entityCost(entity))) return;
            if (entity.type !== 'INSERT') {
                draw(entity);
                continue;
            }
            const block = entity.name ? blocks?.[entity.name] : undefined;
            const children = block?.entities;
            if (!block || !children || !entity.name) continue;
            budget.enter(entity.name, () => insert(entity, block, () => walk(children, true)));
        }
    };
    walk(entities, false);
    return { truncated: budget.truncated };
}
