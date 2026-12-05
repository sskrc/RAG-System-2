// Log ASCII Standard (.las) 1.2 / 2.0 / 3.0: a well header, the curve
// definitions and the data table (wrapped or not). `.las` is also the LiDAR
// point-cloud format ("LASF"); `looksLikeLasText` is the registry's sniff.

import { boundedCount } from '../../Common/parseLimits';
import { SignalError, type InfoRow, type LasCurve, type LasDoc } from './types';

export function looksLikeLasText(head: Uint8Array): boolean {
    if (head.length < 8) return false;
    if (head[0] === 0x4c && head[1] === 0x41 && head[2] === 0x53 && head[3] === 0x46) return false;
    let s = '';
    for (let i = 0; i < head.length; i++) {
        if (head[i] === 0) return false;
        s += String.fromCharCode(head[i]);
    }
    for (const line of s.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)) {
        const t = line.trim();
        if (!t || t.startsWith('#')) continue;
        return /^~\s*V/i.test(t);
    }
    return false;
}

interface Item { mnem: string; unit: string; value: string; desc: string }

/** `MNEM.UNIT   VALUE : DESCRIPTION` */
function parseItem(line: string): Item | null {
    const dot = line.indexOf('.');
    if (dot < 0) return null;
    const mnem = line.slice(0, dot).trim();
    const rest = line.slice(dot + 1);
    const um = /^(\S*)\s?(.*)$/.exec(rest);
    if (!um) return null;
    const unit = um[1];
    let tail = um[2];
    // The description follows the last colon that is followed by a space (times such as 12:30 stay in the value).
    let colon = -1;
    for (let i = tail.length - 1; i >= 0; i--) if (tail[i] === ':' && (i + 1 === tail.length || /\s/.test(tail[i + 1]))) { colon = i; break; }
    if (colon < 0) colon = tail.lastIndexOf(':');
    let desc = '';
    if (colon >= 0) { desc = tail.slice(colon + 1).trim(); tail = tail.slice(0, colon); }
    return { mnem, unit: unit.trim(), value: tail.trim(), desc };
}

const section = (name: string): 'V' | 'W' | 'C' | 'P' | 'A' | 'O' => {
    const n = name.split('|')[0].trim().toUpperCase();
    if (n === 'A' || n.startsWith('ASCII') || n.startsWith('A ') || n.includes('DATA')) return 'A';
    if (n.includes('DEF') || n === 'C' || n.startsWith('CURVE')) return 'C';
    if (n === 'P' || n.startsWith('PARAM') || n.includes('PARAM')) return 'P';
    if (n.startsWith('V')) return 'V';
    if (n.startsWith('W')) return 'W';
    return 'O';
};

const defKey = (s: string) => s.trim().toUpperCase().replace(/\s+/g, '_');

interface DataSection { def: string; log: boolean; header: string[]; tokens: string[] }

export function parseLas(text: string, filename: string): LasDoc {
    const src = text.replace(/^\uFEFF/, '');
    if (!/^\s*(?:#[^\n]*\n\s*)*~\s*V/i.test(src)) throw new SignalError('FORMAT', 'no ~V section');
    const lines = src.split(/\r\n|\r|\n/);
    const well: Item[] = [], params: Item[] = [], version: Item[] = [];
    const defs = new Map<string, Item[]>();
    let firstDef = '';
    let kind: ReturnType<typeof section> | null = null;
    let curDef: Item[] | null = null;
    const datas: DataSection[] = [];
    let curData: DataSection | null = null;
    for (const raw of lines) {
        const line = raw.trim();
        if (!line) continue;
        if (line.startsWith('~')) {
            const body = line.slice(1);
            const k = section(body);
            const bar = body.indexOf('|');
            const head = (bar >= 0 ? body.slice(0, bar) : body).trim();
            curDef = null; curData = null;
            if (k === 'C') {
                const key = defKey(head.split(/\s+/)[0] || 'C');
                curDef = defs.get(key) ?? [];
                defs.set(key, curDef);
                if (!firstDef) firstDef = key;
            } else if (k === 'A') {
                const hdr = bar < 0 ? head.replace(/^\w*/, '').trim() : '';
                curData = { def: bar >= 0 ? defKey(body.slice(bar + 1)) : '', log: /^LOG/i.test(head) || /^A\b/i.test(head) || /^ASCII/i.test(head), header: hdr ? hdr.split(/\s+/) : [], tokens: [] };
                datas.push(curData);
            }
            kind = k;
            continue;
        }
        if (line.startsWith('#')) continue;
        if (kind === 'A') {
            if (curData && curData.tokens.length < 40_000_000) for (const t of line.split(/[\s,;]+/)) if (t) curData.tokens.push(t);
            continue;
        }
        const it = parseItem(line);
        if (!it) continue;
        if (kind === 'V') version.push(it);
        else if (kind === 'W') well.push(it);
        else if (kind === 'C') curDef?.push(it);
        else if (kind === 'P' && params.length < 400) params.push(it);
    }
    const data = datas.find(d => d.log) ?? datas[0];
    if (!data) throw new SignalError('EMPTY', 'no data section');
    const dataTokens = data.tokens;
    let curveDefs = defs.get(data.def) ?? defs.get(firstDef) ?? [];
    if (!curveDefs.length) {
        if (!data.header.length) throw new SignalError('FORMAT', 'no curve definitions');
        curveDefs = data.header.map(n => ({ mnem: n, unit: '', value: '', desc: '' }));
    }
    const nc = curveDefs.length;
    const nullStr = (well.find(i => i.mnem.toUpperCase() === 'NULL')?.value ?? '-999.25').trim();
    const nullVal = parseFloat(nullStr);
    const rows = boundedCount(Math.floor(dataTokens.length / nc), Infinity, 2_000_000);
    if (rows === 0) throw new SignalError('EMPTY', 'no data rows');
    const curves: LasCurve[] = curveDefs.map(c => ({ name: c.mnem || 'CURVE', unit: c.unit, description: c.desc, data: new Float64Array(rows) }));
    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < nc; c++) {
            const v = Number(dataTokens[r * nc + c]);
            curves[c].data[r] = Number.isNaN(v) || (Number.isFinite(nullVal) && v === nullVal) || v === -999.25 || v === -9999 ? NaN : v;
        }
    }
    const find = (items: Item[], ...names: string[]) => { for (const n of names) { const f = items.find(i => i.mnem.toUpperCase() === n); if (f) return f; } return undefined; };
    const info: InfoRow[] = [];
    const ver = find(version, 'VERS');
    info.push(['Format', `LAS ${ver?.value ?? ''}`.trim()]);
    const wrap = find(version, 'WRAP');
    if (wrap) info.push(['Wrapped', wrap.value]);
    for (const [label, ...keys] of [['Well', 'WELL'], ['Field', 'FLD'], ['Location', 'LOC'], ['Company', 'COMP'], ['Date', 'DATE'], ['UWI', 'UWI'], ['API', 'API'], ['Province / state', 'PROV', 'STAT'], ['County', 'CNTY'], ['Country', 'CTRY'], ['Service company', 'SRVC']] as const) {
        const it = find(well, ...keys);
        if (it && it.value) info.push([label, it.value]);
    }
    for (const [label, key] of [['Start', 'STRT'], ['Stop', 'STOP'], ['Step', 'STEP']] as const) {
        const it = find(well, key);
        if (it) info.push([label, `${it.value} ${it.unit}`.trim()]);
    }
    info.push(['Null value', nullStr], ['Curves', String(nc)], ['Rows', String(rows)]);
    if (dataTokens.length > rows * nc) info.push(['Unused values', String(dataTokens.length - rows * nc)]);
    for (const p of params.slice(0, 80)) info.push([p.mnem, `${p.value}${p.unit ? ` ${p.unit}` : ''}${p.desc ? ` — ${p.desc}` : ''}`]);
    return { kind: 'las', format: 'LAS', title: find(well, 'WELL')?.value || filename, curves, info, rawText: text, notes: [] };
}
