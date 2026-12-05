// Industrial robot programs as text: Yaskawa INFORM (.jbi), FANUC TP (.ls), ABB RAPID (.mod)
// and KUKA KRL (.src). Each yields the instruction list and the taught points (a table), and
// when the points carry Cartesian positions, the path the motions visit seen from above (XY)
// and from the side (XZ). Joint-only points are listed but not drawn.

import { IndustrialError, SceneBuilder, makeTable, type IndustrialDoc, type InfoRow, type Scene, type Table } from './types';

type Kind = 'jbi' | 'ls' | 'mod' | 'src';

interface Point {
    name: string;
    /** Where the position is taken from: a frame, joint values, or an inline literal. */
    kind: string;
    values: string;
    xyz?: [number, number, number];
}

interface Line {
    group: string;
    n: string;
    text: string;
    /** Names of the points a motion goes to. */
    refs: string[];
}

interface Parsed {
    system: string;
    info: InfoRow[];
    points: Point[];
    lines: Line[];
}

const num = (s: string | undefined): number => (s === undefined ? NaN : parseFloat(s));

// ───────────────────────── Yaskawa INFORM ─────────────────────────

function parseJbi(text: string): Parsed {
    const out: Parsed = { system: 'Yaskawa INFORM', info: [], points: [], lines: [] };
    let section = '';
    let postype = '';
    let rectan = false;
    let n = 0;
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line) continue;
        if (line.startsWith('///')) {
            const [key, ...rest] = line.slice(3).split(/\s+/);
            const val = rest.join(' ');
            if (section === 'POS') {
                if (key === 'POSTYPE') { postype = val; rectan = false; }
                else if (key === 'RECTAN') rectan = true;
                else if (key === 'NPOS') out.info.push(['positions', val.split(',')[0]]);
                else if (key === 'TOOL') out.info.push(['tool', val]);
            } else if (['DATE', 'COMM', 'ATTR', 'GROUP1'].includes(key)) {
                out.info.push([key.toLowerCase(), val]);
            }
            continue;
        }
        if (line.startsWith('//')) {
            const [key, ...rest] = line.slice(2).split(/\s+/);
            if (key === 'POS' || key === 'INST') section = key;
            else if (key === 'NAME') out.info.push(['name', rest.join(' ')]);
            continue;
        }
        if (line === '/JOB') continue;
        if (section === 'POS') {
            const m = /^([CPBEX]\d+)=(.+)$/.exec(line);
            if (!m) continue;
            const v = m[2].split(',').map(num);
            const cartesian = postype !== 'PULSE' && rectan && v.length >= 3 && v.slice(0, 3).every(Number.isFinite);
            out.points.push({ name: m[1], kind: postype || '', values: m[2], xyz: cartesian ? [v[0], v[1], v[2]] : undefined });
        } else if (section === 'INST') {
            const mov = /^MOV[JLCS]\s+(C\d+)/.exec(line);
            out.lines.push({ group: '', n: line.startsWith("'") ? '' : String(n++), text: line, refs: mov ? [mov[1]] : [] });
        }
    }
    return out;
}

// ───────────────────────── FANUC TP ─────────────────────────

function parseLs(text: string): Parsed {
    const out: Parsed = { system: 'FANUC TP', info: [], points: [], lines: [] };
    const prog = /^\/PROG\s+(\S+)/m.exec(text);
    if (prog) out.info.push(['name', prog[1]]);
    for (const key of ['COMMENT', 'CREATE', 'MODIFIED', 'LINE_COUNT', 'PROTECT']) {
        const m = new RegExp(`^${key}\\s*=\\s*(.*?);?\\s*$`, 'm').exec(text);
        if (m && m[1]) out.info.push([key.toLowerCase(), m[1].replace(/^"|"$/g, '')]);
    }
    const mn = /^\/MN\s*$([\s\S]*?)(?=^\/POS|^\/END|(?![\s\S]))/m.exec(text);
    if (mn) {
        for (const l of mn[1].split(/\r?\n/)) {
            const m = /^\s*(\d+):\s*(.*?)\s*;?\s*$/.exec(l);
            if (!m) continue;
            const move = /^[JLCA]\s+(?:P|PR)\[(\d+)/.exec(m[2]);
            out.lines.push({ group: '', n: m[1], text: m[2], refs: move ? [`P[${move[1]}]`] : [] });
        }
    }
    const pos = /^\/POS\s*$([\s\S]*?)(?=^\/END|(?![\s\S]))/m.exec(text);
    if (pos) {
        const re = /P\[(\d+)(?::"([^"]*)")?\]\s*\{([\s\S]*?)\};/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(pos[1]))) {
            const body = m[3].replace(/\s+/g, ' ');
            const get = (axis: string) => num(new RegExp(`\\b${axis}\\s*=\\s*(-?[\\d.]+)`).exec(body)?.[1]);
            const xyz: [number, number, number] = [get('X'), get('Y'), get('Z')];
            const uf = /UF\s*:\s*(\d+)/.exec(body)?.[1];
            out.points.push({
                name: `P[${m[1]}]`, kind: m[2] ?? (uf !== undefined ? `UF ${uf}` : ''),
                values: body.replace(/^GP\d+:\s*/, '').trim(),
                xyz: xyz.every(Number.isFinite) ? xyz : undefined,
            });
        }
    }
    return out;
}

// ───────────────────────── ABB RAPID ─────────────────────────

function parseMod(text: string): Parsed {
    const out: Parsed = { system: 'ABB RAPID', info: [], points: [], lines: [] };
    const mod = /^\s*MODULE\s+(\w+)/im.exec(text);
    if (mod) out.info.push(['module', mod[1]]);
    const pointRe = /\b(?:CONST|PERS|VAR)\s+robtarget\s+(\w+)\s*:=\s*\[\s*\[\s*([-\d.eE+]+)\s*,\s*([-\d.eE+]+)\s*,\s*([-\d.eE+]+)\s*\]([^;]*);/g;
    let m: RegExpExecArray | null;
    while ((m = pointRe.exec(text))) {
        out.points.push({ name: m[1], kind: 'robtarget', values: `${m[2]}, ${m[3]}, ${m[4]}  ${m[5].replace(/\s+/g, '')}`, xyz: [num(m[2]), num(m[3]), num(m[4])] });
    }
    let proc = '';
    let n = 0;
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        const head = /^(?:LOCAL\s+)?(?:PROC|FUNC\s+\w+|TRAP)\s+(\w+)/i.exec(line);
        if (head) { proc = head[1]; n = 0; continue; }
        if (/^END(?:PROC|FUNC|TRAP)\b/i.test(line)) { proc = ''; continue; }
        if (!proc || !line) continue;
        n++;
        const mv = /^Move(?:L|J|C|AbsJ|LDO|JDO|LSync|JSync)?\s+([^,;\\]+)(?:,\s*([^,;\\]+))?/i.exec(line);
        const refs: string[] = [];
        if (mv && /^Move[LJ]/i.test(line) && /^\w+$/.test(mv[1].trim())) refs.push(mv[1].trim());
        if (mv && /^MoveC/i.test(line)) {
            for (const r of [mv[1], mv[2]]) if (r && /^\w+$/.test(r.trim())) refs.push(r.trim());
        }
        out.lines.push({ group: proc, n: String(n), text: line, refs });
    }
    return out;
}

// ───────────────────────── KUKA KRL ─────────────────────────

function parseSrc(text: string): Parsed {
    const out: Parsed = { system: 'KUKA KRL', info: [], points: [], lines: [] };
    const def = /^\s*(?:GLOBAL\s+)?DEF\s+(\w+)/im.exec(text);
    if (def) out.info.push(['name', def[1]]);
    const rel = /^&REL\s+(\S+)/m.exec(text);
    if (rel) out.info.push(['release', rel[1]]);
    const coords = (body: string): [number, number, number] | undefined => {
        const get = (axis: string) => num(new RegExp(`\\b${axis}\\s+(-?[\\d.]+(?:E[-+]?\\d+)?)`, 'i').exec(body)?.[1]);
        const xyz: [number, number, number] = [get('X'), get('Y'), get('Z')];
        return xyz.every(Number.isFinite) ? xyz : undefined;
    };
    const declRe = /^\s*(?:DECL\s+)?(?:GLOBAL\s+)?(?:E6POS|POS|FRAME|E6AXIS|AXIS)\s+(\w+)\s*=\s*\{([^}]*)\}/gim;
    let m: RegExpExecArray | null;
    while ((m = declRe.exec(text))) out.points.push({ name: m[1], kind: 'decl', values: m[2].replace(/\s+/g, ' ').trim(), xyz: coords(m[2]) });
    let n = 0;
    let inline = 0;
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line) continue;
        n++;
        const mv = /^(PTP|LIN|CIRC|SPTP|SLIN|SCIRC|PTP_REL|LIN_REL|SPL)\s+(.*)$/i.exec(line);
        const refs: string[] = [];
        if (mv) {
            const rest = mv[2];
            const lit = /\{([^}]*)\}/.exec(rest);
            if (lit && !/^\s*\{?\s*(?:E6POS\s*:\s*)?[A-Za-z_]\w*\s*$/.test(lit[1])) {
                const xyz = coords(lit[1]);
                if (xyz) {
                    const name = `#${++inline}`;
                    out.points.push({ name, kind: 'inline', values: lit[1].replace(/\s+/g, ' ').trim(), xyz });
                    refs.push(name);
                }
            } else {
                const id = /^([A-Za-z_]\w*)/.exec(rest);
                if (id) refs.push(id[1]);
            }
        }
        out.lines.push({ group: '', n: String(n), text: line, refs });
    }
    return out;
}

// ───────────────────────── drawing ─────────────────────────

function pathScene(name: string, pts: { name: string; a: number; b: number }[], flipB: boolean): Scene {
    const b = new SceneBuilder();
    let min = Infinity;
    let max = -Infinity;
    for (const p of pts) {
        min = Math.min(min, p.a, p.b);
        max = Math.max(max, p.a, p.b);
    }
    const extent = Math.max(1, max - min);
    const r = extent / 120;
    const size = extent / 50;
    const y = (v: number) => (flipB ? -v : v);
    b.poly(pts.flatMap(p => [p.a, y(p.b)]), 'wire', { w: r / 2 });
    const seen = new Set<string>();
    pts.forEach((p, i) => {
        b.ellipse(p.a, y(p.b), r, r, i === 0 ? 'power' : 'body', true);
        if (!seen.has(p.name) && seen.size < 60) b.text(p.a + r * 2, y(p.b) - r * 2, p.name, size, 'muted');
        seen.add(p.name);
    });
    return b.build(name, pts.length, extent / 15);
}

export function parseRobotProgram(kind: Kind, text: string): IndustrialDoc {
    const parsed = kind === 'jbi' ? parseJbi(text) : kind === 'ls' ? parseLs(text) : kind === 'mod' ? parseMod(text) : parseSrc(text);
    if (!parsed.lines.length && !parsed.points.length) throw new IndustrialError('EMPTY');
    const byName = new Map(parsed.points.map(p => [p.name, p]));
    const visited: { name: string; xyz: [number, number, number] }[] = [];
    for (const l of parsed.lines) {
        for (const ref of l.refs) {
            const p = byName.get(ref);
            if (p?.xyz) visited.push({ name: ref, xyz: p.xyz });
        }
    }
    const scenes: Scene[] = [];
    if (visited.length >= 2) {
        scenes.push(pathScene('XY', visited.map(v => ({ name: v.name, a: v.xyz[0], b: v.xyz[1] })), true));
        scenes.push(pathScene('XZ', visited.map(v => ({ name: v.name, a: v.xyz[0], b: v.xyz[2] })), true));
    }
    const motions = parsed.lines.filter(l => l.refs.length).length;
    const info: InfoRow[] = [['system', parsed.system], ...parsed.info, ['instructions', String(parsed.lines.length)], ['motions', String(motions)], ['points', String(parsed.points.length)]];
    const tables: Table[] = [];
    const showGroup = parsed.lines.some(l => l.group);
    tables.push(makeTable('instructions', showGroup ? ['group', 'line', 'instruction'] : ['line', 'instruction'], parsed.lines.map(l => (showGroup ? [l.group, l.n, l.text] : [l.n, l.text]))));
    if (parsed.points.length) tables.push(makeTable('points', ['name', 'kind', 'values'], parsed.points.map(p => [p.name, p.kind, p.values])));
    return { format: parsed.system, title: kind.toUpperCase(), info, scenes, tables, text, notes: scenes.length ? [] : ['noCartesian'] };
}
