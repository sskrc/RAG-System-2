// SPICE netlists (.cir .sp .spice .spi): the elements, the nodes, the
// .model / .subckt cards and the analyses, and the connection graph.

import { CircuitError, makeTable, type CircuitDoc } from './model';
import { lines } from './text';

const ELEMENT_NAMES: Record<string, string> = {
    R: 'resistor', C: 'capacitor', L: 'inductor', V: 'voltage source', I: 'current source', D: 'diode', Q: 'BJT', M: 'MOSFET',
    J: 'JFET', K: 'coupling', X: 'subcircuit', E: 'VCVS', F: 'CCCS', G: 'VCCS', H: 'CCVS', B: 'behavioural', S: 'switch',
    W: 'switch', T: 'transmission line', U: 'device', O: 'device', Z: 'device', Y: 'device', A: 'XSPICE', N: 'device',
};

interface Element { name: string; kind: string; nodes: string[]; model: string; value: string; scope: string }

const MAX_GRAPH_ELEMENTS = 250;

/** The lines of a netlist with `+` continuations joined and comments dropped. */
function logicalLines(text: string): { title: string; cards: string[] } {
    const raw = lines(text);
    const cards: string[] = [];
    let title = '';
    let first = true;
    for (const line of raw) {
        if (first) {
            first = false;
            // The first line is the title, unless the file starts straight with a card.
            if (!line.trimStart().startsWith('.')) { title = line.replace(/^\s*\*\s*/, '').trim(); continue; }
        }
        const t = line.replace(/\s*(;|\$\s).*$/, '').trimEnd();
        if (!t.trim() || t.trimStart().startsWith('*')) continue;
        if (t.trimStart().startsWith('+') && cards.length > 0) cards[cards.length - 1] += ` ${t.trimStart().slice(1).trim()}`;
        else cards.push(t.trim());
    }
    return { title, cards };
}

const splitWords = (s: string): string[] => s.replace(/\s*=\s*/g, '=').split(/[\s,]+/).filter(Boolean);

function parseElement(card: string, scope: string): Element | null {
    const w = splitWords(card);
    const name = w[0];
    const letter = name[0].toUpperCase();
    if (!/[A-Z]/.test(letter) || !ELEMENT_NAMES[letter]) return null;
    const plain = w.slice(1).filter(x => !x.includes('='));
    const params = w.slice(1).filter(x => x.includes('='));
    const el: Element = { name, kind: ELEMENT_NAMES[letter], nodes: [], model: '', value: '', scope };
    switch (letter) {
        case 'R': case 'C': case 'L': case 'V': case 'I': case 'B': case 'W':
            el.nodes = plain.slice(0, 2); el.value = [...plain.slice(2), ...params].join(' '); break;
        case 'D': el.nodes = plain.slice(0, 2); el.model = plain[2] ?? ''; el.value = params.join(' '); break;
        case 'Q': {
            const four = plain.length >= 5 && !/^[\d.]/.test(plain[4]);
            el.nodes = plain.slice(0, four ? 4 : 3);
            el.model = plain[four ? 4 : 3] ?? '';
            el.value = [...plain.slice(four ? 5 : 4), ...params].join(' ');
            break;
        }
        case 'M': el.nodes = plain.slice(0, 4); el.model = plain[4] ?? ''; el.value = params.join(' '); break;
        case 'J': el.nodes = plain.slice(0, 3); el.model = plain[3] ?? ''; el.value = params.join(' '); break;
        case 'E': case 'G': el.nodes = plain.slice(0, 4); el.value = [...plain.slice(4), ...params].join(' '); break;
        case 'F': case 'H': el.nodes = plain.slice(0, 2); el.model = plain[2] ?? ''; el.value = [...plain.slice(3), ...params].join(' '); break;
        case 'K': el.value = plain.join(' '); break;
        case 'S': el.nodes = plain.slice(0, 4); el.model = plain[4] ?? ''; break;
        case 'T': el.nodes = plain.slice(0, 4); el.value = [...plain.slice(4), ...params].join(' '); break;
        case 'X': el.nodes = plain.slice(0, -1); el.model = plain[plain.length - 1] ?? ''; el.value = params.join(' '); break;
        default: el.nodes = plain.slice(0, 2); el.value = plain.slice(2).join(' '); break;
    }
    return el;
}

const dotId = (s: string) => `"${s.replace(/["\\]/g, '_')}"`;

export function parseSpice(text: string): CircuitDoc {
    const { title, cards } = logicalLines(text);
    const elements: Element[] = [];
    const models: string[][] = [];
    const subckts: string[][] = [];
    const analyses: string[][] = [];
    const others: string[][] = [];
    let scope = '';
    const subcktCount = new Map<string, number>();
    let control = false;
    for (const card of cards) {
        // ngspice's `.control` block is a script (`let`, `plot`, `foreach`), not circuit cards.
        if (/^\.control\b/i.test(card)) { control = true; continue; }
        if (/^\.endc\b/i.test(card)) { control = false; continue; }
        if (control) continue;
        if (card.startsWith('.')) {
            const w = splitWords(card);
            const dir = w[0].toLowerCase();
            if (dir === '.subckt' || dir === '.macro') {
                scope = w[1] ?? '';
                subckts.push([scope, w.slice(2).filter(x => !x.includes('=')).join(' '), '']);
                subcktCount.set(scope, 0);
            } else if (dir === '.ends' || dir === '.eom') scope = '';
            else if (dir === '.model') {
                const rest = card.replace(/^\.model\s+\S+\s*/i, '');
                const type = /^[A-Za-z0-9_]+/.exec(rest)?.[0] ?? '';
                models.push([w[1] ?? '', type, rest.slice(type.length).replace(/^[\s(]+|[\s)]+$/g, ''), scope]);
            } else if (['.tran', '.ac', '.dc', '.op', '.noise', '.tf', '.sens', '.pz', '.disto', '.fourier', '.four', '.step', '.meas', '.measure'].includes(dir)) analyses.push([w[0], w.slice(1).join(' ')]);
            else if (dir !== '.end') others.push([w[0], w.slice(1).join(' ')]);
            continue;
        }
        const el = parseElement(card, scope);
        if (el) { elements.push(el); if (scope) subcktCount.set(scope, (subcktCount.get(scope) ?? 0) + 1); }
    }
    if (elements.length === 0 && models.length === 0 && subckts.length === 0) throw new CircuitError('FORMAT', 'no elements');
    for (const s of subckts) s[2] = String(subcktCount.get(s[0]) ?? 0);

    const nodeUse = new Map<string, number>();
    for (const el of elements) for (const n of el.nodes) nodeUse.set(n, (nodeUse.get(n) ?? 0) + 1);
    const kinds = new Map<string, number>();
    for (const el of elements) kinds.set(el.kind, (kinds.get(el.kind) ?? 0) + 1);

    // The graph: elements are boxes, nodes are circles; the top level, or the first subcircuit when there is no top level.
    const graphScope = elements.some(e => e.scope === '') ? '' : elements[0]?.scope ?? '';
    const shown = elements.filter(e => e.scope === graphScope).slice(0, MAX_GRAPH_ELEMENTS);
    let dot: string | undefined;
    if (shown.length > 0) {
        const out = ['graph netlist {', '  rankdir=LR; node [fontsize=10];'];
        const nodesShown = new Set<string>();
        for (const el of shown) {
            out.push(`  ${dotId(`e:${el.name}`)} [shape=box, label=${dotId(`${el.name}\\n${el.value || el.model}`.slice(0, 60))}];`);
            for (const n of el.nodes) { nodesShown.add(n); out.push(`  ${dotId(`e:${el.name}`)} -- ${dotId(`n:${n}`)};`); }
        }
        for (const n of nodesShown) out.push(`  ${dotId(`n:${n}`)} [shape=${n === '0' ? 'triangle' : 'ellipse'}, label=${dotId(n)}];`);
        out.push('}');
        dot = out.join('\n');
    }
    return {
        format: 'SPICE netlist',
        info: [
            ['title', title], ['elements', String(elements.length)], ['nodes', String(nodeUse.size)], ['models', String(models.length)], ['subcircuits', String(subckts.length)],
            ['kinds', [...kinds.entries()].map(([k, v]) => `${k} ${v}`).join(', ')],
        ],
        views: [],
        tables: [
            makeTable('elements', ['name', 'kind', 'nodes', 'model', 'value', 'scope'], elements.map(e => [e.name, e.kind, e.nodes.join(' '), e.model, e.value, e.scope])),
            makeTable('nodes', ['node', 'connections'], [...nodeUse.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, String(v)]), [1]),
            makeTable('models', ['name', 'type', 'parameters', 'scope'], models),
            makeTable('subcircuits', ['name', 'ports', 'elements'], subckts, [2]),
            makeTable('analyses', ['card', 'arguments'], analyses),
            makeTable('directives', ['card', 'arguments'], others),
        ].filter(t => t.total > 0),
        dot,
        text: text.length > 400_000 ? text.slice(0, 400_000) : text,
        notes: elements.filter(e => e.scope === graphScope).length > MAX_GRAPH_ELEMENTS ? ['GRAPHCUT'] : [],
    };
}
