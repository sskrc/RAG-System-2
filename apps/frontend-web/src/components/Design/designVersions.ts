import type { Message, SimulationRef } from '../../chat/chatTypes';
import { simulationPagesOf } from '../../chat/simulationPages';

/**
 * The designs of a conversation and their versions, read from the thread
 * (design-workspace-2026-11-23.md D4). A design is a page
 * `design_create` made; each `design_update` made a version of it,
 * and says which version it was made from (`source`, D1). A version whose
 * source is not in the thread (an older page, cut by an edit) starts a design
 * of its own.
 */
export interface DesignVersion extends SimulationRef {
    /** 1 for the first version of its design. */
    number: number;
}

export interface Design {
    /** The id of its first version. */
    id: string;
    /** The title of its newest version. */
    title: string;
    /** What its first version was made as: a design runs as it opens, a simulation when asked (design-scripts-run-2026-12-09.md). */
    kind: 'simulation' | 'design';
    /** Oldest first. */
    versions: DesignVersion[];
}

/**
 * How a design opens on the design area: a design runs as it opens (design-scripts-run-2026-12-09.md); a
 * simulation an old conversation holds is drawn without its scripts until the user runs it (RS-28,
 * chat-simulation-tool-removed-2026-12-11.md), and so is anything where the app has no frame to run it in.
 */
export const openingView = (kind: Design['kind'] | undefined, canRun: boolean): 'run' | 'canvas' => (kind === 'design' && canRun ? 'run' : 'canvas');

/** The designs, the one changed last first. */
export const collectDesigns = (messages: readonly Message[]): Design[] => {
    const designs: Design[] = [];
    // Which design each version is in.
    const designOf = new Map<string, Design>();
    // When each design last changed, for the order.
    const changed = new Map<Design, number>();
    simulationPagesOf(messages).forEach((page, index) => {
        if (designOf.has(page.id)) return;
        const parent = page.source ? designOf.get(page.source) : undefined;
        const design: Design = parent ?? { id: page.id, title: page.title, kind: page.kind ?? 'design', versions: [] };
        if (!parent) designs.push(design);
        design.versions.push({ ...page, number: design.versions.length + 1 });
        design.title = page.title || design.title;
        designOf.set(page.id, design);
        changed.set(design, index);
    });
    return designs.sort((a, b) => (changed.get(b) ?? 0) - (changed.get(a) ?? 0));
};
