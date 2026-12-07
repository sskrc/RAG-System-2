// One entry for the table formats: which parser a file name asks for, and the parse.

import { parseArff } from './arff';
import { parseAvro } from './avro';
import { parseDbf } from './dbf';
import { parseMemoFile } from './memo';
import { parseOrc } from './orc';
import { type DelimitedOptions, parseDelimited } from './delimited';
import { type DataTable, DataFormatError, type ParseOptions } from './model';
import { parsePor } from './por';
import { parseSas7bdat } from './sas7bdat';
import { parseSav } from './sav';
import { parseDta } from './stata';
import { parseXpt } from './xpt';

export type DataTableFormat = 'avro' | 'orc' | 'dbf' | 'memo' | 'sav' | 'por' | 'sas7bdat' | 'xpt' | 'dta' | 'arff' | 'tsv' | 'psv' | 'ssv' | 'fwf';

const BY_EXTENSION: Record<string, DataTableFormat> = {
    avro: 'avro', orc: 'orc', dbf: 'dbf', fpt: 'memo', dbt: 'memo', sav: 'sav', zsav: 'sav', por: 'por', sas7bdat: 'sas7bdat', xpt: 'xpt',
    dta: 'dta', arff: 'arff', tsv: 'tsv', psv: 'psv', ssv: 'ssv', fwf: 'fwf',
};

export function dataTableFormatOf(filename: string): DataTableFormat | null {
    const dot = filename.lastIndexOf('.');
    return dot < 0 ? null : BY_EXTENSION[filename.slice(dot + 1).toLowerCase()] ?? null;
}

export function parseDataTable(format: DataTableFormat, bytes: Uint8Array, opts: DelimitedOptions): DataTable {
    switch (format) {
        case 'avro': return parseAvro(bytes, opts);
        case 'orc': return parseOrc(bytes, opts);
        case 'dbf': return parseDbf(bytes, opts);
        case 'memo': return parseMemoFile(bytes, opts.filename ?? '');
        case 'sav': return parseSav(bytes, opts);
        case 'por': return parsePor(bytes, opts);
        case 'sas7bdat': return parseSas7bdat(bytes, opts);
        case 'xpt': return parseXpt(bytes, opts);
        case 'dta': return parseDta(bytes, opts);
        case 'arff': return parseArff(bytes, opts);
        case 'tsv': return parseDelimited(bytes, '\t', opts);
        case 'psv': return parseDelimited(bytes, '|', opts);
        case 'ssv': return parseDelimited(bytes, ';', opts);
        case 'fwf': return parseDelimited(bytes, 'fixed', opts);
        default: throw new DataFormatError('unsupported');
    }
}

export type { DataTable, ParseOptions };
export { looksLikeSpssSav } from './spssCommon';
export { memoNameCandidates } from './dbf';
export { MAX_ROWS } from './model';
