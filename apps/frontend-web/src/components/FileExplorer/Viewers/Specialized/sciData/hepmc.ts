/**
 * HepMC ASCII event records (HepMC2 `IO_GenEvent` and HepMC3 `Asciiv3`): the
 * file header, an overview of the events, and for each event its particle
 * table and the decay tree (vertices as nodes, particles as edges).
 * Events are cut out of the text first and parsed when selected.
 */
import { DOT_HEAD, MAX_GRAPH_NODES, q } from './dot';
import { makeTable, SCI_LIMITS, SciError, sig, type SciContent, type SciDoc, type SciItem } from './model';
import { GRAPH } from './palette';
import { pdgName } from './pdg';

interface Particle {
    id: number;
    pdg: number;
    px: number; py: number; pz: number; e: number; m: number;
    status: number;
    /** Vertex key the particle is produced at; null for a beam particle. */
    prod: number | null;
    /** Vertex key it ends at; null for a final-state particle. */
    end: number | null;
}

const num = (s: string | undefined) => Number.parseFloat(s ?? '');

function particleTable(ps: Particle[]) {
    return makeTable('', ['@id', '@particle', '@status', 'px', 'py', 'pz', 'E', 'm', '@prodVertex', '@endVertex'],
        ps.map(p => [
            String(p.id), `${pdgName(p.pdg)} (${p.pdg})`, String(p.status), sig(p.px), sig(p.py), sig(p.pz), sig(p.e), sig(p.m),
            vertexText(p.prod), vertexText(p.end),
        ]));
}

/** Decay tree: vertices are points, particles the edges; beams and final states end in labelled boxes. */
function treeDot(ps: Particle[]): string | undefined {
    if (ps.length === 0 || ps.length > MAX_GRAPH_NODES) return undefined;
    const lines = [`digraph event { ${DOT_HEAD}`];
    const vertices = new Set<number>();
    for (const p of ps) { if (p.prod !== null) vertices.add(p.prod); if (p.end !== null) vertices.add(p.end); }
    const vk = (v: number) => `v${v < 0 ? `m${-v}` : v}`;
    for (const v of vertices) lines.push(`${vk(v)} [shape=circle, label="", width=0.12, style=filled, fillcolor="${GRAPH.vertexFill}"];`);
    
    for (const p of ps) {
        const name = pdgName(p.pdg);
        const from = p.prod === null ? `b${p.id}` : vk(p.prod);
        const to = p.end === null ? `f${p.id}` : vk(p.end);
        if (p.prod === null) lines.push(`${from} [shape=box, label=${q(name)}];`);
        if (p.end === null) lines.push(`${to} [shape=box, label=${q(name)}];`);
        // A beam particle's own box is the start, so the edge is unlabelled; a final-state box carries its name.
        const label = p.prod === null || p.end === null ? '' : name;
        lines.push(`${from} -> ${to} [${label ? `label=${q(label)}` : ''}];`);
    }
    lines.push('}');
    return lines.join('\n');
}

/** HepMC2: after a `V` line come its orphan (incoming) particles, then the ones it produces. */
function parseEvent2(lines: string[]): Particle[] {
    const particles: Particle[] = [];
    let vtx = 0;
    let orphans = 0;
    for (const l of lines) {
        const t = l.trim().split(/\s+/);
        if (t[0] === 'V') {
            vtx = Number.parseInt(t[1], 10);
            orphans = Number.parseInt(t[7], 10) || 0;
        } else if (t[0] === 'P') {
            const incoming = orphans > 0;
            if (incoming) orphans--;
            const endV = Number.parseInt(t[11], 10) || 0;
            particles.push({
                id: Number.parseInt(t[1], 10), pdg: Number.parseInt(t[2], 10),
                px: num(t[3]), py: num(t[4]), pz: num(t[5]), e: num(t[6]), m: num(t[7]), status: Number.parseInt(t[8], 10),
                prod: incoming ? null : vtx, end: incoming ? vtx : endV === 0 ? null : endV,
            });
        }
    }
    return particles;
}

/** A particle named as another's parent (positive `parent_id`) has no `V` line: the vertex between them is implied. */
const IMPLIED = 1_000_000;
const vertexText = (v: number | null): string => (v === null ? '' : v >= IMPLIED ? `p${v - IMPLIED}` : String(v));

/** HepMC3: a `P` line names its production vertex; a `V` line lists the particles that end there. */
function parseEvent3(lines: string[]): Particle[] {
    const particles = new Map<number, Particle>();
    const ends = new Map<number, number>();
    for (const l of lines) {
        const t = l.trim().split(/\s+/);
        if (t[0] === 'P') {
            const id = Number.parseInt(t[1], 10);
            const parent = Number.parseInt(t[2], 10);
            particles.set(id, {
                id, pdg: Number.parseInt(t[3], 10), px: num(t[4]), py: num(t[5]), pz: num(t[6]), e: num(t[7]), m: num(t[8]),
                status: Number.parseInt(t[9], 10), prod: parent < 0 ? parent : parent > 0 ? IMPLIED + parent : null, end: null,
            });
        } else if (t[0] === 'V') {
            const vid = Number.parseInt(t[1], 10);
            const m = /\[([^\]]*)\]/.exec(l);
            for (const s of (m?.[1] ?? '').split(',')) {
                const pid = Number.parseInt(s, 10);
                if (Number.isFinite(pid)) ends.set(pid, vid);
            }
        }
    }
    for (const p of particles.values()) if (p.prod !== null && p.prod >= IMPLIED) { const mother = particles.get(p.prod - IMPLIED); if (mother && mother.end === null) mother.end = p.prod; }
    for (const [pid, vid] of ends) { const p = particles.get(pid); if (p) p.end = vid; }
    return [...particles.values()];
}

export function parseHepmc(text: string, truncated: boolean): SciDoc {
    const lines = text.split(/\r?\n/);
    const head = lines.slice(0, 40);
    const verLine = head.find(l => l.startsWith('HepMC::Version'));
    const v3 = head.some(l => /Asciiv3/.test(l)) || /Version 3/.test(verLine ?? '');
    if (!verLine && !head.some(l => /START_EVENT_LISTING/.test(l))) throw new SciError('not a HepMC file');

    const starts: number[] = [];
    lines.forEach((l, i) => { if (l.startsWith('E ')) starts.push(i); });
    if (starts.length === 0) throw new SciError('no events');
    const capped = starts.length > SCI_LIMITS.maxItems;
    const kept = capped ? starts.slice(0, SCI_LIMITS.maxItems) : starts;

    const meta: SciDoc['meta'] = [];
    if (verLine) meta.push(['version', verLine.replace('HepMC::Version', '').trim()]);
    const unit = head.find(l => l.startsWith('U '))?.trim().split(/\s+/);
    if (unit) meta.push(['units', `${unit[1] ?? ''} / ${unit[2] ?? ''}`]);
    const xs = lines.slice(0, starts[0] + 40).find(l => l.startsWith('C '))?.trim().split(/\s+/);
    if (xs) meta.push(['crossSection', `${xs[1]} ± ${xs[2] ?? ''}`]);
    meta.push(['events', String(starts.length)]);

    const items: SciItem[] = [];
    const rows: string[][] = [];
    kept.forEach((s, k) => {
        const end = k + 1 < starts.length ? starts[k + 1] : lines.length;
        const t = lines[s].trim().split(/\s+/);
        const evnum = t[1];
        const nParticles = lines.slice(s, Math.min(end, s + 100000)).reduce((n, l) => n + (l.startsWith('P ') ? 1 : 0), 0);
        rows.push(v3 ? [evnum, t[3] ?? '', t[2] ?? ''] : [evnum, String(nParticles), t[8] ?? '']);
        items.push({
            label: `${evnum} (${nParticles})`,
            build: (): SciContent => {
                const slice = lines.slice(s, end);
                const particles = v3 ? parseEvent3(slice) : parseEvent2(slice);
                const dot = treeDot(particles);
                return {
                    tables: [particleTable(particles.slice(0, SCI_LIMITS.maxRows))].map(tb => ({ ...tb, total: particles.length })),
                    dot,
                    note: dot ? undefined : { key: 'graphTooLarge', values: { max: MAX_GRAPH_NODES } },
                };
            },
        });
    });
    return {
        format: 'hepmc', title: '', meta, truncated: truncated || capped,
        views: [
            { key: 'overview', label: 'overview', content: { tables: [makeTable('', ['@event', '@particles', '@vertices'], rows)] } },
            { key: 'events', label: 'events', items },
        ],
    };
}
