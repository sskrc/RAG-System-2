// Which parser a file goes to, by its extension, and the content checks of the
// extensions this family shares with other formats (`isCircuitDoc`).

import { CircuitError, type CircuitDoc } from './model';
import { decodeText, headText } from './text';
import { looksLikeHpgl, parseHpgl } from './hpgl';
import { looksLikeNcGcode, parseApt, parseMillingGcode } from './toolpath';
import { looksLikeLtspiceAsc, looksLikeLtspiceRaw, parseAsc, parseAsy, parseLtspiceRaw } from './ltspice';
import { parseSpice } from './spice';
import { looksLikeDef, parseDef, parseLef } from './lefdef';
import { parseLiberty } from './liberty';
import { looksLikeSdf, parseSdf, parseSpef } from './delay';
import { parseFritzing } from './fritzing';
import { looksLikeEasyedaProject, parseEasyeda } from './easyeda';

const extensionOf = (filename: string): string => /\.([^./\\]+)$/.exec(filename)?.[1].toLowerCase() ?? '';

/** The viewer's own byte ceilings: the zip formats are read whole, the text formats are cut. */
export const ZIP_EXTENSIONS: ReadonlySet<string> = new Set(['fzz', 'fzpz', 'epro']);
export const MAX_TEXT_BYTES = 32 * 1024 * 1024;
export const MAX_ZIP_BYTES = 64 * 1024 * 1024;

/**
 * For `.asc`, `.raw`, `.def`, `.sdf`, `.tap`, `.plt`, `.epro` and `.eprj`, which other formats
 * use too: whether the head is a circuit-viewer format. The other extensions
 * of the row are taken without a look.
 */
export function isCircuitDoc(head: Uint8Array, filename: string): boolean {
    switch (extensionOf(filename)) {
        case 'asc': return looksLikeLtspiceAsc(head);
        case 'raw': return looksLikeLtspiceRaw(head);
        case 'def': return looksLikeDef(head);
        case 'sdf': return looksLikeSdf(head);
        case 'tap': return looksLikeNcGcode(head);
        case 'plt': return looksLikeHpgl(headText(head, 4096));
        case 'epro': case 'eprj': return looksLikeEasyedaProject(head, filename);
        default: return true;
    }
}

export function openCircuitDoc(filename: string, bytes: Uint8Array): CircuitDoc {
    const ext = extensionOf(filename);
    switch (ext) {
        case 'hpgl': case 'plt': case 'hpg': return parseHpgl(bytes);
        case 'apt': return parseApt(decodeText(bytes));
        case 'cnc': case 'tap': return parseMillingGcode(decodeText(bytes));
        case 'asc': return parseAsc(decodeText(bytes));
        case 'asy': return parseAsy(decodeText(bytes));
        case 'raw': return parseLtspiceRaw(bytes);
        case 'cir': case 'sp': case 'spice': case 'spi': return parseSpice(decodeText(bytes));
        case 'lef': return parseLef(decodeText(bytes));
        case 'def': return parseDef(decodeText(bytes));
        case 'liberty': case 'lib': return parseLiberty(decodeText(bytes));
        case 'spef': return parseSpef(decodeText(bytes));
        case 'sdf': return parseSdf(decodeText(bytes));
        case 'fzz': case 'fzpz': case 'fzp': return parseFritzing(filename, bytes);
        case 'epro': case 'eprj': return parseEasyeda(filename, bytes);
        default: throw new CircuitError('FORMAT', ext);
    }
}
