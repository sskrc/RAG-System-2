/**
 * An old HWP document (the OLE2 `.hwp` of Hangul 5.x, not HWPX) read with hwp.js's `parse` and turned into
 * paragraphs and tables of text. hwp.js also has a `Viewer` that draws pages into the DOM, but it adds
 * global style sheets and a print button to the app's document; the parse result is enough for a reader.
 * Figures and drawing objects are counted, not drawn.
 */
import { parse } from 'hwp.js';

export interface HwpTable { rows: HwpCell[][]; columns: number }
export interface HwpCell { text: string[]; colSpan: number; rowSpan: number }
export type HwpBlock = { kind: 'text'; text: string } | { kind: 'table'; table: HwpTable };

export interface HwpResult {
    version: string;
    blocks: HwpBlock[];
    tables: number;
    figures: number;
}

export const MAX_HWP_BYTES = 64 * 1024 * 1024;
const MAX_BLOCKS = 20_000;

interface RawChar { type: number; value: number | string }
interface RawParagraph { content: RawChar[]; controls: unknown[] }
interface RawCell { attribute?: { colSpan?: number; rowSpan?: number }; items: RawParagraph[] }
interface RawTable { rowCount: number; columnCount: number; content: RawCell[][] }

const isTable = (c: unknown): c is RawTable => !!c && typeof c === 'object' && 'rowCount' in c && 'columnCount' in c && Array.isArray((c as RawTable).content);
const isShape = (c: unknown): boolean => !!c && typeof c === 'object' && c.constructor?.name === 'ShapeControl';

/** The characters of a paragraph: text as written, tabs, and none of the control codes. */
const textOf = (p: RawParagraph): string => {
    let out = '';
    for (const c of p.content) {
        if (c.type === 0 && typeof c.value === 'string') out += c.value;
        else if (c.type === 1 && c.value === 9) out += '\t';
    }
    return out;
};

export function readHwp(bytes: Uint8Array): HwpResult {
    // `type: 'array'`: the bytes are an array, not a binary string (cfb's default)
    const doc = parse(bytes, { type: 'array' });
    const blocks: HwpBlock[] = [];
    let tables = 0;
    let figures = 0;
    for (const section of doc.sections) {
        for (const paragraph of section.content as unknown as RawParagraph[]) {
            if (blocks.length >= MAX_BLOCKS) break;
            const text = textOf(paragraph);
            if (text.trim() !== '') blocks.push({ kind: 'text', text });
            for (const control of paragraph.controls) {
                if (isTable(control)) {
                    tables++;
                    blocks.push({
                        kind: 'table',
                        table: {
                            columns: control.columnCount,
                            rows: control.content.map((row) => row.map((cell) => ({
                                text: cell.items.map(textOf).filter((t) => t.trim() !== ''),
                                colSpan: cell.attribute?.colSpan ?? 1,
                                rowSpan: cell.attribute?.rowSpan ?? 1,
                            }))),
                        },
                    });
                } else if (isShape(control)) figures++;
            }
        }
    }
    return { version: String(doc.header.version), blocks, tables, figures };
}
