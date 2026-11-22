import type { Message, SimulationRef, ToolTraceItem } from '../../chat/chatTypes';

/**
 * The designs of a design conversation and their versions, read from the
 * thread (design-workspace-2026-11-23.md D4). A design is a page
 * `create_simulation` made; each `update_simulation` made a version of it,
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
    /** Oldest first. */
    versions: DesignVersion[];
}

const simulationsOf = (trace: ToolTraceItem, out: SimulationRef[]) => {
    if (trace.simulation) out.push(trace.simulation);
    trace.children?.forEach((child) => simulationsOf(child, out));
};

/** Every page the thread holds, in the order they were made. */
const pagesOf = (messages: readonly Message[]): SimulationRef[] => {
    const pages: SimulationRef[] = [];
    for (const message of messages) {
        if (message.role !== 'assistant') continue;
        message.toolTrace?.forEach((trace) => simulationsOf(trace, pages));
    }
    return pages;
};

/** The designs, the one changed last first. */
export const collectDesigns = (messages: readonly Message[]): Design[] => {
    const designs: Design[] = [];
    // Which design each version is in.
    const designOf = new Map<string, Design>();
    // When each design last changed, for the order.
    const changed = new Map<Design, number>();
    pagesOf(messages).forEach((page, index) => {
        if (designOf.has(page.id)) return;
        const parent = page.source ? designOf.get(page.source) : undefined;
        const design = parent ?? { id: page.id, title: page.title, versions: [] };
        if (!parent) designs.push(design);
        design.versions.push({ ...page, number: design.versions.length + 1 });
        design.title = page.title || design.title;
        designOf.set(page.id, design);
        changed.set(design, index);
    });
    return designs.sort((a, b) => (changed.get(b) ?? 0) - (changed.get(a) ?? 0));
};
