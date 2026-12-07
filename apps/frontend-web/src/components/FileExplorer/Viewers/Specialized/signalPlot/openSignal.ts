// One entry point: the file's name picks the parser.

import { parseDlis } from './dlis';
import { parseFcs } from './fcs';
import { parseJcamp } from './jcamp';
import { parseLas } from './las';
import { parseAbif, parseScf, looksLikeScf } from './sanger';
import { parseMiniSeed, parseSac, parseSegy } from './seismic';
import { parseSpc } from './spc';
import { openInstrumentSignal } from './industrial';
import { SignalError, type SignalDoc } from './types';

export type SignalFormat = 'abif' | 'scf' | 'fcs' | 'jcamp' | 'spc' | 'mseed' | 'sac' | 'segy' | 'las' | 'dlis';

const EXT: Record<string, SignalFormat> = {
    ab1: 'abif', abi: 'abif', fsa: 'abif', scf: 'scf',
    fcs: 'fcs', lmd: 'fcs',
    jdx: 'jcamp', dx: 'jcamp', jcamp: 'jcamp',
    spc: 'spc',
    mseed: 'mseed', mseed3: 'mseed', miniseed: 'mseed', seed: 'mseed',
    sac: 'sac',
    segy: 'segy', sgy: 'segy',
    las: 'las',
    dlis: 'dlis',
};

const signalFormatOf = (filename: string): SignalFormat | null => EXT[(filename.split('.').pop() ?? '').toLowerCase()] ?? null;

const decode = (bytes: Uint8Array) => new TextDecoder('windows-1252').decode(bytes);

export function openSignal(filename: string, bytes: Uint8Array): SignalDoc {
    const instrument = openInstrumentSignal(filename, bytes);
    if (instrument) return instrument;
    const format = signalFormatOf(filename);
    switch (format) {
        case 'abif': return looksLikeScf(bytes) ? parseScf(bytes, filename) : parseAbif(bytes, filename);
        case 'scf': return parseScf(bytes, filename);
        case 'fcs': return parseFcs(bytes, filename);
        case 'jcamp': return parseJcamp(decode(bytes), filename);
        case 'spc': return parseSpc(bytes, filename);
        case 'mseed': return parseMiniSeed(bytes, filename);
        case 'sac': return parseSac(bytes, filename);
        case 'segy': return parseSegy(bytes, filename);
        case 'las': return parseLas(decode(bytes), filename);
        case 'dlis': return parseDlis(bytes, filename);
        default: throw new SignalError('FORMAT', 'unknown extension');
    }
}
