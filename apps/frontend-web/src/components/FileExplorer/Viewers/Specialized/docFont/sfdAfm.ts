import { decodeText } from './model';
import { codeLabel, GlyphFontError, MAX_GLYPHS, num, type GlyphFont, type GlyphItem } from './glyphFont';

// FontForge's Spline Font Database (.sfd) and Adobe Font Metrics (.afm).

interface SfdChar {
    name: string;
    code: number;
    index: number;
    lines: string[];
}

const MAX_METRIC_ROWS = 3000;

export function openSfd(bytes: Uint8Array): GlyphFont {
    const lines = decodeText(bytes).split(/\r?\n/);
    const head = new Map<string, string>();
    const chars: SfdChar[] = [];
    let cur: SfdChar | null = null;
    let layer: 'fore' | 'other' = 'other';
    let inSplines = false;
    for (const line of lines) {
        if (cur === null) {
            const m = /^([A-Za-z]+):\s*(.*)$/.exec(line);
            if (m && m[1] === 'StartChar') {
                cur = { name: m[2].trim(), code: -1, index: chars.length, lines: [] };
                layer = 'other';
            } else if (m && !head.has(m[1])) head.set(m[1], m[2]);
            continue;
        }
        if (line.startsWith('EndChar')) {
            chars.push(cur);
            cur = null;
            inSplines = false;
            if (chars.length >= 60000) break;
            continue;
        }
        if (line.startsWith('Encoding:')) {
            const p = line.slice(9).trim().split(/\s+/).map(Number);
            cur.code = p[1] ?? p[0] ?? -1;
            if (Number.isFinite(p[2])) cur.index = p[2];
        } else if (line === 'Fore') {
            // SFD 1 puts the contours straight after `Fore`; later versions open a `SplineSet`.
            layer = 'fore';
            inSplines = true;
        } else if (line === 'Back' || line.startsWith('Layer:') || line === 'Grid') {
            layer = 'other';
            inSplines = false;
        }
        else if (line === 'SplineSet') inSplines = layer === 'fore';
        else if (line === 'EndSplineSet') inSplines = false;
        else if (inSplines) cur.lines.push(line);
        else if (layer === 'fore' && line.startsWith('Refer:')) cur.lines.push(line);
    }
    if (!chars.length) throw new GlyphFontError('No glyphs');
    const byIndex = new Map<number, SfdChar>();
    for (const c of chars) byIndex.set(c.index, c);
    const draw = (c: SfdChar, m: number[], depth: number): string => {
        let d = '';
        const T = (x: number, y: number) => `${num(m[0] * x + m[2] * y + m[4])} ${num(m[1] * x + m[3] * y + m[5])}`;
        for (const l of c.lines) {
            const t = l.trim().split(/\s+/);
            if (t[0] === 'Refer:') {
                const target = byIndex.get(Number(t[1]));
                const a = t.slice(4, 10).map(Number);
                if (target && depth < 3 && a.length === 6 && a.every(Number.isFinite)) {
                    // The reference's matrix, applied on top of ours.
                    d += draw(target, [m[0] * a[0] + m[2] * a[1], m[1] * a[0] + m[3] * a[1], m[0] * a[2] + m[2] * a[3], m[1] * a[2] + m[3] * a[3], m[0] * a[4] + m[2] * a[5] + m[4], m[1] * a[4] + m[3] * a[5] + m[5]], depth + 1);
                }
                continue;
            }
            const cmd = t.find((s) => s === 'm' || s === 'l' || s === 'c');
            const n = t.slice(0, t.indexOf(cmd ?? '')).map(Number);
            if (cmd === 'm' && n.length >= 2) d += `M${T(n[0], n[1])}`;
            else if (cmd === 'l' && n.length >= 2) d += `L${T(n[0], n[1])}`;
            else if (cmd === 'c' && n.length >= 6) d += `C${T(n[0], n[1])} ${T(n[2], n[3])} ${T(n[4], n[5])}`;
        }
        return d;
    };
    const em = Number(head.get('Ascent') ?? 800) + Number(head.get('Descent') ?? 200) || 1000;
    const asc = Number(head.get('Ascent')) || em * 0.8;
    const desc = Number(head.get('Descent')) || em * 0.2;
    const glyphs: GlyphItem[] = chars.slice(0, MAX_GLYPHS).map((c) => ({ label: c.code >= 0 ? codeLabel(c.code) : c.name, d: draw(c, [1, 0, 0, 1, 0, 0], 0) }));
    const info: [string, string][] = [
        ['k.fontName', head.get('FontName') ?? ''],
        ['k.fullName', head.get('FullName') ?? ''],
        ['k.family', head.get('FamilyName') ?? ''],
        ['k.weight', head.get('Weight') ?? ''],
        ['k.version', head.get('Version') ?? head.get('SplineFontDB') ?? ''],
        ['k.unitsPerEm', String(em)],
        ['k.glyphs', String(chars.length)],
    ];
    return { format: 'FontForge SFD', info: info.filter((r) => r[1]), cell: [-em * 0.05, -asc, em * 1.1, asc + desc], flip: true, glyphs, total: chars.length, notes: [] };
}

export function openAfm(bytes: Uint8Array): GlyphFont {
    const lines = decodeText(bytes, 'latin1').split(/\r?\n/);
    const head = new Map<string, string>();
    const rows: string[][] = [];
    let total = 0;
    let kern = 0;
    let inChars = false;
    for (const line of lines) {
        const sp = line.indexOf(' ');
        const key = sp < 0 ? line : line.slice(0, sp);
        const rest = sp < 0 ? '' : line.slice(sp + 1).trim();
        if (key === 'StartCharMetrics') {
            inChars = true;
            total = Number(rest) || 0;
        } else if (key === 'EndCharMetrics') inChars = false;
        else if (key === 'KPX' || key === 'KP') kern++;
        else if (inChars) {
            const f = new Map<string, string>();
            for (const part of line.split(';')) {
                const t = part.trim().split(/\s+/);
                if (t[0]) f.set(t[0], t.slice(1).join(' '));
            }
            if (rows.length < MAX_METRIC_ROWS) rows.push([f.get('C') ?? '', f.get('N') ?? '', f.get('WX') ?? '', f.get('B') ?? '']);
        } else if (key && !head.has(key)) head.set(key, rest);
    }
    if (!head.has('FontName') && !rows.length) throw new GlyphFontError('Not an AFM file');
    const info: [string, string][] = [
        ['k.fontName', head.get('FontName') ?? ''],
        ['k.fullName', head.get('FullName') ?? ''],
        ['k.family', head.get('FamilyName') ?? ''],
        ['k.weight', head.get('Weight') ?? ''],
        ['k.italicAngle', head.get('ItalicAngle') ?? ''],
        ['k.boundingBox', head.get('FontBBox') ?? ''],
        ['k.ascender', head.get('Ascender') ?? ''],
        ['k.descender', head.get('Descender') ?? ''],
        ['k.kernPairs', kern ? String(kern) : ''],
        ['k.glyphs', String(total || rows.length)],
    ];
    return {
        format: 'Adobe Font Metrics',
        info: info.filter((r) => r[1]),
        cell: [0, 0, 1, 1],
        flip: false,
        glyphs: [],
        total: total || rows.length,
        notes: ['n.afmNoShapes'],
        table: { columns: ['c.code', 'c.name', 'c.width', 'c.bbox'], rows },
    };
}
