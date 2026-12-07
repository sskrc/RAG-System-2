import { DataType } from 'apache-arrow';
import type { Decimal } from 'apache-arrow';
import type { GridCell } from './tableSource';

/**
 * Arrow values as text. Shared by the Arrow reader and DuckDB (whose results are Arrow tables too).
 * `Vector.get` gives numbers for dates and timestamps (milliseconds since 1970), bigint for 64-bit integers,
 * a `Uint32Array`-backed number for decimals (the unscaled integer) and row objects for structs and maps.
 */

const NESTED_LIMIT = 300;

/** A decimal's unscaled integer text with the scale applied: `12345` at scale 2 is `123.45`. */
function scaleDecimal(unscaled: string, scale: number): string {
    if (!(scale > 0)) return unscaled;
    const negative = unscaled.startsWith('-');
    const digits = (negative ? unscaled.slice(1) : unscaled).padStart(scale + 1, '0');
    return `${negative ? '-' : ''}${digits.slice(0, digits.length - scale)}.${digits.slice(digits.length - scale)}`;
}

function dateText(ms: number): string {
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? String(ms) : date.toISOString();
}

const nestedReplacer = (_key: string, value: unknown): unknown => {
    if (typeof value === 'bigint') return value.toString();
    if (value instanceof Uint8Array) return `<${value.length} bytes>`;
    if (ArrayBuffer.isView(value)) return String(value);
    return value;
};

function nestedText(value: unknown): string {
    let text: string;
    try {
        text = JSON.stringify(value, nestedReplacer) ?? String(value);
    } catch {
        text = String(value);
    }
    return text.length > NESTED_LIMIT ? `${text.slice(0, NESTED_LIMIT)}...` : text;
}

/** A type as the column header shows it. */
export function arrowTypeLabel(type: DataType): string {
    if (DataType.isDecimal(type)) return `Decimal(${type.precision}, ${type.scale})`;
    return String(type);
}

export function arrowCell(type: DataType, value: unknown): GridCell {
    if (value === null || value === undefined) return null;
    const own = DataType.isDictionary(type) ? type.dictionary : type;
    if (DataType.isDecimal(own)) return scaleDecimal(String(value), (own as Decimal).scale);
    if ((DataType.isTimestamp(own) || DataType.isDate(own)) && typeof value === 'number') return dateText(value);
    if (typeof value === 'string') return value;
    if (typeof value === 'bigint') return value.toString();
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    if (value instanceof Uint8Array) return `<${value.length} bytes>`;
    return nestedText(value);
}
