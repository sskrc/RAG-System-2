/**
 * Bytes → MoleculeFile: decide the format (content first, extension as the
 * tie-breaker) and refuse what is not a structure file at all.
 *
 * `.pdb` is also Microsoft's debug-symbol file ("Microsoft C/C++ MSF 7.00"),
 * which lands here far more often than a protein does on a developer's disk,
 * so that case gets its own message.
 */
import { LIMITS, MoleculeError, type MoleculeFile } from './model';
import { parsePdb } from './pdb';
import { parseCif } from './cif';
import { parseSdf } from './mol';
import { parseMol2 } from './mol2';
import { parseGro } from './gro';
import { parsePw, parseVasp, parseXsf } from './crystal';

const ascii = (bytes: Uint8Array, n: number) => {
    let s = '';
    for (let i = 0; i < Math.min(n, bytes.length); i++) s += String.fromCharCode(bytes[i]);
    return s;
};

/** Is this the MSVC program database that shares the `.pdb` extension? */
function isMsfPdb(bytes: Uint8Array): boolean {
    const head = ascii(bytes, 64);
    return head.startsWith('Microsoft C/C++ MSF') || head.startsWith('Microsoft C/C++ program database');
}

function hasNul(bytes: Uint8Array): boolean {
    const n = Math.min(bytes.length, 8192);
    for (let i = 0; i < n; i++) if (bytes[i] === 0) return true;
    return false;
}

type Kind = 'pdb' | 'pqr' | 'cif' | 'sdf' | 'mol' | 'mol2' | 'gro' | 'vasp' | 'xdatcar' | 'xsf' | 'pw';

/** Format from the text, or null when nothing is recognisable. */
export function sniffText(text: string): Kind | null {
    const head = text.substring(0, 65536);
    if (/^@<TRIPOS>/m.test(head)) return 'mol2';
    if (/^\s*data_\S+/m.test(head) && /^_|^loop_/m.test(head)) return 'cif';
    const lines = head.split(/\r?\n/, 6);
    if (lines.length >= 4 && /V[23]000/.test(lines[3] ?? '')) return /^\$\$\$\$/m.test(head) ? 'sdf' : 'mol';
    if (/^\$\$\$\$/m.test(head)) return 'sdf';
    if (/^(ATOM {2}|HETATM|HEADER|CRYST1|MODEL )/m.test(head)) return 'pdb';
    if (lines.length >= 3 && /^\s*\d+\s*$/.test(lines[1] ?? '') && /^\s*\d+\s*\S+\s+\S+\s+\d*\s*-?\d+\.\d+/.test(lines[2] ?? '')) return 'gro';
    return null;
}

const fromExt = (ext: string): Kind | null => {
    switch (ext) {
        case 'pdb': case 'ent': return 'pdb';
        case 'pqr': return 'pqr';
        case 'cif': case 'mmcif': return 'cif';
        case 'sdf': return 'sdf';
        case 'mol': return 'mol';
        case 'mol2': return 'mol2';
        case 'gro': return 'gro';
        case 'vasp': case 'poscar': case 'contcar': return 'vasp';
        case 'xdatcar': return 'xdatcar';
        case 'xsf': case 'axsf': return 'xsf';
        case 'pw': return 'pw';
        default: return null;
    }
};

/** Crystal files are often named whole (`POSCAR`, `XDATCAR`), with no extension. */
const WHOLE_NAMES = new Set(['poscar', 'contcar', 'xdatcar']);

function extOf(filename: string): string {
    const base = (filename.split('/').pop() ?? '').toLowerCase();
    if (WHOLE_NAMES.has(base)) return base;
    const m = /\.([^./\\]+)$/.exec(filename);
    return m ? m[1].toLowerCase() : '';
}

export function parseMoleculeText(text: string, ext: string, truncatedBytes = false): MoleculeFile {
    const byExt = fromExt(ext);
    const sniffed = sniffText(text);
    // The content wins when it clearly says something else; a PQR written
    // with PDB records still sniffs as 'pdb', so the extension keeps it PQR.
    let kind: Kind | null = byExt;
    // The crystal formats have no header of their own to sniff, and a POSCAR's
    // numbers can pass for a GRO's.
    const crystal = byExt === 'vasp' || byExt === 'xdatcar' || byExt === 'xsf' || byExt === 'pw';
    const family = (k: Kind | null) => (k === 'pqr' ? 'pdb' : k === 'mol' ? 'sdf' : k);
    if (!crystal && sniffed && family(sniffed) !== family(byExt)) kind = sniffed;
    if (!kind) throw new MoleculeError('badFormat');
    let file: MoleculeFile;
    switch (kind) {
        case 'pdb': file = parsePdb(text); break;
        case 'pqr': file = parsePdb(text, true); break;
        case 'cif': file = parseCif(text); break;
        case 'sdf': file = parseSdf(text); break;
        case 'mol': file = parseSdf(text, true); break;
        case 'mol2': file = parseMol2(text); break;
        case 'gro': file = parseGro(text); break;
        case 'vasp': file = parseVasp(text, false); break;
        case 'xdatcar': file = parseVasp(text, true); break;
        case 'xsf': file = parseXsf(text); break;
        case 'pw': file = parsePw(text); break;
    }
    if (truncatedBytes) file.truncated = true;
    return file;
}

/** `headOnly`: `buf` is the head of a longer file (the caller read only that much). */
export function parseMoleculeBytes(buf: ArrayBuffer, filename: string, headOnly = false): MoleculeFile {
    const bytes = new Uint8Array(buf);
    const ext = extOf(filename);
    if (isMsfPdb(bytes)) throw new MoleculeError('notPdb');
    if (hasNul(bytes)) throw new MoleculeError(ext === 'pdb' ? 'notPdb' : 'binary');
    const cut = headOnly || bytes.length > LIMITS.maxBytes;
    let text = new TextDecoder('utf-8').decode(cut ? bytes.subarray(0, LIMITS.maxBytes) : bytes);
    if (cut) {
        // Do not hand a parser half a line.
        const nl = text.lastIndexOf('\n');
        if (nl > 0) text = text.substring(0, nl + 1);
    }
    if (text.charCodeAt(0) === 0xfeff) text = text.substring(1);
    try {
        return parseMoleculeText(text, ext, cut);
    } catch (e) {
        // A `.pdb` that is text but has no PDB records: still the wrong kind of file.
        if (e instanceof MoleculeError && ext === 'pdb' && (e.code === 'noAtoms' || e.code === 'badFormat') && !sniffText(text)) {
            throw new MoleculeError('notPdb');
        }
        throw e;
    }
}
