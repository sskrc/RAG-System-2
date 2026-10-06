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
const ERROR_DETAIL_CHARS = 700;

export const truncateInlineText = (value: unknown, maxLength: number) => {
    const text = typeof value === 'string' ? value.trim() : '';
    if (!text) return '';
    return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
};

export type OperationOutcome = 'approved' | 'rejected' | 'error';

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
        const limit = outcome === 'approved' ? APPROVED_RESULT_CHARS : ERROR_DETAIL_CHARS;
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
