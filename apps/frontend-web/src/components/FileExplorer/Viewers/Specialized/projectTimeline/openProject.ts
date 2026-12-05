import { gunzipSync } from 'fflate';
import { parseAle } from './ale';
import { parseAls } from './als';
import { parseDawproject } from './dawproject';
import { parseEdl } from './edl';
import { parseExo } from './exo';
import { parseFcpxml } from './fcpxml';
import { parseFlp } from './flp';
import { parseMlt } from './mlt';
import type { ProjectModel } from './model';
import { parseOsp } from './osp';
import { parseOtioText, parseOtioz } from './otio';
import { parsePrproj } from './prproj';
import { parseRpp } from './rpp';
import { parseYmmp } from './ymmp';

/** Bytes of a project file read at most (compressed size on disk). */
export const MAX_PROJECT_BYTES = 128 * 1024 * 1024;

const utf8 = (bytes: Uint8Array) => new TextDecoder('utf-8').decode(bytes);

/** Ableton files are gzip, but a hand-saved or exported one can be bare XML. */
function liveXml(bytes: Uint8Array): string {
    const isGzip = bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
    return utf8(isGzip ? gunzipSync(bytes) : bytes);
}

export function openProject(bytes: Uint8Array, filename: string): ProjectModel {
    const ext = filename.toLowerCase().split('.').pop() ?? '';
    switch (ext) {
        case 'prproj': return parsePrproj(bytes);
        case 'fcpxml':
        case 'fcpxmld': return parseFcpxml(utf8(bytes));
        case 'edl': return parseEdl(utf8(bytes));
        case 'ale': return parseAle(utf8(bytes));
        case 'otio': return parseOtioText(utf8(bytes));
        case 'otioz': return parseOtioz(bytes);
        case 'ymmp': return parseYmmp(utf8(bytes));
        case 'kdenlive': return parseMlt(utf8(bytes), 'Kdenlive project');
        case 'mlt': return parseMlt(utf8(bytes), 'MLT project');
        case 'osp': return parseOsp(utf8(bytes));
        case 'als':
        case 'alc':
        case 'adg': return parseAls(liveXml(bytes), ext);
        case 'rpp': return parseRpp(utf8(bytes));
        case 'exo': return parseExo(bytes);
        case 'flp': return parseFlp(bytes);
        case 'dawproject': return parseDawproject(bytes);
        default: throw new Error(`Unsupported project file: .${ext}`);
    }
}
