import { randomUUID } from '../../../utils/randomId';
import type { AiAssignments } from '../../../types/settings.generated';
import { hasField, kindOf, takesModel } from './kinds';
import type { AiServiceKind, BackendRow, Purpose, RowField } from './kinds';

/**
 * The edits the AI backends screen makes to the rows and to the assignments,
 * kept out of the components so each can be tested as a plain function.
 */

/** Fields a row may carry besides service/url/group/id. */
const OPTIONAL_FIELDS: readonly RowField[] = [
    'api_key', 'model', 'label', 'temperature', 'context_length', 'images', 'confirm_reads', 'thinking', 'thinking_level',
    'thinking_levels', 'thinking_wire', 'max_parallel', 'benchmark',
];

/** What changing a row's service did besides the service itself: the screen shows each one. */
export type ServiceChangeNotice =
    | { kind: 'group_moved'; from: string; to: string }
    | { kind: 'fields_dropped'; fields: RowField[] }
    | { kind: 'purposes_dropped'; purposes: Purpose[] };

/** The single-row uses: `chat` and the rest, but not `caption`, which takes several. */
type SingleUse = Exclude<Purpose, 'caption'>;
const SINGLE_USES: readonly SingleUse[] = ['chat', 'subtitle_translation', 'speech', 'separation', 'image_generation', 'music_generation'];

/** The uses `id` is assigned to explicitly. */
const assignedUses = (assignments: AiAssignments, id: string | undefined): Purpose[] => {
    if (!id) return [];
    const uses: Purpose[] = SINGLE_USES.filter((use) => assignments[use] === id);
    if (assignments.caption?.includes(id)) uses.push('caption');
    return uses;
};

/**
 * The assignments without `purposes` of row `id`: a use left with no row goes
 * back to its default, as the backend reads an id that names no row.
 */
export function dropAssigned(assignments: AiAssignments, id: string | undefined, purposes: readonly Purpose[]): AiAssignments {
    if (!id) return assignments;
    const next: AiAssignments = { ...assignments };
    for (const use of SINGLE_USES) {
        if (purposes.includes(use) && next[use] === id) delete next[use];
    }
    if (purposes.includes('caption') && next.caption?.includes(id)) {
        const rest = next.caption.filter((other) => other !== id);
        if (rest.length > 0) next.caption = rest;
        else delete next.caption;
    }
    return next;
}

/**
 * The row after its service changes, the assignments it can no longer
 * serve, and what else changed with it.
 *
 * Today's form did the same silently (gpu1 -> cloud, keys and model fields
 * dropped); W asks for it to be visible, so the notices come back with it.
 */
export function changeService(
    row: BackendRow,
    service: string,
    kinds: readonly AiServiceKind[],
    assignments: AiAssignments,
): { row: BackendRow; assignments: AiAssignments; notices: ServiceChangeNotice[] } {
    const before = kindOf(kinds, row.service);
    const after = kindOf(kinds, service);
    const next: BackendRow = { ...row, service };
    const notices: ServiceChangeNotice[] = [];
    // A hosted API uses no local GPU: in a local group its every chat turn
    // would unload the local batch models.
    if (after?.default_group === 'cloud' && before?.default_group !== 'cloud' && row.group === 'gpu1') {
        next.group = 'cloud';
        notices.push({ kind: 'group_moved', from: row.group, to: 'cloud' });
    }
    const dropped = OPTIONAL_FIELDS.filter((field) => next[field] !== undefined && !hasField(after, field));
    for (const field of dropped) delete next[field];
    if (dropped.length) notices.push({ kind: 'fields_dropped', fields: dropped });
    const lost = assignedUses(assignments, row.id).filter((use) => !after?.purposes.includes(use));
    if (lost.length) notices.push({ kind: 'purposes_dropped', purposes: lost });
    return { row: next, assignments: dropAssigned(assignments, row.id, lost), notices };
}

/** A new row of the service, in the group its kind suggests. */
export function newRow(service: string, kinds: readonly AiServiceKind[]): BackendRow {
    const kind = kindOf(kinds, service);
    return { service, url: kind?.url_example ?? '', group: kind?.default_group ?? 'gpu1', id: randomUUID() };
}

/** The groups in the order their first row appears, each with its rows' indexes. */
export function groupsOf(rows: readonly BackendRow[]): { name: string; members: number[] }[] {
    const groups: { name: string; members: number[] }[] = [];
    rows.forEach((row, index) => {
        const name = row.group.trim();
        if (!name) return;
        const group = groups.find((g) => g.name === name);
        if (group) group.members.push(index);
        else groups.push({ name, members: [index] });
    });
    return groups;
}

/** The rows that can serve a purpose: their kind serves it, and an LLM row names its model. */
export function eligibleRows(rows: readonly BackendRow[], kinds: readonly AiServiceKind[], purpose: Purpose): number[] {
    return rows.flatMap((row, index) => {
        const kind = kindOf(kinds, row.service);
        if (!kind?.purposes.includes(purpose)) return [];
        if (takesModel(kind) && !row.model) return [];
        return [index];
    });
}

/** `purpose` assigned to row `id` (`null` goes back to the default). Not for the captions: see `aiAssignments.ts`. */
export function assignUse(assignments: AiAssignments, purpose: SingleUse, id: string | null): AiAssignments {
    const next: AiAssignments = { ...assignments };
    if (id) next[purpose] = id;
    else delete next[purpose];
    return next;
}

/** The label the screen calls a row by: its own, its model, or its service. */
export const rowName = (row: BackendRow, serviceLabel: string): string => row.label || row.model || serviceLabel;

/** The host of a row's url, for the one-line summary (the full url is in the fields). */
export function hostOf(url: string): string {
    try {
        return new URL(url).host;
    } catch {
        return url;
    }
}
