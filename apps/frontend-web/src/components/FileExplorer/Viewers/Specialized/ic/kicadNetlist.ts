// KiCad netlist (`.net`): the S-expression `(export …)` written by eeschema.

import { baseName, kid, kids, parseSexpr, S1, type SNode } from './kicadSexpr';

export interface NetNode { ref: string; pin: string; fn: string; ty: string }
export interface Net { code: number; name: string; nodes: NetNode[] }
export interface NetComp { ref: string; value: string; fp: string; ds: string; lib: string; sheet: string; tstamp: string }

export interface NetlistDoc {
    name: string;
    comps: NetComp[];
    nets: Net[];
    design: { source?: string; date?: string; tool?: string };
    libparts: number;
    sheets: Array<{ num: string; name: string; title: string; src: string }>;
}

export function parseNetlist(root: SNode, fname: string): NetlistDoc {
    const D: NetlistDoc = { name: baseName(fname), comps: [], nets: [], design: {}, libparts: 0, sheets: [] };

    const des = kid(root, 'design');
    if (des) {
        D.design.source = S1(des, 'source', '');
        D.design.date = S1(des, 'date', '');
        D.design.tool = S1(des, 'tool', '');
        for (const sh of kids(des, 'sheet')) {
            const tb = kid(sh, 'title_block');
            D.sheets.push({
                num: S1(sh, 'number', ''), name: S1(sh, 'name', ''),
                title: tb ? S1(tb, 'title', '') : '', src: tb ? S1(tb, 'source', '') : '',
            });
        }
    }

    const cs = kid(root, 'components');
    if (cs) {
        for (const c of kids(cs, 'comp')) {
            const ls = kid(c, 'libsource');
            const sp = kid(c, 'sheetpath');
            D.comps.push({
                ref: S1(c, 'ref', ''), value: S1(c, 'value', ''), fp: S1(c, 'footprint', ''),
                ds: S1(c, 'datasheet', ''),
                lib: ls ? (S1(ls, 'lib', '') + ':' + S1(ls, 'part', '')) : '',
                sheet: sp ? S1(sp, 'names', '') : '',
                tstamp: S1(c, 'tstamp', ''),
            });
        }
    }

    const lp = kid(root, 'libparts');
    if (lp) D.libparts = kids(lp, 'libpart').length;

    const ns = kid(root, 'nets');
    if (ns) {
        for (const n of kids(ns, 'net')) {
            const nodes = kids(n, 'node').map(x => ({
                ref: S1(x, 'ref', ''), pin: S1(x, 'pin', ''),
                fn: S1(x, 'pinfunction', ''), ty: S1(x, 'pintype', ''),
            }));
            D.nets.push({ code: +S1(n, 'code', '0'), name: S1(n, 'name', ''), nodes });
        }
    }
    D.nets.sort((a, b) => a.code - b.code);
    return D;
}

export const parseNetlistText = (src: string, fname: string): NetlistDoc => parseNetlist(parseSexpr(src), fname);
