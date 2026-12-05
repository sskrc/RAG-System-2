import { strFromU8, unzipSync } from 'fflate';
import { text, type Block, type Doc, type Inline } from './types';
import { firstKid, kidsNamed, parseXml } from './xml';

// Hancom HWPX (a zip of XML): the paragraphs of every section, tables
// included. The old binary .hwp is not read.

const MAX_ENTRY = 64 * 1024 * 1024;

function paragraphText(p: Element): string {
    let out = '';
    const walk = (el: Element) => {
        for (const n of Array.from(el.childNodes)) {
            if (n.nodeType === 3) out += n.textContent ?? '';
            else if (n.nodeType === 1) {
                const e = n as Element;
                if (e.localName === 'tab') out += '\t';
                else if (e.localName === 'lineBreak') out += '\n';
                else if (e.localName === 'tbl' || e.localName === 'pic' || e.localName === 'drawingObject') continue;
                else walk(e);
            }
        }
    };
    for (const run of kidsNamed(p, 'run')) for (const t of kidsNamed(run, 't')) walk(t);
    return out;
}

function inlineOf(s: string): Inline {
    const out: Inline = [];
    s.split('\n').forEach((line, i) => {
        if (i) out.push({ k: 'br' });
        out.push(text(line));
    });
    return out;
}

function section(root: Element, out: Block[], depth = 0): void {
    for (const p of kidsNamed(root, 'p')) {
        if (depth > 8) break;
        const s = paragraphText(p);
        if (s.trim()) out.push({ k: 'para', c: inlineOf(s) });
        for (const run of kidsNamed(p, 'run')) {
            for (const tbl of kidsNamed(run, 'tbl')) {
                const rows: Inline[][] = kidsNamed(tbl, 'tr').map((tr) =>
                    kidsNamed(tr, 'tc').map((tc) => {
                        const cell: Block[] = [];
                        section(firstKid(tc, 'subList') ?? tc, cell, depth + 1);
                        return cell.flatMap((b, i): Inline => (b.k === 'para' ? [...(i ? [text(' ')] : []), ...b.c] : []));
                    }),
                );
                out.push({ k: 'table', rows });
            }
        }
    }
}

export function parseHwpx(bytes: Uint8Array): Doc {
    const files = unzipSync(bytes, { filter: (f) => /^Contents\/section\d+\.xml$/i.test(f.name) && f.originalSize < MAX_ENTRY });
    const names = Object.keys(files).sort((a, b) => Number(/(\d+)\.xml$/.exec(a)?.[1]) - Number(/(\d+)\.xml$/.exec(b)?.[1]));
    if (!names.length) throw new Error('format');
    const out: Block[] = [];
    for (const n of names) {
        const root = parseXml(strFromU8(files[n])).documentElement;
        section(root, out);
    }
    return { blocks: out };
}
