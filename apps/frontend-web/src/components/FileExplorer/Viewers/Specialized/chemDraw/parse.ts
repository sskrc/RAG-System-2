/**
 * Bytes → ChemFile: one entry per thing the file holds (a page, a reaction,
 * a SMILES line), each building its drawing only when it is shown.
 */
import { composeReaction, parseRxn } from './molfile';
import { parseCdxml } from './cdxml';
import { parseCdx } from './cdx';
import { parseMrv } from './mrv';
import { parseSmiles } from './smiles';
import { parseInchi } from './inchi';
import { layoutGraph } from './layout';
import { prepareDrawing, type Drawing, type PreparedDrawing } from './model';

export type ChemFormat = 'cdxml' | 'cdx' | 'mrv' | 'rxn' | 'smiles' | 'inchi';

export interface ChemEntry {
    /** The file's own name for it (a SMILES line's name); empty when it has none. */
    label: string;
    /** Facts about it: [i18n key under `preview.chemDrawing.f_`, value]. */
    fields: [string, string][];
    /** The picture; null when the entry has no structure to draw (an InChI without a skeleton). */
    build: () => PreparedDrawing | null;
}

export interface ChemFile {
    format: ChemFormat;
    entries: ChemEntry[];
    /** Only the first lines of a long list were read. */
    truncated: boolean;
    /** The drawing is a skeleton: the format has no bond orders (InChI). */
    skeleton: boolean;
}

export const CHEM_LIMITS = { maxBytes: 32 * 1024 * 1024, maxLines: 5000 } as const;

const formatOf = (filename: string): ChemFormat | null => {
    const ext = /\.([^./\\]+)$/.exec(filename)?.[1].toLowerCase();
    switch (ext) {
        case 'cdxml': return 'cdxml';
        case 'cdx': return 'cdx';
        case 'mrv': return 'mrv';
        case 'rxn': return 'rxn';
        case 'smiles': case 'smi': return 'smiles';
        case 'inchi': return 'inchi';
        default: return null;
    }
};

const prepared = (build: () => Drawing) => () => prepareDrawing(build());

function listLines(text: string): string[] {
    return text.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
}

function smilesEntries(text: string): ChemFile {
    let lines = listLines(text);
    if (/^smiles\b/i.test(lines[0] ?? '')) lines = lines.slice(1);
    const truncated = lines.length > CHEM_LIMITS.maxLines;
    const entries: ChemEntry[] = lines.slice(0, CHEM_LIMITS.maxLines).map(line => {
        const [smiles, ...rest] = line.split(/\s+/);
        const name = rest.join(' ');
        return {
            label: name,
            fields: [['smiles', smiles]],
            build: prepared(() => layoutGraph(parseSmiles(smiles))),
        };
    });
    if (entries.length === 0) throw new Error('no molecules');
    // The first line is parsed now so a file that is not SMILES fails here, not in the list.
    entries[0].build();
    return { format: 'smiles', entries, truncated, skeleton: false };
}

function inchiEntries(text: string): ChemFile {
    const lines = listLines(text);
    const truncated = lines.length > CHEM_LIMITS.maxLines;
    const entries: ChemEntry[] = lines.slice(0, CHEM_LIMITS.maxLines).map(line => {
        const [inchi, ...rest] = line.split(/\s+/);
        const info = parseInchi(inchi);
        const fields: [string, string][] = [['inchi', inchi], ['formula', info.formula]];
        for (const [name, value] of info.layers) fields.push([`layer_${name}`, value]);
        return {
            label: rest.join(' '),
            fields,
            build: info.graph ? prepared(() => layoutGraph(info.graph!)) : () => null,
        };
    });
    if (entries.length === 0) throw new Error('no molecules');
    return { format: 'inchi', entries, truncated, skeleton: true };
}

export function parseChem(bytes: Uint8Array, filename: string, headOnly: boolean): ChemFile {
    const format = formatOf(filename);
    if (!format) throw new Error('unsupported');
    if (format === 'cdx') {
        if (headOnly) throw new Error('too large');
        const pages = parseCdx(bytes);
        return {
            format, truncated: false, skeleton: false,
            entries: pages.map(d => ({ label: '', fields: [], build: prepared(() => d) })),
        };
    }
    let text = new TextDecoder('utf-8').decode(bytes);
    if (text.charCodeAt(0) === 0xfeff) text = text.substring(1);
    switch (format) {
        case 'smiles': return smilesEntries(text);
        case 'inchi': return inchiEntries(text);
        case 'cdxml': {
            if (headOnly) throw new Error('too large');
            return {
                format, truncated: false, skeleton: false,
                entries: parseCdxml(text).map(d => ({ label: '', fields: [], build: prepared(() => d) })),
            };
        }
        case 'mrv': {
            if (headOnly) throw new Error('too large');
            const d = parseMrv(text);
            return { format, truncated: false, skeleton: false, entries: [{ label: '', fields: [], build: prepared(() => d) }] };
        }
        case 'rxn': {
            const parts = parseRxn(text);
            return {
                format, truncated: false, skeleton: false,
                entries: [{
                    label: '',
                    fields: [
                        ['reactants', String(parts.reactants.length)],
                        ['products', String(parts.products.length)],
                        ...(parts.agents.length ? [['agents', String(parts.agents.length)] as [string, string]] : []),
                    ],
                    build: prepared(() => composeReaction(parts)),
                }],
            };
        }
        default: throw new Error('unsupported');
    }
}

