// PLC programs drawn as ladder diagrams: Rockwell L5X (XML) and L5K (text) rungs are laid out
// from their instruction text (`XIC(a)[XIO(b),XIC(c)]OTE(d);`), PLCopen XML (LD and FBD bodies)
// from the element positions and connections the file carries.

import { IndustrialError, SceneBuilder, makeTable, type IndustrialDoc, type InfoRow, type Role, type Scene, type Table } from './types';

// ───────────────────────── rung text ─────────────────────────

type RungNode =
    | { k: 'ins'; name: string; args: string[] }
    | { k: 'branch'; rows: RungNode[][] };

/** Splits an argument list at its top-level commas. */
function splitArgs(s: string): string[] {
    const out: string[] = [];
    let depth = 0;
    let cur = '';
    for (const c of s) {
        if (c === '(' || c === '[') depth++;
        else if (c === ')' || c === ']') depth--;
        if (c === ',' && depth === 0) {
            out.push(cur.trim());
            cur = '';
        } else {
            cur += c;
        }
    }
    if (cur.trim() || out.length) out.push(cur.trim());
    return out;
}

/** Parses the instructions and branches of one rung. Loose input never throws: what cannot be read is skipped. */
function parseRung(text: string): RungNode[] {
    let i = 0;
    const seq = (inBranch: boolean): RungNode[] => {
        const out: RungNode[] = [];
        while (i < text.length) {
            const c = text[i];
            if (c === ';') { i++; if (!inBranch) break; continue; }
            if (c === ']' || c === ',') {
                if (inBranch) break;
                i++;
                continue;
            }
            if (c === '[') {
                i++;
                const rows: RungNode[][] = [];
                while (i < text.length) {
                    rows.push(seq(true));
                    if (text[i] === ',') { i++; continue; }
                    if (text[i] === ']') i++;
                    break;
                }
                out.push({ k: 'branch', rows });
                continue;
            }
            const m = /^[A-Za-z_][\w:.]*/.exec(text.slice(i, i + 80));
            if (!m) { i++; continue; }
            i += m[0].length;
            let args: string[] = [];
            if (text[i] === '(') {
                let depth = 0;
                const start = i + 1;
                for (; i < text.length; i++) {
                    if (text[i] === '(') depth++;
                    else if (text[i] === ')' && --depth === 0) break;
                }
                args = splitArgs(text.slice(start, i));
                i++;
            }
            out.push({ k: 'ins', name: m[0], args });
        }
        return out;
    };
    return seq(false);
}

const CONTACTS = new Set(['XIC', 'XIO', 'ONS']);
const COILS = new Set(['OTE', 'OTL', 'OTU']);

const STUB = 24;
const CONTACT_W = 84;
const ROW_H = 40;
const BOX_W = 150;
const BRANCH_PAD = 14;

interface Laid {
    w: number;
    h: number;
    /** Wire height from the element's top. */
    mid: number;
    draw: (b: SceneBuilder, x: number, y: number, w: number) => void;
}

function layoutNode(n: RungNode): Laid {
    if (n.k === 'branch') {
        const rows = n.rows.map(layoutSeq);
        const inner = Math.max(CONTACT_W * 0.5, ...rows.map(r => r.w));
        const w = inner + BRANCH_PAD * 2;
        let h = 0;
        const tops: number[] = [];
        for (const r of rows) {
            tops.push(h);
            h += r.h;
        }
        const firstMid = rows[0]?.mid ?? ROW_H / 2;
        return {
            w, h: Math.max(h, ROW_H), mid: firstMid,
            draw: (b, x, y, W) => {
                const lastMid = rows.length ? tops[rows.length - 1] + rows[rows.length - 1].mid : firstMid;
                b.line(x, y + firstMid, x, y + lastMid, 'wire');
                b.line(x + W, y + firstMid, x + W, y + lastMid, 'wire');
                rows.forEach((r, i) => {
                    const ry = y + tops[i];
                    b.line(x, ry + r.mid, x + BRANCH_PAD, ry + r.mid, 'wire');
                    r.draw(b, x + BRANCH_PAD, ry, W - BRANCH_PAD * 2);
                    b.line(x + W - BRANCH_PAD, ry + r.mid, x + W, ry + r.mid, 'wire');
                });
            },
        };
    }
    const label = n.args[0] ?? '';
    if (CONTACTS.has(n.name) || COILS.has(n.name)) {
        const coil = COILS.has(n.name);
        return {
            w: CONTACT_W, h: ROW_H, mid: ROW_H / 2 + 6,
            draw: (b, x, y, W) => {
                const my = y + ROW_H / 2 + 6;
                const cx = x + W / 2;
                b.line(x, my, cx - 9, my, 'wire');
                b.line(cx + 9, my, x + W, my, 'wire');
                if (coil) {
                    b.ellipse(cx, my, 9, 9, 'body');
                    if (n.name !== 'OTE') b.text(cx, my + 4, n.name === 'OTL' ? 'L' : 'U', 11, 'body', 'middle');
                } else {
                    b.line(cx - 9, my - 10, cx - 9, my + 10, 'body', 2);
                    b.line(cx + 9, my - 10, cx + 9, my + 10, 'body', 2);
                    if (n.name === 'XIO') b.line(cx - 12, my + 11, cx + 12, my - 11, 'body');
                    if (n.name === 'ONS') b.text(cx, my + 4, 'P', 11, 'body', 'middle');
                }
                b.text(cx, y + 9, label, 11, 'ink', 'middle');
            },
        };
    }
    // Any other instruction is a box: its name, then one line per operand.
    const lines = n.args.slice(0, 12);
    const h = Math.max(ROW_H, 26 + lines.length * 14);
    return {
        w: BOX_W, h, mid: 18,
        draw: (b, x, y, W) => {
            const bx = x + STUB / 2;
            const bw = W - STUB;
            b.line(x, y + 18, bx, y + 18, 'wire');
            b.line(bx + bw, y + 18, x + W, y + 18, 'wire');
            b.rect(bx, y + 4, bw, h - 8, 'body');
            b.text(bx + bw / 2, y + 17, n.name, 11, 'ink', 'middle');
            lines.forEach((a, i) => b.text(bx + 5, y + 32 + i * 14, a.length > 22 ? `${a.slice(0, 21)}…` : a, 10, 'muted'));
        },
    };
}

function layoutSeq(nodes: RungNode[]): Laid {
    const items = nodes.map(layoutNode);
    const mid = items.reduce((m, it) => Math.max(m, it.mid), ROW_H / 2 + 6);
    const h = items.reduce((m, it) => Math.max(m, it.h - it.mid + mid), ROW_H);
    const w = items.reduce((s, it) => s + it.w, 0);
    return {
        w, h, mid,
        draw: (b, x, y, W) => {
            // The spare width goes to the wire before the outputs, so they end at the right rail.
            const extra = Math.max(0, W - w);
            let firstOut = items.length;
            for (let i = nodes.length - 1; i >= 0; i--) {
                const nd = nodes[i];
                if (nd.k === 'ins' && !CONTACTS.has(nd.name)) firstOut = i;
                else break;
            }
            let cx = x;
            items.forEach((it, i) => {
                if (i === firstOut && extra > 0) {
                    b.line(cx, y + mid, cx + extra, y + mid, 'wire');
                    cx += extra;
                }
                it.draw(b, cx, y + mid - it.mid, it.w);
                cx += it.w;
            });
            if (firstOut === items.length && extra > 0) b.line(cx, y + mid, cx + extra, y + mid, 'wire');
        },
    };
}

interface RungSrc {
    number: string;
    text: string;
    comment?: string;
}

/** Stacks rungs between two rails. */
function ladderScene(name: string, rungs: RungSrc[]): Scene {
    const laid = rungs.map(r => layoutSeq(parseRung(r.text)));
    const innerW = Math.max(300, ...laid.map(l => l.w + 20));
    const b = new SceneBuilder();
    let y = 0;
    rungs.forEach((r, i) => {
        const l = laid[i];
        const top = y + (r.comment ? 18 : 0);
        if (r.comment) b.text(40, y + 12, r.comment.replace(/\s+/g, ' ').slice(0, 160), 10, 'muted');
        b.text(-8, top + l.mid + 4, r.number, 10, 'muted', 'end');
        b.line(0, top + l.mid, 12, top + l.mid, 'wire');
        l.draw(b, 12, top, innerW);
        b.line(12 + innerW, top + l.mid, 24 + innerW, top + l.mid, 'wire');
        b.line(0, top - 6, 0, top + l.h + 6, 'power', 3);
        b.line(24 + innerW, top - 6, 24 + innerW, top + l.h + 6, 'power', 3);
        y = top + l.h + 26;
    });
    return b.build(name, rungs.length, 24);
}

// ───────────────────────── L5X ─────────────────────────

function xmlDoc(text: string): Document {
    const doc = new DOMParser().parseFromString(text.replace(/^\uFEFF/, ''), 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new IndustrialError('FORMAT', 'not well-formed XML');
    return doc;
}

const kids = (el: Element, tag: string): Element[] => Array.from(el.children).filter(c => c.localName === tag);
const textOf = (el: Element | undefined | null): string => (el?.textContent ?? '').trim();

export function parseL5x(text: string): IndustrialDoc {
    const doc = xmlDoc(text);
    const root = doc.documentElement;
    if (root.localName !== 'RSLogix5000Content') throw new IndustrialError('FORMAT', 'not an L5X file');
    const info: InfoRow[] = [];
    for (const a of ['TargetName', 'TargetType', 'SoftwareRevision', 'ExportDate']) {
        const v = root.getAttribute(a);
        if (v) info.push([a, v]);
    }
    const scenes: Scene[] = [];
    const routines: string[][] = [];
    const tags: string[][] = [];
    const walk = (container: Element, scope: string) => {
        for (const r of Array.from(container.getElementsByTagName('Routine'))) {
            const type = r.getAttribute('Type') ?? '';
            const name = `${scope}/${r.getAttribute('Name') ?? ''}`;
            const rungs: RungSrc[] = Array.from(r.getElementsByTagName('Rung')).map(rg => ({
                number: rg.getAttribute('Number') ?? '',
                text: textOf(rg.getElementsByTagName('Text')[0]),
                comment: textOf(rg.getElementsByTagName('Comment')[0]) || undefined,
            }));
            routines.push([name, type, String(rungs.length || Array.from(r.getElementsByTagName('Line')).length)]);
            if (type === 'RLL' && rungs.length) scenes.push(ladderScene(name, rungs));
        }
    };
    for (const p of Array.from(root.getElementsByTagName('Program'))) walk(p, p.getAttribute('Name') ?? '');
    for (const a of Array.from(root.getElementsByTagName('AddOnInstructionDefinition'))) walk(a, `AOI ${a.getAttribute('Name') ?? ''}`);
    if (!scenes.length && !routines.length) {
        for (const r of Array.from(root.getElementsByTagName('Routine'))) walk(r.parentElement ?? root, '');
    }
    for (const t of Array.from(root.getElementsByTagName('Tag'))) {
        tags.push([t.getAttribute('Name') ?? '', t.getAttribute('DataType') ?? '', t.getAttribute('TagType') ?? '', textOf(t.getElementsByTagName('Description')[0])]);
    }
    const tables: Table[] = [];
    if (routines.length) tables.push(makeTable('routines', ['name', 'type', 'rungs'], routines));
    if (tags.length) tables.push(makeTable('tags', ['name', 'dataType', 'tagType', 'description'], tags));
    info.push(['routines', String(routines.length)], ['tags', String(tags.length)]);
    if (!scenes.length && !tables.length) throw new IndustrialError('EMPTY');
    return { format: 'Rockwell L5X', title: 'L5X', info, scenes, tables, text, notes: [] };
}

// ───────────────────────── L5K ─────────────────────────

export function parseL5k(text: string): IndustrialDoc {
    const lines = text.split(/\r?\n/);
    if (!lines.some(l => /^\s*(CONTROLLER|IE_VER|PROGRAM|ROUTINE)\b/.test(l))) throw new IndustrialError('FORMAT', 'not an L5K file');
    const scenes: Scene[] = [];
    const routines: string[][] = [];
    let program = '';
    let routine: { name: string; type: string; rungs: RungSrc[] } | null = null;
    let comment = '';
    const info: InfoRow[] = [];
    const flush = () => {
        if (!routine) return;
        routines.push([routine.name, routine.type, String(routine.rungs.length)]);
        if (routine.rungs.length) scenes.push(ladderScene(routine.name, routine.rungs));
        routine = null;
    };
    for (const line of lines) {
        const ver = /^\s*IE_VER\s*:=\s*([\d.]+)/.exec(line);
        if (ver) info.push(['IE_VER', ver[1]]);
        const prog = /^\s*PROGRAM\s+(\S+)/.exec(line);
        if (prog) { program = prog[1]; continue; }
        const rout = /^\s*ROUTINE\s+(\S+)/.exec(line);
        if (rout) {
            flush();
            routine = { name: `${program}/${rout[1]}`, type: 'RLL', rungs: [] };
            continue;
        }
        if (/^\s*END_ROUTINE\b/.test(line)) { flush(); continue; }
        if (!routine) continue;
        if (/^\s*ST_CONTENT\b/.test(line)) routine.type = 'ST';
        const rc = /^\s*RC:\s*"(.*)"\s*$/.exec(line);
        if (rc) { comment = rc[1]; continue; }
        const rung = /^\s*[NR]:\s*(.*;)\s*$/.exec(line);
        if (rung) {
            routine.rungs.push({ number: String(routine.rungs.length), text: rung[1], comment: comment || undefined });
            comment = '';
        }
    }
    flush();
    info.push(['routines', String(routines.length)]);
    if (!routines.length) throw new IndustrialError('EMPTY');
    return { format: 'Rockwell L5K', title: 'L5K', info, scenes, tables: [makeTable('routines', ['name', 'type', 'rungs'], routines)], text, notes: [] };
}

// ───────────────────────── PLCopen XML ─────────────────────────

interface PNode {
    id: string;
    tag: string;
    x: number;
    y: number;
    w: number;
    h: number;
    label: string;
    sub: string;
    el: Element;
}

const attrNum = (el: Element | null | undefined, name: string, fallback = 0): number => {
    const v = parseFloat(el?.getAttribute(name) ?? '');
    return Number.isFinite(v) ? v : fallback;
};

const GRAPH_TAGS = new Set(['leftPowerRail', 'rightPowerRail', 'contact', 'coil', 'block', 'inVariable', 'outVariable', 'inOutVariable', 'connector', 'continuation', 'label', 'jump', 'return', 'comment', 'action', 'step', 'transition']);

function bodyScene(name: string, body: Element): Scene | null {
    const nodes = new Map<string, PNode>();
    for (const el of Array.from(body.getElementsByTagName('*'))) {
        if (!GRAPH_TAGS.has(el.localName)) continue;
        const id = el.getAttribute('localId');
        const pos = kids(el, 'position')[0];
        if (!id || !pos) continue;
        const w = attrNum(el, 'width', 40);
        const h = attrNum(el, 'height', 20);
        let label = textOf(kids(el, 'variable')[0] ?? kids(el, 'expression')[0]);
        let sub = '';
        if (el.localName === 'block') {
            label = el.getAttribute('typeName') ?? 'block';
            sub = el.getAttribute('instanceName') ?? '';
        } else if (!label) {
            label = el.getAttribute('name') ?? el.getAttribute('label') ?? textOf(el).slice(0, 40);
        }
        nodes.set(id, { id, tag: el.localName, x: attrNum(pos, 'x'), y: attrNum(pos, 'y'), w, h, label, sub, el });
    }
    if (!nodes.size) return null;
    const b = new SceneBuilder();
    const outPoint = (n: PNode, formal: string | null): [number, number] => {
        const outs = Array.from(n.el.getElementsByTagName('connectionPointOut'));
        const hit = (formal ? outs.find(o => o.getAttribute('formalParameter') === formal) : null) ?? outs[0];
        const rel = hit ? kids(hit, 'relPosition')[0] : null;
        return rel ? [n.x + attrNum(rel, 'x'), n.y + attrNum(rel, 'y')] : [n.x + n.w, n.y + n.h / 2];
    };
    for (const n of nodes.values()) {
        const ins = Array.from(n.el.getElementsByTagName('connectionPointIn'));
        ins.forEach((cp, idx) => {
            const rel = kids(cp, 'relPosition')[0];
            const tx = rel ? n.x + attrNum(rel, 'x') : n.x;
            const ty = rel ? n.y + attrNum(rel, 'y') : n.y + (n.h * (idx + 1)) / (ins.length + 1);
            for (const c of kids(cp, 'connection')) {
                const src = nodes.get(c.getAttribute('refLocalId') ?? '');
                if (!src) continue;
                const [sx, sy] = outPoint(src, c.getAttribute('formalParameter'));
                const mx = (sx + tx) / 2;
                b.poly([sx, sy, mx, sy, mx, ty, tx, ty], 'wire');
            }
        });
    }
    for (const n of nodes.values()) {
        const role: Role = n.tag.endsWith('PowerRail') ? 'power' : 'body';
        switch (n.tag) {
            case 'leftPowerRail':
            case 'rightPowerRail':
                b.rect(n.x, n.y, 6, n.h, 'power', true);
                break;
            case 'contact': {
                const my = n.y + n.h / 2;
                b.line(n.x + n.w * 0.3, n.y, n.x + n.w * 0.3, n.y + n.h, 'body', 2);
                b.line(n.x + n.w * 0.7, n.y, n.x + n.w * 0.7, n.y + n.h, 'body', 2);
                if (n.el.getAttribute('negated') === 'true') b.line(n.x + n.w * 0.2, my + n.h / 2, n.x + n.w * 0.8, my - n.h / 2, 'body');
                b.text(n.x + n.w / 2, n.y - 4, n.label, 11, 'ink', 'middle');
                break;
            }
            case 'coil': {
                b.ellipse(n.x + n.w / 2, n.y + n.h / 2, n.w / 2, n.h / 2, 'body');
                const mark = { set: 'S', reset: 'R' }[n.el.getAttribute('storage') ?? ''] ?? '';
                if (mark) b.text(n.x + n.w / 2, n.y + n.h / 2 + 4, mark, 11, 'body', 'middle');
                b.text(n.x + n.w / 2, n.y - 4, n.label, 11, 'ink', 'middle');
                break;
            }
            default:
                b.rect(n.x, n.y, Math.max(n.w, 30), Math.max(n.h, 18), role);
                b.text(n.x + Math.max(n.w, 30) / 2, n.y + 13, n.label, 11, 'ink', 'middle');
                if (n.sub) b.text(n.x + Math.max(n.w, 30) / 2, n.y - 4, n.sub, 10, 'muted', 'middle');
        }
    }
    return b.build(name, nodes.size, 20);
}

export function parsePlcOpen(text: string): IndustrialDoc {
    const doc = xmlDoc(text);
    const root = doc.documentElement;
    if (root.localName !== 'project') throw new IndustrialError('FORMAT', 'not a PLCopen project');
    const scenes: Scene[] = [];
    const pous: string[][] = [];
    const vars: string[][] = [];
    for (const pou of Array.from(root.getElementsByTagName('pou'))) {
        const name = pou.getAttribute('name') ?? '';
        const bodies = kids(pou, 'body');
        const langs: string[] = [];
        for (const body of bodies) {
            const lang = Array.from(body.children)[0]?.localName ?? '';
            langs.push(lang);
            if (lang === 'LD' || lang === 'FBD') {
                const s = bodyScene(`${name} (${lang})`, body);
                if (s) scenes.push(s);
            }
        }
        pous.push([name, pou.getAttribute('pouType') ?? '', langs.join(', ')]);
        for (const v of Array.from(pou.getElementsByTagName('variable'))) {
            if (v.parentElement?.localName === 'body' || !v.getAttribute('name')) continue;
            const type = Array.from(kids(v, 'type')[0]?.children ?? [])[0];
            vars.push([name, v.getAttribute('name') ?? '', type ? (type.getAttribute('name') ?? type.localName) : '', v.parentElement?.localName ?? '']);
        }
    }
    const header = root.getElementsByTagName('fileHeader')[0];
    const content = root.getElementsByTagName('contentHeader')[0];
    const info: InfoRow[] = [['project', content?.getAttribute('name') ?? ''], ['company', header?.getAttribute('companyName') ?? ''], ['product', header?.getAttribute('productName') ?? ''], ['pous', String(pous.length)]];
    const tables: Table[] = [];
    if (pous.length) tables.push(makeTable('pous', ['name', 'type', 'languages'], pous));
    if (vars.length) tables.push(makeTable('variables', ['pou', 'name', 'type', 'section'], vars));
    if (!scenes.length && !tables.length) throw new IndustrialError('EMPTY');
    return { format: 'PLCopen XML', title: 'PLCopen', info, scenes, tables, text, notes: [] };
}
