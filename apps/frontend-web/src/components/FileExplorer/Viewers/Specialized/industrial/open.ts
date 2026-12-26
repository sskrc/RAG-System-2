// One entry point: the file's name picks the reader, and a reader gets the bytes (or the text) it needs.
// Only the ROS bag reads more than the head: its index is at the end of the file.

import { fetchHead, readRange } from '../../../../../lib/rangeBuffer';
import { parseIntLib, parsePcbDoc, parsePrjPcb, parseSchDoc } from './altium';
import { parseL5k, parseL5x, parsePlcOpen } from './plc';
import { parseMdl, parseSlx } from './simulink';
import { parseModelica } from './modelica';
import { parseRobotProgram } from './robot';
import { bagIndexPosition, parseBag } from './rosbag';
import { parseXtce } from './xtce';
import { IndustrialError, type IndustrialDoc } from './types';

const MAX_BYTES = 128 * 1024 * 1024;
const MAX_BAG_INDEX = 64 * 1024 * 1024;
/** The bag header record is padded to 4096 bytes after the magic line. */
const BAG_HEAD = 4096 + 64;

export interface Opened {
    doc: IndustrialDoc;
    /** The file is longer than what was read. */
    truncated: boolean;
}

const extOf = (filename: string): string => (filename.split('.').pop() ?? '').toLowerCase();

function decodeText(bytes: Uint8Array): string {
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        return new TextDecoder('windows-1252').decode(bytes);
    }
}

export async function openIndustrial(url: string, filename: string, signal: AbortSignal): Promise<Opened> {
    const ext = extOf(filename);
    if (ext === 'bag') {
        const head = await fetchHead(url, BAG_HEAD, { signal });
        const indexPos = bagIndexPosition(head.bytes);
        if (!indexPos) return { doc: parseBag(head.bytes, null, head.totalBytes), truncated: false };
        const read = await readRange(url, indexPos, indexPos + MAX_BAG_INDEX, { signal });
        return { doc: parseBag(head.bytes, read.bytes, head.totalBytes ?? (read.offset === indexPos ? indexPos + read.bytes.length : null)), truncated: false };
    }
    const head = await fetchHead(url, MAX_BYTES, { signal });
    const bytes = head.bytes;
    const text = () => decodeText(bytes);
    let doc: IndustrialDoc;
    switch (ext) {
        case 'schdoc': doc = parseSchDoc(bytes); break;
        case 'pcbdoc': doc = parsePcbDoc(bytes); break;
        case 'prjpcb': doc = parsePrjPcb(bytes); break;
        case 'intlib': doc = parseIntLib(bytes); break;
        case 'l5x': doc = parseL5x(text()); break;
        case 'l5k': doc = parseL5k(text()); break;
        case 'plcopen': doc = parsePlcOpen(text()); break;
        case 'jbi': case 'src': case 'mod': case 'ls': doc = parseRobotProgram(ext, text()); break;
        case 'slx': doc = parseSlx(bytes); break;
        case 'mdl': doc = parseMdl(text()); break;
        case 'mo': doc = parseModelica(text()); break;
        case 'xtce': case 'ccsds': doc = parseXtce(text()); break;
        default: throw new IndustrialError('UNSUPPORTED', ext);
    }
    return { doc, truncated: head.truncated };
}
