import { strFromU8, unzipSync } from 'fflate';
import { descendants, firstKid, kidsNamed, parseXml, textOf } from './xml';

// Outlines and mind maps: OPML, FreeMind / Freeplane (.mm), XMind (.xmind),
// SimpleMind (.smmx) and MindManager (.mmap) are read into one tree, drawn
// as a map around the centre or as an outline.

export interface MindNode {
    text: string;
    children: MindNode[];
    /** The side of the centre a first-level branch was drawn on in the file. */
    side?: 'left' | 'right';
    url?: string;
    /** OPML: the address of a feed (an RSS subscription list). */
    feed?: string;
    note?: string;
}

export interface MindMapData {
    sheets: { title: string; root: MindNode }[];
    count: number;
}

const MAX_NODES = 4000;
const MAX_DEPTH = 40;
const MAX_ENTRY = 64 * 1024 * 1024;

class Budget {
    left = MAX_NODES;
    take(): boolean {
        return this.left-- > 0;
    }
}

const node = (text: string, extra: Partial<MindNode> = {}): MindNode => ({ text, children: [], ...extra });

function opml(root: Element, budget: Budget): MindMapData['sheets'] {
    const head = firstKid(root, 'head');
    const body = firstKid(root, 'body');
    if (!body) throw new Error('format');
    const walk = (el: Element, depth: number): MindNode[] =>
        kidsNamed(el, 'outline').flatMap((o) => {
            if (!budget.take()) return [];
            const n = node(o.getAttribute('text') || o.getAttribute('title') || '', {
                url: o.getAttribute('htmlUrl') || o.getAttribute('url') || undefined,
                feed: o.getAttribute('xmlUrl') || undefined,
                note: o.getAttribute('_note') || undefined,
            });
            if (depth < MAX_DEPTH) n.children = walk(o, depth + 1);
            return [n];
        });
    const title = textOf(head && firstKid(head, 'title')) || 'OPML';
    const top = node(title);
    top.children = walk(body, 0);
    return [{ title, root: top }];
}

function freemind(root: Element, budget: Budget): MindMapData['sheets'] {
    const top = firstKid(root, 'node');
    if (!top) throw new Error('format');
    const build = (el: Element, depth: number): MindNode => {
        const rich = kidsNamed(el, 'richcontent');
        const body = rich.find((r) => r.getAttribute('TYPE') === 'NODE');
        const note = rich.find((r) => r.getAttribute('TYPE') === 'NOTE');
        const pos = el.getAttribute('POSITION');
        const n = node(el.getAttribute('TEXT') ?? textOf(body), {
            url: el.getAttribute('LINK') || undefined,
            side: pos === 'left' || pos === 'right' ? pos : undefined,
            note: note ? textOf(note) : undefined,
        });
        if (depth < MAX_DEPTH) for (const c of kidsNamed(el, 'node')) if (budget.take()) n.children.push(build(c, depth + 1));
        return n;
    };
    const r = build(top, 0);
    return [{ title: r.text, root: r }];
}

interface XmindTopic { title?: string; href?: string; notes?: { plain?: { content?: string } }; children?: { attached?: XmindTopic[] } }

function xmindJson(text: string, budget: Budget): MindMapData['sheets'] {
    const sheets: unknown = JSON.parse(text);
    if (!Array.isArray(sheets)) throw new Error('format');
    const build = (t: XmindTopic, depth: number): MindNode => {
        const n = node(t.title ?? '', { url: t.href, note: t.notes?.plain?.content });
        if (depth < MAX_DEPTH) for (const c of t.children?.attached ?? []) if (budget.take()) n.children.push(build(c, depth + 1));
        return n;
    };
    return sheets.flatMap((s: { title?: string; rootTopic?: XmindTopic }) => (s.rootTopic ? [{ title: s.title || s.rootTopic.title || '', root: build(s.rootTopic, 0) }] : []));
}

function xmindXml(root: Element, budget: Budget): MindMapData['sheets'] {
    const build = (t: Element, depth: number): MindNode => {
        const n = node(textOf(firstKid(t, 'title')), { url: t.getAttribute('xlink:href') ?? undefined });
        const children = firstKid(t, 'children');
        if (children && depth < MAX_DEPTH) {
            for (const group of kidsNamed(children, 'topics')) {
                if (group.getAttribute('type') && group.getAttribute('type') !== 'attached') continue;
                for (const c of kidsNamed(group, 'topic')) if (budget.take()) n.children.push(build(c, depth + 1));
            }
        }
        return n;
    };
    return kidsNamed(root, 'sheet').flatMap((s) => {
        const t = firstKid(s, 'topic');
        return t ? [{ title: textOf(firstKid(s, 'title')) || textOf(firstKid(t, 'title')), root: build(t, 0) }] : [];
    });
}

function simplemind(root: Element, budget: Budget): MindMapData['sheets'] {
    const topics = descendants(root, 'topic');
    const byId = new Map<string, Element>();
    for (const t of topics) byId.set(t.getAttribute('id') ?? '', t);
    const childrenOf = new Map<string, Element[]>();
    for (const t of topics) {
        const p = t.getAttribute('parent') ?? '-1';
        (childrenOf.get(p) ?? childrenOf.set(p, []).get(p)!).push(t);
    }
    const top = topics.find((t) => (t.getAttribute('parent') ?? '-1') === '-1');
    if (!top) throw new Error('format');
    const rootX = Number(top.getAttribute('x') ?? 0);
    const build = (t: Element, depth: number): MindNode => {
        const n = node((t.getAttribute('text') ?? '').replace(/\\N/g, ' ').trim(), { note: firstKid(t, 'note')?.textContent ?? undefined });
        if (depth === 1) n.side = Number(t.getAttribute('x') ?? 0) < rootX ? 'left' : 'right';
        if (depth < MAX_DEPTH) for (const c of childrenOf.get(t.getAttribute('id') ?? '') ?? []) if (budget.take() && c !== t) n.children.push(build(c, depth + 1));
        return n;
    };
    const r = build(top, 0);
    return [{ title: r.text, root: r }];
}

function mindmanager(root: Element, budget: Budget): MindMapData['sheets'] {
    const one = descendants(root, 'OneTopic')[0];
    const top = one && firstKid(one, 'Topic');
    if (!top) throw new Error('format');
    const build = (t: Element, depth: number): MindNode => {
        const n = node(firstKid(t, 'Text')?.getAttribute('PlainText') ?? textOf(firstKid(t, 'Text')));
        const sub = firstKid(t, 'SubTopics');
        if (sub && depth < MAX_DEPTH) for (const c of kidsNamed(sub, 'Topic')) if (budget.take()) n.children.push(build(c, depth + 1));
        return n;
    };
    const r = build(top, 0);
    return [{ title: r.text, root: r }];
}

function countNodes(n: MindNode): number {
    return 1 + n.children.reduce((s, c) => s + countNodes(c), 0);
}

export function parseMindMap(bytes: Uint8Array, filename: string): MindMapData {
    const ext = filename.slice(filename.lastIndexOf('.') + 1).toLowerCase();
    const budget = new Budget();
    let sheets: MindMapData['sheets'];
    const zipped = (names: RegExp) => unzipSync(bytes, { filter: (f) => names.test(f.name) && f.originalSize < MAX_ENTRY });
    if (ext === 'xmind') {
        const files = zipped(/^content\.(?:json|xml)$/);
        if (files['content.json']) sheets = xmindJson(strFromU8(files['content.json']), budget);
        else if (files['content.xml']) sheets = xmindXml(parseXml(strFromU8(files['content.xml'])).documentElement, budget);
        else throw new Error('format');
    } else if (ext === 'smmx') {
        const files = zipped(/(?:^|\/)mindmap\.xml$/i);
        const name = Object.keys(files)[0];
        if (!name) throw new Error('format');
        sheets = simplemind(parseXml(strFromU8(files[name])).documentElement, budget);
    } else if (ext === 'mmap') {
        const files = zipped(/^Document\.xml$/i);
        const name = Object.keys(files)[0];
        if (!name) throw new Error('format');
        sheets = mindmanager(parseXml(strFromU8(files[name])).documentElement, budget);
    } else {
        const root = parseXml(new TextDecoder('utf-8').decode(bytes)).documentElement;
        sheets = root.localName === 'opml' ? opml(root, budget) : freemind(root, budget);
    }
    if (!sheets.length) throw new Error('empty');
    return { sheets, count: sheets.reduce((s, x) => s + countNodes(x.root), 0) };
}
