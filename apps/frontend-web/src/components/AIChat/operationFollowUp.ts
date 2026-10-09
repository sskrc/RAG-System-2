import type { TFunction } from 'i18next';

/**
 * What the model is told after an approval card is answered.
 *
 * These strings are sent to the model, not shown in the UI, so they follow
 * the language the user has the app in — the backend's system prompt is
 * resolved from the same value (remaining.md W-8).
 */

/**
 * How much of an approved card's result reaches the model. The result is
 * the answer the model asked for (yt-dlp's lookups and MCP calls wait for a
 * click too, security-review-2026-10-06.md SR-4), so it gets the room the
 * in-turn path gives it (`settle_pending_result` in approval.rs). An error
 * stays short.
 */
export const APPROVED_RESULT_CHARS = 4_000;
/**
 * An approved read (a read tool on a row that confirms reads,
 * security-review-2026-10-06.md SR-25) passes on what the read tools return
 * in a turn (`DEFAULT_MAX_READ_CHARS`): the model reads the file this way.
 * So do an approved web search (a search after a read,
 * security-review-2026-10-07.md SC-51) and an approved delegation (the
 * children's reports, SC-59).
 */
export const READ_RESULT_CHARS = 16_000;
const READ_RESULT_KINDS = new Set(['read_tool', 'web_search', 'task_delegate']);
const ERROR_DETAIL_CHARS = 700;

export const truncateInlineText = (value: unknown, maxLength: number) => {
    const text = typeof value === 'string' ? value.trim() : '';
    if (!text) return '';
    return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
};

export type OperationOutcome = 'approved' | 'rejected' | 'error';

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

export const buildOperationFollowUpText = (
    t: TFunction,
    operation: Record<string, unknown>,
    outcome: OperationOutcome,
    detail = '',
) => {
    const preview = operation?.preview && typeof operation.preview === 'object'
        ? operation.preview as Record<string, unknown>
        : {};
    const target = operation?.target && typeof operation.target === 'object'
        ? operation.target as Record<string, unknown>
        : {};
    const lines = [
        outcome === 'approved'
            ? t('chat.prompts.outcomeApproved')
            : outcome === 'rejected'
                ? t('chat.prompts.outcomeRejected')
                : t('chat.prompts.outcomeError'),
        t('chat.prompts.operationKind', { kind: truncateInlineText(operation?.kind, 64) || 'operation' }),
    ];
    const summary = truncateInlineText(preview.summary, 400);
    const warning = truncateInlineText(preview.warning, 300);
    const targetPath = truncateInlineText(target.path, 256);
    if (summary) {
        lines.push(t('chat.prompts.operationSummary', { summary }));
    }
    if (targetPath) {
        lines.push(t('chat.prompts.operationTarget', { target: targetPath }));
    }
    if (warning && outcome !== 'approved') {
        lines.push(t('chat.prompts.operationWarning', { warning }));
    }
    if (detail) {
        const limit = outcome !== 'approved'
            ? ERROR_DETAIL_CHARS
            : READ_RESULT_KINDS.has(String(operation?.kind)) ? READ_RESULT_CHARS : APPROVED_RESULT_CHARS;
        lines.push(t('chat.prompts.operationResult', { detail: truncateInlineText(detail, limit) }));
    }
    lines.push(
        outcome === 'approved'
            ? t('chat.prompts.followUpApproved')
            : outcome === 'rejected'
                ? t('chat.prompts.followUpRejected')
                : t('chat.prompts.followUpError'),
    );
    return lines.join('\n');
};
