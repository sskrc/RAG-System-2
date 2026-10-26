import type { AiAssignments, AiEndpoint, Purpose } from '../../types/settings.generated';
import { isLlmService } from '../../types/config';

// What the three uses go to, as the backend reads `ai_assignments`
// (common/ai_backends.rs `AiAssignments::rows_for`): the assigned ids that
// name an LLM row with a model, in the table's order, else the default. The
// form shows the rows in effect and writes an explicit choice back. Each use
// may have several rows; the backend picks one for each piece of work
// (ai-purpose-assignments-2026-10-26.md).

const chatCapable = (rows: AiEndpoint[], id: string | undefined): boolean =>
    !!id && rows.some((row) => row.id === id && isLlmService(row.service) && !!row.model);

/** The assigned ids that still name a row of the use, in the table's order; empty when none does. */
const validIds = (rows: AiEndpoint[], assigned: readonly string[]): string[] =>
    rows.flatMap((row) => (row.id && assigned.includes(row.id) && chatCapable(rows, row.id) ? [row.id] : []));

/** The chat's rows: the assigned ones, else the first LLM row with a model. */
export const effectiveChatRowIds = (rows: AiEndpoint[], assignments: AiAssignments): string[] => {
    const valid = validIds(rows, assignments.chat ?? []);
    if (valid.length > 0) return valid;
    const first = rows.find((row) => isLlmService(row.service) && !!row.model && !!row.id)?.id;
    return first ? [first] : [];
};

/**
 * The captions' rows: the assigned ones; `[]` is none. Unassigned, the
 * server's default (`serverDefault`, from `GET /config/ai-backends`: the
 * chat's rows unless on a hosted API), or the chat's rows where the server
 * was not asked (the setup page).
 */
export const effectiveCaptionRowIds = (rows: AiEndpoint[], assignments: AiAssignments, serverDefault?: string[]): string[] => {
    const assigned = assignments.caption;
    if (assigned) {
        if (assigned.length === 0) return [];
        const valid = validIds(rows, assigned);
        if (valid.length > 0) return valid;
    }
    if (serverDefault) return serverDefault.filter((id) => chatCapable(rows, id));
    return effectiveChatRowIds(rows, assignments);
};

/** The subtitles' rows when assigned; `null` is "the chat's" (the default). */
export const assignedTranslationRowIds = (rows: AiEndpoint[], assignments: AiAssignments): string[] | null => {
    const valid = validIds(rows, assignments.subtitle_translation ?? []);
    return valid.length > 0 ? valid : null;
};

/** `purpose` assigned to `ids` (`null` goes back to the default). */
export const assignRows = (assignments: AiAssignments, purpose: Purpose, ids: string[] | null): AiAssignments => {
    const next: AiAssignments = { ...assignments };
    if (ids) next[purpose] = ids;
    else delete next[purpose];
    return next;
};

/**
 * The assignments without a removed row's id. A use left with no row goes
 * back to its default, as the backend reads an id that names no row.
 */
export const withoutRow = (assignments: AiAssignments, id: string | undefined, purposes: readonly Purpose[] = ['chat', 'caption', 'subtitle_translation']): AiAssignments => {
    if (!id) return assignments;
    const next: AiAssignments = { ...assignments };
    for (const purpose of purposes) {
        const assigned = next[purpose];
        if (!assigned?.includes(id)) continue;
        const rest = assigned.filter((other) => other !== id);
        if (rest.length > 0) next[purpose] = rest;
        else delete next[purpose];
    }
    return next;
};
