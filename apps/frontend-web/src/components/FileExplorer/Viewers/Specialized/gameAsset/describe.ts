// The report viewer's dispatch: which parser reads which extension.

import { fail, readAll, utf8, type Io } from './binary';
import { parseGodotProject, parseGodotScene } from './godot';
import { parseGodotBinary } from './godotBinary';
import { describePatch } from './patch';
import { describeReplay } from './replay';
import type { Report } from './report';
import { formatVmt } from './source';
import { describeOva, describeOvf, describeVbox, describeVhdx, describeVmx } from './vm';

const MAX_TEXT = 64 * 1024 * 1024;
const MAX_BINARY = 256 * 1024 * 1024;

export async function describeGameFile(io: Io, filename: string): Promise<Report> {
    const ext = filename.toLowerCase().split('.').pop() ?? '';
    switch (ext) {
        case 'tscn': case 'tres': return parseGodotScene(utf8(await readAll(io, MAX_TEXT)));
        case 'godot': return parseGodotProject(utf8(await readAll(io, MAX_TEXT)));
        case 'scn': return parseGodotBinary(await readAll(io, MAX_BINARY));
        case 'vmt': {
            const text = utf8(await readAll(io, MAX_TEXT));
            return { summary: 'VMT', sections: [{ kind: 'text', text: formatVmt(text) }], source: text };
        }
        case 'ips': case 'bps': case 'ups': case 'ppf': case 'xdelta': case 'vcdiff': return describePatch(await readAll(io, MAX_BINARY));
        case 'fm2': case 'bk2': case 'smv': case 'vbm': case 'm64': case 'lmp': return describeReplay(io, filename);
        case 'ovf': return describeOvf(io);
        case 'ova': return describeOva(io);
        case 'vmx': return describeVmx(utf8(await readAll(io, MAX_TEXT)));
        case 'vbox': return describeVbox(utf8(await readAll(io, MAX_TEXT)));
        case 'vhdx': return describeVhdx(io);
        default: return fail(`unknown format .${ext}`);
    }
}
