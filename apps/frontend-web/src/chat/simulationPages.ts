import type { Message, SimulationRef, ToolTraceItem } from './chatTypes';

/**
 * The tools whose pages are simulations: the rest (the design tools, a version kept on the design area) are designs.
 * The two tools are gone (chat-simulation-tool-removed-2026-12-11.md), but old conversations hold their pages, and a
 * simulation is not run until the reader asks (`openingView`): its scripts were written for a frame that waited.
 */
const SIMULATION_TOOLS: ReadonlySet<string> = new Set(['create_simulation', 'update_simulation']);

const simulationsOf = (trace: ToolTraceItem, out: SimulationRef[]) => {
    if (trace.simulation) out.push({ ...trace.simulation, kind: SIMULATION_TOOLS.has(trace.tool) ? 'simulation' : 'design' });
    trace.children?.forEach((child) => simulationsOf(child, out));
};

/**
 * Every page (`design_create` / `design_update`, an old conversation's simulations, and a
 * version kept on the canvas) the thread holds, in the order they were made: what the canvas
 * draws, and what tells the chat a turn made a new one
 * (chat-design-memory-schedule-2026-11-23.md I2).
 */
export const simulationPagesOf = (messages: readonly Message[]): SimulationRef[] => {
    const pages: SimulationRef[] = [];
    for (const message of messages) {
        if (message.role !== 'assistant') continue;
        message.toolTrace?.forEach((trace) => simulationsOf(trace, pages));
    }
    return pages;
};
