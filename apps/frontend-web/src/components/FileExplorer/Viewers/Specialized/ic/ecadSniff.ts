// Which ECAD format a file actually holds.
//
// Several extensions are shared between tools — `.sch` is KiCad, EAGLE and
// xschem, `.sym` is xschem, `.lib` is anything from a VHDL library to an MSVC
// import library, `.net` is any netlist, `.brd` is EAGLE or a pre-6 KiCad
// board — so the viewer decides from the content and falls back to a plain text
// view when it recognises nothing.
//
// These are deliberately cheap string tests with no parser behind them: the
// viewer registry runs them on the file's head (its `sniff`) before it knows
// which (large, lazily loaded) viewer the file needs.

import { extensionOf } from '@rag-system/ui-kit/utils/fileExtensions';

export type KicadKind = 'pcb' | 'sch' | 'symlib' | 'footprint' | 'netlist' | 'project';

const RE = {
    pcb: /^[\s\r\n]*\(\s*kicad_pcb\b/,
    schSexpr: /^[\s\r\n]*\(\s*kicad_sch\b/,
    schLegacy: /EESchema Schematic File/,
    symSexpr: /^[\s\r\n]*\(\s*kicad_symbol_lib\b/,
    symLegacy: /EESchema-LIBRARY/,
    footprint: /^[\s\r\n]*\(\s*(module|footprint)\b/,
    netlist: /^[\s\r\n]*\(\s*export\b/,
    legacyProject: /^\s*(update=|version=|last_client=|\[(general|eeschema|pcbnew|cvpcb)\])/m,
};

/** Extensions that can only be KiCad, so a malformed file is still reported as such. */
const OWNED: Record<string, KicadKind> = {
    kicad_pcb: 'pcb',
    kicad_sch: 'sch',
    kicad_sym: 'symlib',
    kicad_mod: 'footprint',
    kicad_pro: 'project',
    kicad_prl: 'project',
};

/** Extensions shared with other tools: only claimed when the content agrees. */
const AMBIGUOUS = new Set(['sch', 'sym', 'lib', 'net', 'mod', 'brd', 'pro']);

export function sniffKicad(name: string, text: string): KicadKind | null {
    const head = text.slice(0, 4000);
    const ext = extensionOf(name);

    // Content wins: a `.txt` copy of a board is still a board.
    if (RE.pcb.test(head)) return 'pcb';
    if (RE.schSexpr.test(head) || RE.schLegacy.test(head)) return 'sch';
    if (RE.symSexpr.test(head) || RE.symLegacy.test(head)) return 'symlib';
    if (RE.netlist.test(head)) return 'netlist';
    // A footprint and a board both start with an S-expression, so this is checked
    // after the more specific tags above.
    if ((ext === 'kicad_mod' || ext === 'mod') && RE.footprint.test(head)) return 'footprint';

    const owned = OWNED[ext];
    if (owned) {
        // `.kicad_pro` is JSON, not an S-expression; accept it on a shape check.
        if (owned === 'project') return /^[\s\r\n]*\{/.test(head) ? 'project' : null;
        return owned;
    }
    // KiCad 4 and 5 wrote the project as a plain `.pro` INI file.
    if (ext === 'pro' && RE.legacyProject.test(head)) return 'project';
    if (AMBIGUOUS.has(ext)) return null;
    return null;
}

/**
 * Autodesk EAGLE's pre-v6 binary format.
 *
 * Those files are a run of 24-byte records opening with the one that starts a
 * drawing, so the first two bytes are enough to tell them apart from anything
 * text-shaped — which is what the caller needs before it decodes the bytes.
 */
export function looksLikeEagleBin(bytes: Uint8Array): boolean {
    return bytes.length >= 24 && bytes[0] === 0x10 && (bytes[1] & 0x7f) === 0x00;
}

/** Autodesk EAGLE XML, file format v6 and later. */
export function looksLikeEagle(src: string): boolean {
    return /<eagle[\s>]/i.test(src.slice(0, 4000));
}

/** Heuristic: does this text look like an xschem schematic/symbol? */
export function looksLikeXschem(src: string): boolean {
    const head = src.slice(0, 4000);
    if (/^\s*v\s*\{\s*xschem/m.test(head)) return true;
    return /^[NCBLTPA]\s+-?\d/m.test(head) && !/<\?xml|EESchema|\(kicad_sch/.test(head);
}

/** True when the text looks like it came from a binary file rather than an ECAD source. */
export function looksBinary(text: string): boolean {
    const head = text.slice(0, 2000);
    let ctrl = 0;
    for (let i = 0; i < head.length; i++) {
        const c = head.charCodeAt(i);
        if (c === 0 || c === 0xfffd) return true;
        if (c < 9 || (c > 13 && c < 32)) ctrl++;
    }
    return head.length > 0 && ctrl / head.length > 0.05;
}
