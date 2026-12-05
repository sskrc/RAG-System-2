// What the two SAS file formats (XPORT and sas7bdat) share: telling a date,
// datetime or time format by its name, and turning the stored number into a value.

import { dateFromMs, formatSeconds } from './model';

export type SasKind = 'date' | 'datetime' | 'time' | null;

const DATE_RE = /^(DATE|DDMMYY|MMDDYY|YYMMDD|EURDFDE|EURDFMY|EURDFWKX|EURDFDWN|WEEKDATE|WEEKDATX|WORDDATE|WORDDATX|MONYY|YYMON|JULIAN|NENGO|MINGUO|E8601DA|B8601DA|NLDATE|YYQ|MMYY|DDMMYYB|MMDDYYB|YYMMDDB)/;
const DATETIME_RE = /^(DATETIME|DATEAMPM|E8601DT|B8601DT|NLDATM|MDYAMPM|DTDATE|DTWKDATX|DTMONYY|DTYEAR)/;
const TIME_RE = /^(TIME|TIMEAMPM|HHMM|HOUR|MMSS|TOD|E8601TM|B8601TM|NLTIME)/;

/** The kind of a SAS format name (`DATE9.`, `$CHAR8.`, `E8601DT`), by its name only. */
export function sasFormatKind(format: string | undefined): SasKind {
    if (!format) return null;
    const name = format.trim().toUpperCase().replace(/[\d.]+$/, '');
    if (DATETIME_RE.test(name)) return 'datetime';
    if (DATE_RE.test(name)) return 'date';
    if (TIME_RE.test(name)) return 'time';
    return null;
}

/** A stored number as a value: days since 1960-01-01, seconds since 1960-01-01, or seconds. */
export function sasValue(kind: SasKind, n: number): number | Date | string | null {
    if (Number.isNaN(n)) return null;
    if (kind === 'date') return dateFromMs((n - 3653) * 86400000);
    if (kind === 'datetime') return dateFromMs((n - 315619200) * 1000);
    if (kind === 'time') return formatSeconds(n);
    return n;
}
