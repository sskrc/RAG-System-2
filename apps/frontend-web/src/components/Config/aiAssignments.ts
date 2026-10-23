import type { AiAssignments, AiEndpoint } from '../../types/settings.generated';
import { isLlmService } from '../../types/config';

// What the chat's default and the captions go to, as the backend reads
// `ai_assignments` (common/ai_backends.rs `AiAssignments::rows_for`): an
// assigned id that names an LLM row with a model, else the default. The form
// shows the rows in effect and writes an explicit choice back.

const chatCapable = (rows: AiEndpoint[], id: string | undefined): boolean =>
    !!id && rows.some((row) => row.id === id && isLlmService(row.service) && !!row.model);

/** The chat's row: the assigned one, else the first LLM row with a model. */
export const effectiveChatRowId = (rows: AiEndpoint[], assignments: AiAssignments): string | undefined => {
    if (chatCapable(rows, assignments.chat)) return assignments.chat;
    return rows.find((row) => isLlmService(row.service) && !!row.model && !!row.id)?.id;
};

/**
 * The captions' rows: the assigned ones; `[]` is none. Unassigned, the
 * server's default (`serverDefault`, from `GET /config/ai-backends`: the
 * chat's row unless it is on a hosted API), or the chat's row where the
 * server was not asked (the setup page).
 */
export const effectiveCaptionRowIds = (rows: AiEndpoint[], assignments: AiAssignments, serverDefault?: string[]): string[] => {
    const assigned = assignments.caption;
    if (assigned) {
        if (assigned.length === 0) return [];
        const valid = assigned.filter((id) => chatCapable(rows, id));
        if (valid.length > 0) return valid;
    }
    if (serverDefault) return serverDefault.filter((id) => chatCapable(rows, id));
    const chat = effectiveChatRowId(rows, assignments);
    return chat ? [chat] : [];
};

/** The captions with `id` turned on or off, from the rows in effect. */
export const withCaption = (rows: AiEndpoint[], assignments: AiAssignments, id: string, on: boolean, serverDefault?: string[]): AiAssignments => {
    const current = effectiveCaptionRowIds(rows, assignments, serverDefault).filter((other) => other !== id);
    return { ...assignments, caption: on ? [...current, id] : current };
};

/**
 * The assignments without a removed row's id. A use left with no row goes
 * back to its default, as the backend reads an id that names no row.
 */
export const withoutRow = (assignments: AiAssignments, id: string | undefined): AiAssignments => {
    if (!id) return assignments;
    const next: AiAssignments = { ...assignments };
    for (const key of ['chat', 'subtitle_translation', 'speech', 'separation', 'image_generation', 'music_generation'] as const) {
        if (next[key] === id) delete next[key];
    }
    if (next.caption?.includes(id)) {
        const rest = next.caption.filter((other) => other !== id);
        if (rest.length > 0) next.caption = rest;
        else delete next.caption;
    }
    return next;
};
