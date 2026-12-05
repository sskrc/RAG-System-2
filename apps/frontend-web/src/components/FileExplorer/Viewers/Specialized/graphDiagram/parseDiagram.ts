import { gunzipSync } from 'fflate';
import { decodeText } from '../hobbyData/text';
import { parseDia } from './dia';
import { parseDitaa } from './ditaa';
import type { Scene } from './scene';
import { parseWaveDrom } from './wavedrom';

export interface ParsedDiagram {
    scene: Scene;
    /** The source as text, for the "as written" tab. */
    text: string;
    kind: 'dia' | 'wavedrom' | 'ditaa';
}

export function parseDiagramFile(bytes: Uint8Array, filename: string): ParsedDiagram {
    if (bytes.length === 0) throw new Error('empty');
    const ext = filename.slice(filename.lastIndexOf('.') + 1).toLowerCase();
    if (ext === 'dia') {
        const inflated = bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes;
        const text = decodeText(inflated);
        return { scene: parseDia(text), text, kind: 'dia' };
    }
    const text = decodeText(bytes);
    if (ext === 'ditaa') return { scene: parseDitaa(text), text, kind: 'ditaa' };
    return { scene: parseWaveDrom(text), text, kind: 'wavedrom' };
}
