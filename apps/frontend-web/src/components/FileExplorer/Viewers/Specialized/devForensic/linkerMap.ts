import { ForensicError, col, section, type Doc, type Row } from './model';

// A linker map (text): MSVC's `link /MAP`, GNU ld's `-Map`, LLD's `--Map`. The
// output sections and what each object contributed, and the symbols with their
// addresses; the text itself is the other tab.

/** Whether the head of a `.map` file is a linker map (a source map is JSON). */
export function sniffLinkerMap(head: Uint8Array): boolean {
    const text = new TextDecoder().decode(head.subarray(0, Math.min(head.length, 8192)));
    if (/^\s*[{[]/.test(text) || text.includes('\0')) return false;
    return /Publics by (?:Value|Name)|Linker script and memory map|Archive member included|Memory Configuration|^\s*VMA\s+LMA\s+Size|Preferred load address is|^\s*Start\s+Length\s+Name\s+Class/m.test(text);
}

const MAX_LINES = 400_000;

export function parseLinkerMap(text: string): { doc: Doc; raw: string } {
    const lines = text.split(/\r?\n/, MAX_LINES);
    const sections: Doc['sections'] = [];
    const summary: Array<[string, string]> = [];
    const notes: string[] = [];
    let flavor: string;
    if (/Linker script and memory map/.test(text)) {
        flavor = 'gnu';
        const rows: Row[] = [];
        const syms: Row[] = [];
        let area = '';
        let pending = '';
        let pendingTop = false;
        let inMap = false;
        const included: Row[] = [];
        let inArchive = false;
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (/^Archive member included/.test(line)) { inArchive = true; continue; }
            if (/^Discarded input sections|^Memory Configuration|^Linker script and memory map/.test(line)) { inArchive = false; inMap = /^Linker script/.test(line); continue; }
            if (inArchive) {
                const m = /^(\S.*?)\s*(?:\((.*)\))?$/.exec(line);
                const next = lines[i + 1] ?? '';
                if (m && line.trim() !== '' && /^\s+\S/.test(next)) { included.push({ cells: [line.trim(), next.trim().replace(/^\(|\)$/g, '')] }); i++; }
                continue;
            }
            if (!inMap) continue;
            // `.text  0x... 0x...` on one line, or the name alone and the numbers on the next.
            const top = /^(\.?[\w.$*-]+)(?:\s+(0x[0-9a-f]+)\s+(0x[0-9a-f]+)(?:\s+(.*))?)?$/i.exec(line);
            const sub = /^\s(\.?[\w.$*-]+)(?:\s+(0x[0-9a-f]+)\s+(0x[0-9a-f]+)(?:\s+(.*))?)?$/i.exec(line);
            const cont = /^\s+(0x[0-9a-f]+)\s+(0x[0-9a-f]+)(?:\s+(.*))?$/i.exec(line);
            const sym = /^\s{16,}(0x[0-9a-f]+)\s+(\S+)\s*$/i.exec(line);
            if (sym && !sym[2].startsWith('0x')) { syms.push({ cells: [sym[2], sym[1], area] }); continue; }
            if (top && top[2]) { area = top[1]; rows.push({ cells: [top[1], top[2], parseInt(top[3], 16), ''] }); pending = ''; continue; }
            if (top && !top[2] && line.startsWith('.')) { pending = top[1]; pendingTop = true; area = top[1]; continue; }
            if (sub && sub[2]) { rows.push({ cells: [`  ${sub[1]}`, sub[2], parseInt(sub[3], 16), sub[4] ?? ''] }); continue; }
            if (sub && !sub[2]) { pending = sub[1]; pendingTop = false; continue; }
            if (cont && pending) {
                const named = pending;
                pending = '';
                rows.push({ cells: [pendingTop ? named : `  ${named}`, cont[1], parseInt(cont[2], 16), cont[3] ?? ''] });
            }
        }
        sections.push(section('mapSections', [col('name', { mono: true }), col('address', { mono: true }), col('size', { num: true }), col('object', { mono: true })], rows));
        sections.push(section('symbols', [col('name', { mono: true }), col('address', { mono: true }), col('section', { mono: true })], syms));
        if (included.length > 0) sections.push(section('included', [col('archiveMember', { mono: true }), col('referencedBy', { mono: true })], included));
        const mem = lines.findIndex(l => /^Memory Configuration/.test(l));
        if (mem >= 0) summary.push(['entries', String(rows.length)]);
    } else if (/Publics by (?:Value|Name)|^\s*Start\s+Length\s+Name\s+Class/m.test(text)) {
        flavor = 'msvc';
        const secs: Row[] = [];
        const pubs: Row[] = [];
        let mode: '' | 'sections' | 'publics' = '';
        for (const line of lines) {
            if (/^\s*Start\s+Length\s+Name\s+Class/.test(line)) { mode = 'sections'; continue; }
            if (/Publics by (?:Value|Name)/.test(line)) { mode = 'publics'; continue; }
            if (/^\s*(?:entry point at|Static symbols|FIXUPS:)/i.test(line)) { mode = ''; continue; }
            if (/^\s*Timestamp is\s+(\S+)\s+\((.*)\)/.test(line)) { summary.push(['timestamp', /\((.*)\)/.exec(line)![1]]); continue; }
            if (/^\s*Preferred load address is\s+(\S+)/.test(line)) { summary.push(['imageBase', /is\s+(\S+)/.exec(line)![1]]); continue; }
            if (mode === 'sections') {
                const m = /^\s*([0-9a-f]{4}:[0-9a-f]{8})\s+([0-9a-f]{8})H\s+(\S+)\s+(\S+)/i.exec(line);
                if (m) secs.push({ cells: [m[3], m[1], parseInt(m[2], 16), m[4]] });
            } else if (mode === 'publics') {
                const m = /^\s*([0-9a-f]{4}:[0-9a-f]{8})\s+(\S+)\s+([0-9a-f]{8,16})\s+(?:f\s+)?(?:i\s+)?(\S+)\s*$/i.exec(line);
                if (m) pubs.push({ cells: [m[2], m[1], `0x${m[3]}`, m[4]] });
            }
        }
        sections.push(section('mapSections', [col('name', { mono: true }), col('address', { mono: true }), col('size', { num: true }), col('class')], secs));
        sections.push(section('publics', [col('name', { mono: true }), col('address', { mono: true }), col('rva', { mono: true }), col('object', { mono: true })], pubs));
    } else if (/^\s*VMA\s+LMA\s+Size/m.test(text)) {
        flavor = 'lld';
        const rows: Row[] = [];
        for (const line of lines) {
            const m = /^\s*([0-9a-f]+)\s+([0-9a-f]+)\s+([0-9a-f]+)\s+(\d+)( +)(\S.*)$/i.exec(line);
            if (!m) continue;
            const indent = m[5].length - 1;
            rows.push({ cells: [`${' '.repeat(Math.min(indent, 24))}${m[6]}`, `0x${m[1]}`, parseInt(m[3], 16), m[4]] });
        }
        sections.push(section('mapSections', [col('name', { mono: true }), col('address', { mono: true }), col('size', { num: true }), col('align', { num: true })], rows));
    } else {
        throw new ForensicError('notLinkerMap');
    }
    if (lines.length >= MAX_LINES) notes.push('headOnly');
    return { doc: { format: `map.${flavor}`, summary, sections: sections.filter(s => s.total > 0), notes }, raw: text };
}
