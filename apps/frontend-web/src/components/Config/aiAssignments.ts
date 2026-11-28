import type { AiAssignments, Purpose } from '../../types/settings.generated';
import type { AiBackendsReport, AssignableModel, PurposeRows } from '../../types/api.generated';

// What the uses go to: ids of AI-Router's models (`GET /v1/models`, a
// row's id or a bundle's name), as `ai_assignments` saves them
// (assignments-on-router-models-2026-11-01.md). The router's list comes with
// the report (`AiBackendsReport.models`); the backend decides what an unset or
// stale use falls back to (`PurposeRows.models`), and the form only shows that
// and writes an explicit choice back. The chat has one model
// (ai-chat-default-single-2026-10-26.md); the others may
// have several, and the first that answers is asked (a bundle is how a use is
// spread over machines).

/** What the form can say of a model of the router: the saved ids that it does not list are shown too. */
export type ModelChoice = {
    id: string;
    /** The router's entry; none for a saved id it does not list (an old value, or the router is away). */
    model: AssignableModel | undefined;
};

/** The ids saved for a use, if any (`undefined` is unset). */
const savedIds = (assignments: AiAssignments, purpose: Purpose): string[] | undefined => {
    if (purpose === 'chat') return assignments.chat ? [assignments.chat] : undefined;
    return assignments[purpose];
};

/** What the backend says the use goes to now, the defaults applied (empty before the router answers). */
const effectiveIds = (report: AiBackendsReport | undefined, purpose: Purpose): PurposeRows | undefined =>
    report?.purposes.find((entry) => entry.purpose === purpose);

/**
 * The models that can be picked for a use: the router's, those that can serve
 * it, then the saved ids the router does not list, so a stored choice is
 * always on the list and can be seen (and taken off).
 */
export const choicesFor = (models: readonly AssignableModel[], assignments: AiAssignments, purpose: Purpose): ModelChoice[] => {
    const serving = models.filter((model) => model.purposes.includes(purpose));
    const unknown = (savedIds(assignments, purpose) ?? []).filter((id) => !models.some((model) => model.id === id));
    return [...serving.map((model) => ({ id: model.id, model })), ...unknown.map((id) => ({ id, model: undefined }))];
};

/** The model the chat opens on as the form shows it: the saved one, else what the backend says the default is. */
export const chatChoice = (report: AiBackendsReport | undefined, assignments: AiAssignments): string | undefined =>
    assignments.chat ?? effectiveIds(report, 'chat')?.models[0];

/** The uses that can be turned off: an empty list saved is "not used". */
export type SwitchablePurpose = 'caption' | 'prompt_suggestion';

/**
 * The models of a use that can be turned off (the captions, the input
 * suggestions): the saved ones (`[]` is none), else the backend's default.
 * Before the router has answered there is no default to show.
 */
export const switchableChoice = (report: AiBackendsReport | undefined, assignments: AiAssignments, purpose: SwitchablePurpose): string[] =>
    assignments[purpose] ?? effectiveIds(report, purpose)?.models ?? [];

/** The subtitles' models when saved; `null` is "the chat's" (the default). */
export const translationChoice = (assignments: AiAssignments): string[] | null => {
    const saved = assignments.subtitle_translation ?? [];
    return saved.length > 0 ? saved : null;
};

/** The chat assigned to model `id`. */
export const assignChat = (assignments: AiAssignments, id: string): AiAssignments => ({ ...assignments, chat: id });

/** `purpose` assigned to `ids` (`null` goes back to the default). */
export const assignModels = (assignments: AiAssignments, purpose: Exclude<Purpose, 'chat'>, ids: string[] | null): AiAssignments => {
    const next: AiAssignments = { ...assignments };
    if (ids) next[purpose] = ids;
    else delete next[purpose];
    return next;
};

/** Why the router's models are not on the list, or `null` when they are. */
export type RouterAway = 'unasked' | 'not_set' | 'unreachable' | 'no_models';

/**
 * What to say of the router when the list of models is not what it should be:
 * the saved values are shown as they are, and this says why they cannot be
 * checked. `unasked` is the setup page, which asks no server.
 */
export const routerAway = (report: AiBackendsReport | undefined): RouterAway | null => {
    if (!report) return 'unasked';
    if (!report.router.configured) return 'not_set';
    if (report.router.reach !== 'up') return 'unreachable';
    return report.models.length === 0 ? 'no_models' : null;
};
