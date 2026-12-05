/** Bytes → SciDoc, by extension. */
import { SciError, type SciDoc, type SciFormat } from './model';
import { parseSbml } from './sbml';
import { parseCellml } from './cellml';
import { parseSedml } from './sedml';
import { parseOmex } from './omex';
import { parseVotable } from './votable';
import { parseHepmc } from './hepmc';
import { parseLhe } from './lhe';
import { parseSlha } from './slha';

const formatOf = (filename: string): SciFormat | null => {
    const ext = /\.([^./\\]+)$/.exec(filename)?.[1].toLowerCase();
    switch (ext) {
        case 'sbml': return 'sbml';
        case 'cellml': return 'cellml';
        case 'sedml': return 'sedml';
        case 'omex': return 'omex';
        case 'vot': case 'votable': return 'votable';
        case 'hepmc': return 'hepmc';
        case 'lhe': return 'lhe';
        case 'slha': return 'slha';
        default: return null;
    }
};

/** `truncated`: `bytes` is only the head of a longer file. */
export async function parseSci(bytes: Uint8Array, filename: string, truncated: boolean): Promise<SciDoc> {
    const format = formatOf(filename);
    if (!format) throw new SciError('unsupported');
    // A zip's directory is at its end, and an XML document is not valid cut short.
    if (truncated && format !== 'hepmc' && format !== 'lhe' && format !== 'slha') throw new SciError('tooLarge');
    if (format === 'omex') return parseOmex(bytes);
    let text = new TextDecoder('utf-8').decode(bytes);
    if (text.charCodeAt(0) === 0xfeff) text = text.substring(1);
    if (truncated) {
        // Do not hand a parser half a line.
        const nl = text.lastIndexOf('\n');
        if (nl > 0) text = text.substring(0, nl + 1);
    }
    switch (format) {
        case 'sbml': return parseSbml(text);
        case 'cellml': return parseCellml(text);
        case 'sedml': return parseSedml(text);
        case 'votable': return parseVotable(text);
        case 'hepmc': return parseHepmc(text, truncated);
        case 'lhe': return parseLhe(text, truncated);
        default: return { ...parseSlha(text), truncated };
    }
}
