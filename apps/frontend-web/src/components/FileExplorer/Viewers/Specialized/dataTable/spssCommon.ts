// What SPSS system files and portable files share: the format names, how a
// date format is read, and the sniff that tells an SPSS .sav from a game's save file.

import { type DataColumn, dateFromMs, formatSeconds } from './model';

/** `$FL2` (.sav) or `$FL3` (.zsav) at the start: tells an SPSS file from a game's save file of the same extension. */
export const looksLikeSpssSav = (head: Uint8Array): boolean =>
    head.length >= 4 && head[0] === 0x24 && head[1] === 0x46 && head[2] === 0x4c && (head[3] === 0x32 || head[3] === 0x33);

export interface SpssVariable {
    name: string;
    /** 0 numeric, else the string width in bytes. */
    width: number;
    label?: string;
    fmtType: number;
    fmtWidth: number;
    fmtDec: number;
    valueLabels?: Map<number | string, string>;
}

const FORMAT_NAMES: Record<number, string> = {
    1: 'A', 2: 'AHEX', 3: 'COMMA', 4: 'DOLLAR', 5: 'F', 6: 'IB', 7: 'PIBHEX', 8: 'P', 9: 'PIB', 10: 'PK', 11: 'RB', 12: 'RBHEX',
    15: 'Z', 16: 'N', 17: 'E', 20: 'DATE', 21: 'TIME', 22: 'DATETIME', 23: 'ADATE', 24: 'JDATE', 25: 'DTIME', 26: 'WKDAY',
    27: 'MONTH', 28: 'MOYR', 29: 'QYR', 30: 'WKYR', 31: 'PCT', 32: 'DOT', 33: 'CCA', 34: 'CCB', 35: 'CCC', 36: 'CCD', 37: 'CCE',
    38: 'EDATE', 39: 'SDATE',
};
const DATE_TYPES = new Set([20, 23, 24, 38, 39]);
// Seconds from SPSS's epoch (1582-10-14) to the Unix epoch.
const SPSS_EPOCH_OFFSET = 12219379200;

export function spssColumn(v: SpssVariable): DataColumn {
    const fmt = FORMAT_NAMES[v.fmtType] ?? `#${v.fmtType}`;
    const type = v.width > 0 ? `A${v.width}` : `${fmt}${v.fmtWidth}${v.fmtDec ? `.${v.fmtDec}` : ''}`;
    const kind = v.width === 0 && v.fmtType === 22 ? 'datetime' as const : v.width === 0 && DATE_TYPES.has(v.fmtType) ? 'date' as const : undefined;
    return { name: v.name, type, kind, label: v.label, valueLabels: v.valueLabels };
}

/** A numeric value of a variable, with the date and time formats applied. */
export function spssNumber(v: SpssVariable, num: number): number | Date | string | null {
    if (v.fmtType === 22 || DATE_TYPES.has(v.fmtType)) return dateFromMs((num - SPSS_EPOCH_OFFSET) * 1000);
    if (v.fmtType === 21 || v.fmtType === 25) return formatSeconds(num);
    return num;
}
