/**
 * SUSY Les Houches Accord files: `BLOCK` tables of parameters and `DECAY`
 * tables of branching ratios, each entry with its trailing comment.
 */
import { makeTable, SciError, type SciDoc, type SciTable } from './model';
import { pdgName } from './pdg';

const isNumber = (s: string) => /^[+-]?(\d+\.?\d*|\.\d+)([eEdD][+-]?\d+)?$/.test(s);
const isInt = (s: string) => /^[+-]?\d+$/.test(s);

interface Block { name: string; q: string; rows: { idx: string[]; value: string; comment: string }[] }
interface Decay { pdg: number; width: string; comment: string; rows: { br: string; nda: string; ids: number[]; comment: string }[] }

function split(line: string): [string, string] {
    const i = line.indexOf('#');
    return i < 0 ? [line, ''] : [line.substring(0, i), line.substring(i + 1).trim()];
}

export function parseSlha(text: string): SciDoc {
    const blocks: Block[] = [];
    const decays: Decay[] = [];
    let cur: Block | Decay | null = null;
    for (const raw of text.split(/\r?\n/)) {
        const [body, comment] = split(raw);
        const t = body.trim().split(/\s+/).filter(Boolean);
        if (t.length === 0) continue;
        const key = t[0].toUpperCase();
        if (key === 'BLOCK' && t[1]) {
            const qm = /Q\s*=\s*(\S+)/i.exec(body);
            cur = { name: t[1].toUpperCase(), q: qm ? qm[1] : '', rows: [] };
            blocks.push(cur);
        } else if (key === 'DECAY' && isInt(t[1] ?? '')) {
            cur = { pdg: Number.parseInt(t[1], 10), width: t[2] ?? '', comment, rows: [] };
            decays.push(cur);
        } else if (cur && 'pdg' in cur) {
            if (t.length >= 3 && isNumber(t[0]) && isInt(t[1])) {
                cur.rows.push({ br: t[0], nda: t[1], ids: t.slice(2).filter(isInt).map(Number), comment });
            }
        } else if (cur) {
            // Numbers only: indices then the value. A text value follows its integer indices.
            if (t.every(isNumber)) cur.rows.push({ idx: t.slice(0, -1), value: t[t.length - 1], comment });
            else {
                let k = 0;
                while (k < t.length - 1 && isInt(t[k])) k++;
                cur.rows.push({ idx: t.slice(0, k), value: t.slice(k).join(' '), comment });
            }
        }
    }
    if (blocks.length === 0 && decays.length === 0) throw new SciError('no BLOCK or DECAY');

    const blockTables: SciTable[] = blocks.map(b => {
        const dims = Math.max(0, ...b.rows.map(r => r.idx.length));
        const idxHead = ['i', 'j', 'k', 'l'].slice(0, dims);
        const tb = makeTable(b.q ? `${b.name}  Q = ${b.q}` : b.name, [...idxHead, '@value', '@comment'],
            b.rows.map(r => [...Array.from({ length: dims }, (_, k) => r.idx[k] ?? ''), r.value, r.comment]));
        return tb;
    });
    const decayTables: SciTable[] = decays.map(d => makeTable(
        `${pdgName(d.pdg)} (${d.pdg})  Γ = ${d.width} GeV`,
        ['@br', '@nda', '@daughters', '@comment'],
        d.rows.map(r => [r.br, r.nda, r.ids.map(pdgName).join(' '), r.comment]),
    ));
    const views: SciDoc['views'] = [];
    if (blockTables.length) views.push({ key: 'blocks', label: 'blocks', content: { tables: blockTables } });
    if (decayTables.length) views.push({ key: 'decays', label: 'decays', content: { tables: decayTables } });
    const meta: SciDoc['meta'] = [['blocks', String(blocks.length)], ['decays', String(decays.length)]];
    const spinfo = blocks.find(b => b.name === 'SPINFO');
    for (const r of spinfo?.rows ?? []) {
        if (r.idx[0] === '1') meta.push(['spectrumCalculator', r.value]);
        if (r.idx[0] === '2') meta.push(['calculatorVersion', r.value]);
    }
    return { format: 'slha', title: '', meta, views, truncated: false };
}
