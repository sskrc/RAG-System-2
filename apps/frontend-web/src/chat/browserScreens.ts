import type { BrowserScreenRef, Message, ToolTraceItem } from './chatTypes';

export interface BrowserScreenEntry {
    key: string;
    tool: string;
    url?: string;
    title?: string;
    screenshot_id?: string;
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
) => {
    if (trace.children?.length) {
        trace.children.forEach((child, childIndex) => {
            pushTraceScreens(out, child, `${prefix}:${childIndex}`);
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
    });
};

/** Collects all browser screen snapshots across a conversation's messages in chronological order. */
export const collectBrowserScreens = (messages: Message[]): BrowserScreenEntry[] => {
    const out: BrowserScreenEntry[] = [];
    messages.forEach((message, msgIndex) => {
        message.toolTrace?.forEach((trace, traceIndex) => {
            pushTraceScreens(out, trace, `${msgIndex}:${traceIndex}`);
        });
    });
    return out;
};
