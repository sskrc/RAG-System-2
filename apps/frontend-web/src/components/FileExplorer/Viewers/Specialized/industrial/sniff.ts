import { PREVIEW_SNIFF_BYTES } from '../../../utils/previewText';
import { latin1 } from './types';

// The extensions the industrial viewer shares with something else, decided on the head of the
// file: `.src` is also plain source, `.mod` a tracker module, `.mdl` Vensim's model and the
// Half-Life model, `.mo` a gettext catalog, `.ls` a listing, `.bag` a baggage file, `.ccsds` anything.

/** The extensions `sniffIndustrial` decides. */
export const INDUSTRIAL_SHARED_EXTENSIONS = ['bag', 'src', 'mod', 'ls', 'mdl', 'mo', 'ccsds'];

export function sniffIndustrial(head: Uint8Array, filename: string): boolean {
    const ext = (filename.split('.').pop() ?? '').toLowerCase();
    const text = latin1(head, 0, Math.min(head.length, PREVIEW_SNIFF_BYTES));
    switch (ext) {
        case 'bag': return text.startsWith('#ROSBAG V');
        // KUKA KRL: the `&ACCESS` / `&REL` / `&PARAM` header, or a `DEF name(` line
        case 'src': return /^\s*(?:&(?:ACCESS|REL|PARAM|COMMENT)\b|(?:GLOBAL\s+)?DEF\s+\w+\s*\()/im.test(text);
        // ABB RAPID: `MODULE name`, after the optional `%%%` header. A tracker module has "M.K." and the like at 1080.
        case 'mod': return /^\s*(?:%%%[\s\S]{0,400}?%%%\s*)?MODULE\s+\w+/im.test(text) && !text.includes('\0');
        case 'ls': return /^\s*\/PROG\s+\S+/m.test(text);
        // Simulink: `Model {` after the comment line of the R2021b text package. Vensim starts with `{UTF-8}`.
        case 'mdl': return /^\s*(?:#[^\n]*\n\s*)*(?:Model|Library)\s*\{/.test(text);
        // Modelica source, not a gettext catalog (its magic is 0x950412DE in either order, and it is full of NULs)
        case 'mo': {
            if (head.length >= 4 && ((head[0] === 0xde && head[1] === 0x12 && head[2] === 0x04 && head[3] === 0x95) || (head[0] === 0x95 && head[1] === 0x04 && head[2] === 0x12 && head[3] === 0xde))) return false;
            return !text.slice(0, 512).includes('\0') && /^\s*(?:(?:within\b[^;]*;\s*)|(?:(?:encapsulated|partial|final|expandable|operator)\s+)*(?:model|package|class|block|connector|record|function|type)\s+\w+)/m.test(text.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, ''));
        }
        case 'ccsds': return /<(?:\w+:)?SpaceSystem\b/.test(text);
        default: return true;
    }
}
