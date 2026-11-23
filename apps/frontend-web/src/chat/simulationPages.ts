import type { Message, SimulationRef, ToolTraceItem } from './chatTypes';

const simulationsOf = (trace: ToolTraceItem, out: SimulationRef[]) => {
    if (trace.simulation) out.push(trace.simulation);
    trace.children?.forEach((child) => simulationsOf(child, out));
};

/**
 * Every page (`create_simulation` / `update_simulation`, and a version kept on
 * the canvas) the thread holds, in the order they were made: what the canvas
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
