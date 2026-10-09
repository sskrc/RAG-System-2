/**
 * Approval cards: how one was answered, and what a card shows.
 *
 * What the model is told after an answer is built by the server from what it
 * ran (`ai_chat/followup.rs`, security-review-2026-10-07.md SC-56). The
 * client names the card and the outcome only: the text it used to send was
 * stored as a `system` message, results and all.
 */

export type OperationOutcome = 'approved' | 'rejected' | 'error';

/** The `operation_followup` of `POST /ai/chat`: which card, and how it went. */
export type OperationFollowUp = { operation_id: string; outcome: OperationOutcome };

/**
 * What "always allow" on a card remembers: the server's `approval_key` (an
 * MCP call's server and tool), else the kind (security-review-2026-10-06.md
 * SR-66). '' when there is nothing to remember: a bare `mcp_call` would let
 * one click allow every tool of every MCP server, and the server ignores it.
 */
export const alwaysAllowKey = (operation: Record<string, unknown> | undefined): string => {
    const key = typeof operation?.approval_key === 'string' ? operation.approval_key.trim() : '';
    if (key) return key;
    const kind = typeof operation?.kind === 'string' ? operation.kind.trim() : '';
    return kind === 'mcp_call' ? '' : kind;
};

/** Lines and characters a card's arguments show before "show all". */
export const ARGUMENT_PREVIEW_LINES = 8;
export const ARGUMENT_PREVIEW_CHARS = 800;

/**
 * The collapsed view of a card's arguments (security-review-2026-10-06.md
 * SR-26), or null when the text is short enough to show whole. Cut at the
 * first of ARGUMENT_PREVIEW_LINES lines and ARGUMENT_PREVIEW_CHARS characters,
 * and it says how much is left, so a long value cannot hide past the edge.
 */
export const collapsedArguments = (text: string): string | null => {
    const lines = text.split('\n');
    if (lines.length <= ARGUMENT_PREVIEW_LINES && text.length <= ARGUMENT_PREVIEW_CHARS) return null;
    const head = lines.slice(0, ARGUMENT_PREVIEW_LINES).join('\n').slice(0, ARGUMENT_PREVIEW_CHARS);
    return `${head}\n… (+${text.length - head.length})`;
};
