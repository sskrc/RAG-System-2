import { extensionOf } from '../utils/fileExtensions';

/** The formats UtaFormatix reads and writes. */
export type SupportedFormat = 'mid' | 'vsqx' | 'vpr' | 'ust' | 'ustx' | 'ccs' | 'svp' | 's5p' | 'xml' | 'musicxml' | 'mxl' | 'dv' | 'vsq' | 'ppsf' | 'tssln' | 'ufdata';

/**
 * Which file extensions UtaFormatix reads, and as what. The conversion menu
 * and the service both read this one table: the menu used to keep its own
 * list, which lacked `mxl`, so a compressed MusicXML score the service reads
 * was offered no conversion (AR-82). Kept apart from the service so the menu
 * does not load the converter itself.
 */
export const UTAFORMATIX_INPUTS = {
    mid: 'mid',
    midi: 'mid',
    vsqx: 'vsqx',
    vpr: 'vpr',
    vsq: 'vsq',
    ust: 'ust',
    ustx: 'ustx',
    ccs: 'ccs',
    xml: 'musicxml',
    musicxml: 'musicxml',
    mxl: 'mxl',
    svp: 'svp',
    s5p: 's5p',
    dv: 'dv',
    ppsf: 'ppsf',
    tssln: 'tssln',
    ufdata: 'ufdata',
} as const satisfies Record<string, SupportedFormat>;

/** The format UtaFormatix reads `name` as, or null when it does not read it. */
export const utaformatixInputFormat = (name: string): SupportedFormat | null => {
    const extension = extensionOf(name);
    return Object.hasOwn(UTAFORMATIX_INPUTS, extension)
        ? UTAFORMATIX_INPUTS[extension as keyof typeof UTAFORMATIX_INPUTS]
        : null;
};
