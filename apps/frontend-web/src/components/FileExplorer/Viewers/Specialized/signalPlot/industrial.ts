// The instrument and logger files this viewer reads on top of the lab formats: which of them
// a head is (the registry's sniff, for the extensions other formats share) and how each opens.

import { looksLikeMdf, parseMdf } from './mdf';
import { looksLikeIsf, looksLikeKeysight, looksLikeLecroy, parseIsf, parseKeysight, parseLecroy } from './scope';
import type { SignalDoc } from './types';
import { looksLikeWfm, parseWfm } from './wfm';

const extOf = (filename: string): string => (filename.split('.').pop() ?? '').toLowerCase();

/** `.isf` (Tektronix, not an Efinix pin file), `.wfm` (Tektronix WFM#001-3, Rigol DS1000D/E/Z), `.trc` (LeCroy, not a CAN trace), `.bin` (Keysight, not a ROM), `.mf4` / `.mdf` / `.dat` (MDF, not a disc image or a data file). */
export function isInstrumentSignal(head: Uint8Array, filename: string): boolean {
    switch (extOf(filename)) {
        case 'isf': return looksLikeIsf(head);
        case 'trc': return looksLikeLecroy(head);
        case 'bin': return looksLikeKeysight(head);
        case 'wfm': return looksLikeWfm(head);
        case 'mf4': case 'mdf': case 'dat': return looksLikeMdf(head);
        default: return false;
    }
}

/** The document of an instrument or logger file, or null for any other file. */
export function openInstrumentSignal(filename: string, bytes: Uint8Array): SignalDoc | null {
    if (!isInstrumentSignal(bytes, filename)) return null;
    switch (extOf(filename)) {
        case 'isf': return parseIsf(bytes);
        case 'trc': return parseLecroy(bytes);
        case 'bin': return parseKeysight(bytes);
        case 'wfm': return parseWfm(bytes);
        default: return parseMdf(bytes);
    }
}
