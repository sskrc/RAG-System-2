import { linkNode } from './inline';
import { text, type Block, type Doc, type Inline, type ListItem } from './types';
import { descendants, firstKid, kidsNamed, parseXml, textOf } from './xml';

// Evernote export (.enex): each note becomes a section (its title is the
// heading) with its ENML body drawn as blocks. The body is never turned into
// HTML: only the elements handled below are read, so no tag or attribute of
// the note survives except a link address that passes `safeHref`. A picture
// is shown when its resource carries PNG / JPEG / GIF / WebP data.

const MAX_NOTES = 500;
const MAX_IMAGE_B64 = 6 * 1024 * 1024;
const IMAGE_MIME = /^image\/(?:png|jpeg|gif|webp)$/;

interface Resource { mime: string; b64: string; name: string; used: boolean }

function resourcesOf(note: Element): Resource[] {
    return kidsNamed(note, 'resource').map((r) => ({
        mime: textOf(firstKid(r, 'mime')).toLowerCase(),
        b64: (firstKid(r, 'data')?.textContent ?? '').replace(/\s+/g, ''),
        name: textOf(firstKid(firstKid(r, 'resource-attributes') ?? r, 'file-name')),
        used: false,
    }));
}

const BLOCKS = new Set(['div', 'p', 'section', 'article', 'center', 'body']);

function enmlBlocks(root: Element, resources: Resource[]): Block[] {
    const out: Block[] = [];
    let buf: Inline = [];
    const flush = () => {
        if (buf.some((n) => n.k !== 'text' || n.v.trim())) out.push({ k: 'para', c: buf });
        buf = [];
    };
    const inlineOf = (el: Element, depth: number): Inline => {
        const save = buf;
        buf = [];
        walkChildren(el, depth + 1);
        const r = buf;
        buf = save;
        return r;
    };
    // The blocks a subtree adds to `out`, taken out again so `out` stays as it was.
    const blocksOf = (el: Element, depth: number): Block[] => {
        flush();
        const saved = out.splice(0, out.length);
        walkChildren(el, depth + 1);
        flush();
        const mine = out.splice(0, out.length);
        out.push(...saved);
        return mine;
    };
    function walkChildren(el: Element, depth: number): void {
        for (const n of Array.from(el.childNodes)) {
            if (n.nodeType === 3) {
                const v = (n.textContent ?? '').replace(/\s+/g, ' ');
                if (v.trim() || buf.length) buf.push(text(v));
            } else if (n.nodeType === 1 && depth < 60) walk(n as Element, depth);
        }
    }
    function walk(el: Element, depth: number): void {
        const name = el.localName.toLowerCase();
        if (name === 'script' || name === 'style') return;
        if (BLOCKS.has(name)) {
            flush();
            walkChildren(el, depth);
            flush();
        } else if (/^h[1-6]$/.test(name)) {
            flush();
            out.push({ k: 'heading', level: Math.min(6, Number(name[1]) + 1), c: inlineOf(el, depth) });
        } else if (name === 'br') buf.push({ k: 'br' });
        else if (name === 'hr') {
            flush();
            out.push({ k: 'hr' });
        } else if (name === 'ul' || name === 'ol') {
            flush();
            const items: ListItem[] = Array.from(el.children)
                .filter((c) => c.localName === 'li')
                .map((li) => ({ blocks: blocksOf(li, depth) }));
            out.push({ k: 'list', ordered: name === 'ol', items });
        } else if (name === 'pre') {
            flush();
            out.push({ k: 'code', text: el.textContent ?? '' });
        } else if (name === 'blockquote') {
            flush();
            out.push({ k: 'quote', c: blocksOf(el, depth) });
        } else if (name === 'table') {
            flush();
            const rows = descendants(el, 'tr').map((tr) => Array.from(tr.children).filter((c) => /^t[dh]$/i.test(c.localName)).map((c) => inlineOf(c, depth)));
            out.push({ k: 'table', rows });
        } else if (name === 'b' || name === 'strong') buf.push({ k: 'strong', c: inlineOf(el, depth) });
        else if (name === 'i' || name === 'em') buf.push({ k: 'em', c: inlineOf(el, depth) });
        else if (name === 'u') buf.push({ k: 'u', c: inlineOf(el, depth) });
        else if (name === 's' || name === 'strike' || name === 'del') buf.push({ k: 'del', c: inlineOf(el, depth) });
        else if (name === 'code' || name === 'tt') buf.push({ k: 'code', c: [text(el.textContent ?? '')] });
        else if (name === 'sub' || name === 'sup') buf.push({ k: name, c: inlineOf(el, depth) });
        else if (name === 'a') buf.push(linkNode(el.getAttribute('href') ?? '', inlineOf(el, depth)));
        else if (name === 'en-todo') buf.push(text(el.getAttribute('checked') === 'true' ? '☑ ' : '☐ '));
        else if (name === 'en-crypt') buf.push({ k: 'em', c: [text('[encrypted]')] });
        else if (name === 'en-media') {
            flush();
            const type = (el.getAttribute('type') ?? '').toLowerCase();
            const res = resources.find((r) => !r.used && r.mime === type) ?? resources.find((r) => r.mime === type);
            if (res) res.used = true;
            const ok = res && IMAGE_MIME.test(res.mime) && res.b64.length > 0 && res.b64.length <= MAX_IMAGE_B64 && /^[A-Za-z0-9+/=]+$/.test(res.b64);
            out.push({ k: 'figure', alt: res?.name || type || 'media', src: ok ? `data:${res.mime};base64,${res.b64}` : undefined });
        } else walkChildren(el, depth);
    }
    walkChildren(root, 0);
    flush();
    return out;
}

/** The body text of a note whose ENML is not well-formed XML: tags dropped. */
const looseText = (enml: string): string => enml.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

export function parseEnex(source: string): Doc {
    const root = parseXml(source).documentElement;
    const notes = kidsNamed(root, 'note');
    if (!notes.length) throw new Error('empty');
    const out: Block[] = [];
    for (const note of notes.slice(0, MAX_NOTES)) {
        out.push({ k: 'heading', level: 1, c: [text(textOf(firstKid(note, 'title')) || '(untitled)')] });
        const meta: string[] = [];
        const created = textOf(firstKid(note, 'created'));
        const m = /^(\d{4})(\d\d)(\d\d)/.exec(created);
        if (m) meta.push(`${m[1]}-${m[2]}-${m[3]}`);
        const tags = kidsNamed(note, 'tag').map((t) => textOf(t)).filter(Boolean);
        if (tags.length) meta.push(tags.map((t) => `#${t}`).join(' '));
        if (meta.length) out.push({ k: 'para', c: [{ k: 'em', c: [text(meta.join(' · '))] }] });
        const enml = firstKid(note, 'content')?.textContent ?? '';
        try {
            const body = parseXml(enml).documentElement;
            out.push(...enmlBlocks(body, resourcesOf(note)));
        } catch {
            if (enml.trim()) out.push({ k: 'para', c: [text(looseText(enml))] });
        }
    }
    return { blocks: out };
}
