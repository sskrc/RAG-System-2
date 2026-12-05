// The common shape of the "tell me about this file" viewers: sections of
// key/value rows, tables, plain text and input strips. One renderer
// (ReportView) draws any of them, so a format only has to produce this.

export interface StripRow { label: string; bits: Uint8Array }

/** A node of a tree section: a scene node, an NBT tag. `total` is the child count when `children` was cut short. */
export interface TreeNode { label: string; tag?: string; value?: string; children?: TreeNode[]; total?: number }

export type Section =
    | { kind: 'kv'; title?: string; rows: [string, string][] }
    | { kind: 'table'; title?: string; head: string[]; rows: string[][]; total?: number }
    | { kind: 'text'; title?: string; text: string }
    | { kind: 'strip'; title?: string; frames: number; rows: StripRow[] }
    | { kind: 'tree'; title?: string; root: TreeNode };

export interface Report {
    /** One line for the title bar: what and how much. */
    summary: string;
    sections: Section[];
    /** The file's own text, for a format that has one: the second tab. */
    source?: string;
}

/** Rows shown of a long table; the section says how many there are. */
const TABLE_ROWS = 600;

export const kv = (title: string | undefined, rows: [string, string | number | undefined | null][]): Section => ({
    kind: 'kv',
    title,
    rows: rows.filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)] as [string, string]),
});

export const table = (title: string | undefined, head: string[], rows: string[][]): Section => ({
    kind: 'table',
    title,
    head,
    rows: rows.slice(0, TABLE_ROWS),
    total: rows.length,
});
