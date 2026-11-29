import type { BrowserScreenRef, Message, ToolTraceItem } from './chatTypes';

export interface BrowserScreenEntry {
    key: string;
    tool: string;
    url?: string;
    title?: string;
    screenshot_id?: string;
    /** What the call was asked (the trace's words for its arguments), for the panel's record. */
    detail?: string;
}

const nonEmptyStr = (value: unknown): string | undefined =>
    typeof value === 'string' && value.trim().length > 0 ? value : undefined;

/** Parses a `browser_screen` object from a tool result or operation result. */
export const browserScreenOf = (value: unknown): BrowserScreenRef | undefined => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const raw = value as Record<string, unknown>;
    const url = nonEmptyStr(raw.url);
    const title = nonEmptyStr(raw.title);
    const screenshot_id = nonEmptyStr(raw.screenshot_id);
    if (!url && !title && !screenshot_id) return undefined;
    return { url, title, screenshot_id };
};

/** Returns the browser screen carried by a trace item (direct or via `operation_result`). */
export const browserScreenOfTrace = (trace: ToolTraceItem): BrowserScreenRef | undefined => {
    if (trace.browser_screen) return trace.browser_screen;
    const opResult = trace.operation_result as Record<string, unknown> | undefined;
    return opResult ? browserScreenOf(opResult.browser_screen) : undefined;
};

const pushTraceScreens = (
    out: BrowserScreenEntry[],
    trace: ToolTraceItem,
    prefix: string,
    asked: Map<string, string>,
) => {
    if (trace.children?.length) {
        trace.children.forEach((child, childIndex) => {
            pushTraceScreens(out, child, `${prefix}:${childIndex}`, asked);
        });
    }
    const screen = browserScreenOfTrace(trace);
    if (!screen?.screenshot_id) return;
    out.push({
        key: `${prefix}:${trace.call_id || trace.tool}`,
        tool: trace.tool,
        url: screen.url,
        title: screen.title,
        screenshot_id: screen.screenshot_id,
        detail: nonEmptyStr(trace.detail) ?? (trace.call_id ? asked.get(trace.call_id) : undefined),
    });
};

/** Collects all browser screen snapshots across a conversation's messages in chronological order. */
export const collectBrowserScreens = (messages: Message[]): BrowserScreenEntry[] => {
    const out: BrowserScreenEntry[] = [];
    // What each call was asked: the words of its start, which the result does not repeat.
    const asked = new Map<string, string>();
    const noteAsked = (trace: ToolTraceItem) => {
        trace.children?.forEach(noteAsked);
        const detail = nonEmptyStr(trace.detail);
        // A call asked nothing (`{}`) says nothing in the record.
        if (trace.type === 'tool_start' && trace.call_id && detail && detail.trim() !== '{}') asked.set(trace.call_id, detail);
    };
    messages.forEach((message) => message.toolTrace?.forEach(noteAsked));
    messages.forEach((message, msgIndex) => {
        message.toolTrace?.forEach((trace, traceIndex) => {
            pushTraceScreens(out, trace, `${msgIndex}:${traceIndex}`, asked);
        });
    });
    return out;
};

/** A `browser_handoff` card that waits for the user (browser-tools-more-2026-11-29.md L1). */
export interface BrowserHandoff {
    operation: NonNullable<ToolTraceItem['pending_operation']>;
    /** What the model asked the user to do, as the card says it. */
    summary: string;
}

const handoffOf = (trace: ToolTraceItem): BrowserHandoff | null => {
    for (const child of trace.children ?? []) {
        const found = handoffOf(child);
        if (found) return found;
    }
    const operation = trace.pending_operation;
    if (!operation || operation.kind !== 'browser_handoff') return null;
    const status = trace.operation_status;
    if (status && status !== 'pending' && status !== 'error') return null;
    const summary = typeof operation.preview?.summary === 'string' ? operation.preview.summary : '';
    return { operation, summary };
};

/** The newest hand-off card of the conversation that still waits for the user's "done", or null. */
export const pendingHandoff = (messages: Message[]): BrowserHandoff | null => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
        const traces = messages[index].toolTrace ?? [];
        for (let at = traces.length - 1; at >= 0; at -= 1) {
            const found = handoffOf(traces[at]);
            if (found) return found;
        }
    }
    return null;
};
