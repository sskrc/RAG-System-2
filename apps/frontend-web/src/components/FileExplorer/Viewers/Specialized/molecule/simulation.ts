/**
 * The molecular-dynamics and quantum-chemistry formats the molecule viewer
 * reads in addition to the structure files (`parse.ts`): one entry point that
 * answers null for every other extension.
 */
import type { MoleculeFile } from './model';
import { QCHEM_EXTENSIONS, parseQchemText } from './qchem';
import { TRAJECTORY_EXTENSIONS, parseTrajectory } from './trajectory';

const extOf = (filename: string): string => {
    const m = /\.([^./\\]+)$/.exec(filename);
    return m ? m[1].toLowerCase() : '';
};

/** `headOnly`: `bytes` is the head of a longer file. */
export function parseSimulationBytes(bytes: Uint8Array, filename: string, headOnly: boolean): MoleculeFile | null {
    const ext = extOf(filename);
    if (TRAJECTORY_EXTENSIONS.has(ext)) return parseTrajectory(bytes, ext, headOnly);
    if (!QCHEM_EXTENSIONS.has(ext)) return null;
    let text = new TextDecoder('utf-8').decode(bytes);
    if (headOnly) {
        const nl = text.lastIndexOf('\n');
        if (nl > 0) text = text.substring(0, nl + 1);
    }
    if (text.charCodeAt(0) === 0xfeff) text = text.substring(1);
    const file = parseQchemText(text, ext);
    if (headOnly) file.truncated = true;
    return file;
}
