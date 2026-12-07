// Twee (.tw, .twee): the plain-text form of a Twine story. A passage starts with `:: Name [tags]
// {"position":"x,y"}`; its text runs to the next header. Links are `[[text]]`, `[[text->target]]`,
// `[[target<-text]]`, `[[text|target]]` (a `][` setter after the target is dropped); the common
// `<<goto>>`/`<<link>>` and `(goto:)`/`(link-goto:)` macros count as links too.

import { FormatError } from '../devArtifact/model';
import { TWINE_INK } from './palette';

export interface Passage {
    name: string;
    tags: string[];
    text: string;
    words: number;
    links: string[];
    /** A story-wide passage (title, data, script, stylesheet), not a place the reader goes. */
    special: boolean;
}

export interface TwineDoc {
    title: string;
    ifid: string;
    format: string;
    start: string;
    passages: Passage[];
    /** Links whose target is no passage. */
    broken: Array<{ from: string; to: string }>;
    /** Story passages nobody links to and that are not the start. */
    unreachable: Set<string>;
    inbound: Map<string, number>;
    raw: string;
}

const MAX_PASSAGES = 20_000;
const SPECIAL = new Set(['StoryTitle', 'StoryData', 'StoryInit', 'StoryAuthor', 'StoryMenu', 'StoryCaption', 'StoryBanner', 'StoryDisplayTitle', 'StorySubtitle', 'StoryShare', 'PassageReady', 'PassageDone', 'PassageHeader', 'PassageFooter', 'StoryStylesheet', 'StoryScript']);
const SPECIAL_TAGS = new Set(['script', 'stylesheet', 'widget', 'init', 'Twine.image']);

const unescapeName = (s: string): string => s.replace(/\\([[\]{}\\])/g, '$1');

function parseHeader(rest: string): { name: string; tags: string[] } {
    let s = rest.trim();
    s = s.replace(/\s*\{[^{}]*\}\s*$/, '').replace(/\s*<\d+(?:\.\d+)?,\d+(?:\.\d+)?>\s*$/, '');
    let tags: string[] = [];
    const m = /(^|[^\\])\[([^\]]*)\]\s*$/.exec(s);
    if (m) {
        tags = m[2].split(/\s+/).filter(Boolean);
        s = s.slice(0, m.index + m[1].length).trim();
    }
    return { name: unescapeName(s), tags };
}

function linksOf(text: string): string[] {
    const out: string[] = [];
    for (const m of text.matchAll(/\[\[([^\]]+?)\]\]/g)) {
        let inner = m[1];
        const setter = inner.indexOf('][');
        if (setter >= 0) inner = inner.slice(0, setter);
        let target = inner;
        const arrowR = inner.lastIndexOf('->');
        const arrowL = inner.indexOf('<-');
        if (arrowR >= 0) target = inner.slice(arrowR + 2);
        else if (arrowL >= 0) target = inner.slice(0, arrowL);
        else if (inner.includes('|')) target = inner.slice(inner.lastIndexOf('|') + 1);
        target = target.trim();
        // A link to a web page is not a passage.
        if (target && !/^[a-z][a-z0-9+.-]*:\/\//i.test(target) && !target.startsWith('mailto:')) out.push(target);
    }
    for (const m of text.matchAll(/<<goto\s+["']([^"']+)["']/g)) out.push(m[1]);
    for (const m of text.matchAll(/<<(?:link|button)\s+["'][^"']*["']\s+["']([^"']+)["']/g)) out.push(m[1]);
    for (const m of text.matchAll(/\((?:goto|link-goto|click-goto|link-reveal-goto):\s*(?:"[^"]*"\s*,\s*)?"([^"]+)"/g)) out.push(m[1]);
    return out;
}

export function parseTwee(raw: string): TwineDoc {
    const src = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const lines = src.split('\n');
    const passages: Passage[] = [];
    let head: { name: string; tags: string[] } | null = null;
    let body: string[] = [];
    const flush = () => {
        if (!head) return;
        const text = body.join('\n').replace(/\s+$/, '');
        const special = SPECIAL.has(head.name) || head.tags.some(t => SPECIAL_TAGS.has(t));
        passages.push({
            name: head.name, tags: head.tags, text, special,
            words: special ? 0 : text.split(/\s+/).filter(Boolean).length,
            links: special ? [] : [...new Set(linksOf(text))],
        });
    };
    for (const line of lines) {
        if (line.startsWith('::') && passages.length < MAX_PASSAGES) {
            flush();
            head = parseHeader(line.slice(2));
            body = [];
        } else if (head) body.push(line);
    }
    flush();
    if (passages.length === 0) throw new FormatError('noPassages');

    const byName = new Map(passages.map(p => [p.name, p]));
    let title = byName.get('StoryTitle')?.text.trim() ?? '';
    let ifid = '', format = '', start = 'Start';
    const data = byName.get('StoryData')?.text;
    if (data) {
        try {
            const j = JSON.parse(data) as Record<string, unknown>;
            ifid = typeof j.ifid === 'string' ? j.ifid : '';
            format = [j.format, j['format-version']].filter(v => typeof v === 'string').join(' ');
            if (typeof j.start === 'string') start = j.start;
        } catch { /* a StoryData that is not JSON is shown as a passage */ }
    }
    if (!title) title = byName.get('StoryDisplayTitle')?.text.trim() ?? '';

    const inbound = new Map<string, number>();
    const broken: Array<{ from: string; to: string }> = [];
    for (const p of passages) {
        for (const to of p.links) {
            inbound.set(to, (inbound.get(to) ?? 0) + 1);
            if (!byName.has(to)) broken.push({ from: p.name, to });
        }
    }
    const reached = new Set<string>();
    const queue = byName.has(start) ? [start] : [];
    while (queue.length) {
        const n = queue.pop()!;
        if (reached.has(n)) continue;
        reached.add(n);
        for (const to of byName.get(n)?.links ?? []) if (byName.has(to)) queue.push(to);
    }
    const unreachable = new Set(passages.filter(p => !p.special && !reached.has(p.name)).map(p => p.name));
    return { title, ifid, format, start, passages, broken, unreachable, inbound, raw: src };
}

const q = (s: string): string => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ')}"`;
const short = (s: string): string => (s.length > 36 ? `${s.slice(0, 35)}…` : s);

export const MAX_GRAPH_PASSAGES = 400;

/** The story map as Graphviz source: passages as boxes, links as arrows; the start is green, passages nobody reaches amber and dashed, missing targets red. */
export function twineToDot(doc: TwineDoc): { dot: string; nodes: number } {
    const story = doc.passages.filter(p => !p.special).slice(0, MAX_GRAPH_PASSAGES);
    const ids = new Map(story.map((p, i) => [p.name, `p${i}`]));
    const lines = [
        'digraph twine {',
        '  rankdir=LR; nodesep=0.25; ranksep=0.5; bgcolor="transparent";',
        `  node [shape=box, style="rounded,filled", fontname="Helvetica", fontsize=10, fontcolor="${TWINE_INK.text}", color="${TWINE_INK.stroke}", fillcolor="${TWINE_INK.node}"];`,
        `  edge [color="${TWINE_INK.edge}", arrowsize=0.7];`,
    ];
    for (const p of story) {
        const attrs = [`label=${q(short(p.name))}`];
        if (p.name === doc.start) attrs.push(`fillcolor="${TWINE_INK.start}"`, 'penwidth=2');
        else if (doc.unreachable.has(p.name)) attrs.push(`fillcolor="${TWINE_INK.orphan}"`, 'style="rounded,filled,dashed"');
        lines.push(`  ${ids.get(p.name)} [${attrs.join(', ')}];`);
    }
    const missing = new Map<string, string>();
    for (const p of story) {
        for (const to of p.links) {
            let id = ids.get(to);
            if (!id) {
                if (missing.size >= 200) continue;
                id = missing.get(to);
                if (!id) {
                    id = `m${missing.size}`;
                    missing.set(to, id);
                    lines.push(`  ${id} [label=${q(short(to))}, fillcolor="${TWINE_INK.broken}", style="rounded,filled,dashed"];`);
                }
            }
            lines.push(`  ${ids.get(p.name)} -> ${id};`);
        }
    }
    lines.push('}');
    return { dot: lines.join('\n'), nodes: story.length };
}
