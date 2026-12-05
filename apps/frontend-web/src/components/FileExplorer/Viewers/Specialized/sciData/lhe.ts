/**
 * Les Houches Event files (LHE): the `<init>` block (beams, processes) and
 * the `<event>` blocks, each with its particle table and a mother → daughter
 * graph. Events are cut out of the text first and parsed when selected.
 */
import { DOT_HEAD, MAX_GRAPH_NODES, q } from './dot';
import { makeTable, SCI_LIMITS, SciError, sig, type SciContent, type SciDoc, type SciItem, type SciView } from './model';
import { pdgName } from './pdg';

const dataLines = (block: string) => block.split(/\r?\n/).map(l => l.replace(/#.*/, '').trim()).filter(Boolean);

interface LheParticle { id: number; status: number; m1: number; m2: number; c1: number; c2: number; p: number[]; life: number; spin: number }

function eventParticles(body: string): { header: string[]; ps: LheParticle[] } {
    const lines = dataLines(body.replace(/<[^>]*>[\s\S]*?<\/[^>]*>/g, ''));
    const header = (lines[0] ?? '').split(/\s+/);
    const nup = Number.parseInt(header[0], 10);
    const ps: LheParticle[] = [];
    for (let i = 1; i <= nup && i < lines.length; i++) {
        const t = lines[i].split(/\s+/).map(Number);
        if (t.length < 13) break;
        ps.push({ id: t[0], status: t[1], m1: t[2], m2: t[3], c1: t[4], c2: t[5], p: t.slice(6, 11), life: t[11], spin: t[12] });
    }
    return { header, ps };
}

function graph(ps: LheParticle[]): string | undefined {
    if (ps.length === 0 || ps.length > MAX_GRAPH_NODES) return undefined;
    const lines = [`digraph lhe { ${DOT_HEAD}`];
    ps.forEach((p, i) => {
        lines.push(`n${i} [shape=box, label=${q(pdgName(p.id))}${p.status === 1 ? ', style=bold' : p.status === -1 ? ', style=dashed' : ''}];`);
        for (const m of new Set([p.m1, p.m2].filter(x => x > 0 && x <= ps.length))) lines.push(`n${m - 1} -> n${i};`);
    });
    lines.push('}');
    return lines.join('\n');
}

export function parseLhe(text: string, truncated: boolean): SciDoc {
    if (!/<LesHouchesEvents/i.test(text.substring(0, 4096))) throw new SciError('not an LHE file');
    const version = /<LesHouchesEvents[^>]*version\s*=\s*["']([^"']+)["']/i.exec(text)?.[1] ?? '';
    const init = /<init[^>]*>([\s\S]*?)<\/init>/i.exec(text)?.[1] ?? '';
    const views: SciView[] = [];
    const meta: SciDoc['meta'] = [];
    if (version) meta.push(['version', version]);
    const il = dataLines(init);
    if (il.length > 0) {
        const h = il[0].split(/\s+/);
        const nproc = Number.parseInt(h[9], 10) || 0;
        meta.push(['beams', `${pdgName(Number(h[0]))} / ${pdgName(Number(h[1]))}`], ['beamEnergies', `${h[2]} / ${h[3]} GeV`], ['weighting', h[8] ?? '']);
        views.push({
            key: 'init', label: 'init',
            content: {
                tables: [makeTable('', ['@process', '@crossSection', '@error', '@maxWeight'],
                    il.slice(1, 1 + nproc).map(l => { const t = l.split(/\s+/); return [t[3] ?? '', t[0] ?? '', t[1] ?? '', t[2] ?? '']; }))],
            },
        });
    }
    const starts: [number, number][] = [];
    const re = /<event[^>]*>([\s\S]*?)<\/event>/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null && starts.length < SCI_LIMITS.maxItems) starts.push([m.index + m[0].indexOf('>') + 1, m.index + m[0].length - '</event>'.length]);
    if (starts.length === 0) throw new SciError('no events');
    meta.push(['events', String(starts.length)]);
    const rows: string[][] = [];
    const items: SciItem[] = starts.map(([a, b], k) => {
        const firstLine = dataLines(text.substring(a, Math.min(b, a + 400)))[0] ?? '';
        const h = firstLine.split(/\s+/);
        rows.push([String(k + 1), h[0] ?? '', h[1] ?? '', h[2] ?? '', h[3] ?? '']);
        return {
            label: `${k + 1} (${h[0] ?? '?'})`,
            build: (): SciContent => {
                const { header, ps } = eventParticles(text.substring(a, b));
                const table = makeTable('', ['#', '@particle', '@status', '@mother1', '@mother2', '@color1', '@color2', 'px', 'py', 'pz', 'E', 'm', '@lifetime', '@spin'],
                    ps.map((p, i) => [String(i + 1), `${pdgName(p.id)} (${p.id})`, String(p.status), String(p.m1), String(p.m2), String(p.c1), String(p.c2),
                        sig(p.p[0]), sig(p.p[1]), sig(p.p[2]), sig(p.p[3]), sig(p.p[4]), sig(p.life), sig(p.spin)]));
                const dot = graph(ps);
                const note = header.length >= 6 ? { key: 'lheEvent', values: { process: header[1], weight: header[2], scale: header[3] } } : undefined;
                return { tables: [table], dot, note };
            },
        };
    });
    views.push({ key: 'overview', label: 'overview', content: { tables: [makeTable('', ['@event', '@particles', '@process', '@weight', '@scale'], rows)] } });
    views.push({ key: 'events', label: 'events', items });
    return { format: 'lhe', title: '', meta, views, truncated };
}
