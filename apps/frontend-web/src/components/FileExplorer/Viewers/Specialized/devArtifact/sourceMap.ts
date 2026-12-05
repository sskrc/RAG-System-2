import { FormatError, asArray, asRecord, clip, num, section, str, type DocModel, type TableRow } from './model';

// Source Map v3: the sources (with their content when it is embedded) and the
// VLQ `mappings` decoded to pairs of generated position and original position.

const B64 = new Int8Array(128).fill(-1);
'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'.split('').forEach((c, i) => { B64[c.charCodeAt(0)] = i; });

/** Mappings read at most; the rest are counted by the generated lines. */
const MAX_MAPPINGS = 400_000;
/** Mappings listed in the table. */
const LISTED = 2000;

export interface Mapping {
    genLine: number;
    genCol: number;
    source: number;
    line: number;
    col: number;
    name: number;
}

export interface DecodedMappings {
    mappings: Mapping[];
    /** Mappings per source index. */
    perSource: Map<number, number>;
    generatedLines: number;
    truncated: boolean;
}

/** Decode the `mappings` string. A segment has 1, 4 or 5 fields, each a base64 VLQ delta. */
function decodeMappings(text: string): DecodedMappings {
    const mappings: Mapping[] = [];
    const perSource = new Map<number, number>();
    let line = 0; let col = 0; let src = 0; let srcLine = 0; let srcCol = 0; let name = 0;
    let truncated = false;
    const fields: number[] = [];
    let value = 0; let shift = 0;
    const flush = () => {
        const n = fields.length;
        if (n === 0) return;
        col += fields[0];
        if (n >= 4) {
            src += fields[1]; srcLine += fields[2]; srcCol += fields[3];
            if (n >= 5) name += fields[4];
            if (mappings.length < MAX_MAPPINGS) {
                mappings.push({ genLine: line, genCol: col, source: src, line: srcLine, col: srcCol, name: n >= 5 ? name : -1 });
                perSource.set(src, (perSource.get(src) ?? 0) + 1);
            } else truncated = true;
        }
        fields.length = 0;
    };
    for (let i = 0; i < text.length; i++) {
        const ch = text.charCodeAt(i);
        if (ch === 44 /* , */) { flush(); continue; }
        if (ch === 59 /* ; */) { flush(); line++; col = 0; continue; }
        const d = ch < 128 ? B64[ch] : -1;
        if (d < 0) throw new FormatError('badMappings');
        value += (d & 31) * 2 ** shift;
        if (d & 32) { shift += 5; if (shift > 35) throw new FormatError('badMappings'); continue; }
        // The lowest bit is the sign.
        const neg = value % 2 === 1;
        const mag = Math.floor(value / 2);
        fields.push(neg ? -mag : mag);
        value = 0; shift = 0;
        if (fields.length > 5) throw new FormatError('badMappings');
    }
    flush();
    return { mappings, perSource, generatedLines: line + 1, truncated };
}

export function parseSourceMap(bytes: Uint8Array): DocModel {
    let json: Record<string, unknown> | null;
    const text = new TextDecoder().decode(bytes).replace(/^\uFEFF/, '').replace(/^\)\]\}'[^\n]*\n/, '');
    try { json = asRecord(JSON.parse(text)); } catch { throw new FormatError('json'); }
    if (!json) throw new FormatError('json');
    if (Array.isArray(json.sections)) throw new FormatError('indexMap');
    if (typeof json.mappings !== 'string' || !Array.isArray(json.sources)) throw new FormatError('notSourceMap');
    const sources = asArray(json.sources).map(s => (typeof s === 'string' ? s : ''));
    const contents = asArray(json.sourcesContent);
    const names = asArray(json.names).map(str);
    const decoded = decodeMappings(json.mappings);
    const root = str(json.sourceRoot);
    const withContent = sources.filter((_, i) => typeof contents[i] === 'string').length;

    const sourceRows: TableRow[] = sources.map((s, i) => {
        const c = contents[i];
        return {
            cells: [i, root ? `${root.replace(/\/?$/, '/')}${s}` : s, typeof c === 'string' ? c.length : null, decoded.perSource.get(i) ?? 0],
            detail: typeof c === 'string' ? clip(c) : undefined,
        };
    });
    const mappingRows: TableRow[] = decoded.mappings.slice(0, LISTED).map(m => ({
        cells: [
            `${m.genLine + 1}:${m.genCol + 1}`,
            sources[m.source] ?? String(m.source),
            `${m.line + 1}:${m.col + 1}`,
            m.name >= 0 ? (names[m.name] ?? '') : '',
        ],
    }));
    mappingRows.length = Math.min(mappingRows.length, LISTED);
    const mappingSection = section('mappings', [{ key: 'generated', mono: true }, { key: 'source' }, { key: 'original', mono: true }, { key: 'symbol', mono: true }], mappingRows);
    mappingSection.total = decoded.mappings.length;

    const summary: Array<[string, string]> = [['version', String(num(json.version) || json.version)]];
    if (json.file) summary.push(['file', str(json.file)]);
    if (root) summary.push(['sourceRoot', root]);
    summary.push(['sources', String(sources.length)], ['embedded', `${withContent}/${sources.length}`], ['mappings', String(decoded.mappings.length)], ['generatedLines', String(decoded.generatedLines)], ['names', String(names.length)]);
    return {
        format: 'sourcemap',
        summary,
        sections: [
            section('sources', [{ key: 'index', num: true }, { key: 'path' }, { key: 'chars', num: true }, { key: 'mappings', num: true }], sourceRows),
            mappingSection,
            section('names', [{ key: 'name', mono: true }], names.map(n => ({ cells: [n] }))),
        ],
        notes: decoded.truncated ? ['mappingsCut'] : [],
        raw: undefined,
    };
}
