// Screenplays: Fountain (plain text), Final Draft (.fdx, XML) and Celtx (.celtx, a zip whose script is
// HTML). All three are reduced to one list of elements (scene heading, action, character, dialogue,
// parenthetical, transition, ...) that the viewer sets in the usual screenplay layout.

import { unzipSync } from 'fflate';
import { FormatError } from '../devArtifact/model';

export type ElementType = 'scene' | 'action' | 'character' | 'dialogue' | 'parenthetical' | 'transition' | 'centered' | 'section' | 'synopsis' | 'shot' | 'pagebreak';

export interface ScriptElement { type: ElementType; text: string; scene?: string; depth?: number }

export interface ScriptDoc {
    format: 'fountain' | 'fdx' | 'celtx';
    title: string;
    meta: Array<[string, string]>;
    elements: ScriptElement[];
    scenes: number;
    characters: Array<{ name: string; blocks: number; words: number }>;
    pages: number;
    raw: string;
}

const MAX_ELEMENTS = 50_000;

const SCENE = /^(?:INT|EXT|EST|INT\.?\/EXT|EXT\.?\/INT|I\/E)[. ]/i;
const TITLE_KEY = /^([A-Za-z][A-Za-z ]*):[ \t]*(.*)$/;

const cleanName = (s: string): string => s.replace(/\([^)]*\)/g, '').replace(/\^$/, '').replace(/^@/, '').trim().toUpperCase();
const hasLower = (s: string): boolean => /[a-z]/.test(s.replace(/\([^)]*\)/g, ''));
const hasLetter = (s: string): boolean => /[A-Za-zÀ-￿]/.test(s.replace(/\([^)]*\)/g, ''));

function finish(format: ScriptDoc['format'], title: string, meta: Array<[string, string]>, elements: ScriptElement[], raw: string): ScriptDoc {
    const chars = new Map<string, { blocks: number; words: number }>();
    let lastChar = '';
    let scenes = 0;
    let lines = 0;
    for (const e of elements) {
        if (e.type === 'scene') scenes++;
        if (e.type === 'character') {
            lastChar = cleanName(e.text);
            const c = chars.get(lastChar) ?? { blocks: 0, words: 0 };
            c.blocks++;
            chars.set(lastChar, c);
        } else if (e.type === 'dialogue' && lastChar) {
            const c = chars.get(lastChar);
            if (c) c.words += e.text.split(/\s+/).filter(Boolean).length;
        } else if (e.type !== 'parenthetical') lastChar = '';
        const width = e.type === 'dialogue' ? 35 : e.type === 'parenthetical' ? 25 : 60;
        lines += e.type === 'pagebreak' ? 0 : Math.max(1, Math.ceil(e.text.length / width)) + (e.type === 'character' || e.type === 'parenthetical' || e.type === 'dialogue' ? 0 : 1);
    }
    return {
        format, title, meta, elements, scenes, raw,
        characters: [...chars].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.blocks - a.blocks),
        pages: Math.max(1, Math.round(lines / 55)),
    };
}

function parseFountain(text: string): ScriptDoc {
    const src = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\[\[[\s\S]*?\]\]/g, '');
    const lines = src.split('\n');
    let i = 0;
    const meta: Array<[string, string]> = [];
    if (lines[0] && TITLE_KEY.test(lines[0]) && !SCENE.test(lines[0])) {
        let key = '';
        while (i < lines.length && lines[i].trim() !== '') {
            const m = TITLE_KEY.exec(lines[i]);
            if (m && !/^\s/.test(lines[i])) { key = m[1].trim(); meta.push([key, m[2].trim()]); } else if (meta.length) meta[meta.length - 1][1] += `${meta[meta.length - 1][1] ? '\n' : ''}${lines[i].trim()}`;
            i++;
        }
    }
    const title = meta.find(([k]) => k.toLowerCase() === 'title')?.[1].replace(/\n/g, ' ').replace(/<\/?[a-z]+>|[*_]/gi, '') ?? '';
    const els: ScriptElement[] = [];
    let dialogue = false;
    let prevBlank = true;
    for (; i < lines.length && els.length < MAX_ELEMENTS; i++) {
        const raw = lines[i];
        const t = raw.trim();
        if (t === '') {
            dialogue = false;
            prevBlank = true;
            continue;
        }
        const nextBlank = i + 1 >= lines.length || lines[i + 1].trim() === '';
        const wasBlank = prevBlank;
        prevBlank = false;
        if (/^={3,}$/.test(t)) { els.push({ type: 'pagebreak', text: '' }); continue; }
        if (t.startsWith('#') && !t.startsWith('#!')) {
            const depth = /^#+/.exec(t)![0].length;
            els.push({ type: 'section', text: t.slice(depth).trim(), depth });
            continue;
        }
        if (t.startsWith('=')) { els.push({ type: 'synopsis', text: t.slice(1).trim() }); continue; }
        if (dialogue) {
            els.push({ type: t.startsWith('(') ? 'parenthetical' : 'dialogue', text: t });
            continue;
        }
        if ((t.startsWith('.') && !t.startsWith('..')) || (wasBlank && SCENE.test(t))) {
            const body = t.startsWith('.') ? t.slice(1).trim() : t;
            const num = /\s#([\w.-]+)#\s*$/.exec(body);
            els.push({ type: 'scene', text: num ? body.slice(0, num.index) : body, scene: num?.[1] });
            continue;
        }
        if (t.startsWith('!')) { els.push({ type: 'action', text: t.slice(1) }); continue; }
        if (t.startsWith('>') && t.endsWith('<')) { els.push({ type: 'centered', text: t.slice(1, -1).trim() }); continue; }
        if (t.startsWith('>')) { els.push({ type: 'transition', text: t.slice(1).trim() }); continue; }
        if (wasBlank && nextBlank && !hasLower(t) && /TO:$/.test(t)) { els.push({ type: 'transition', text: t }); continue; }
        if (t.startsWith('~')) { els.push({ type: 'action', text: t.slice(1).trim() }); continue; }
        if (wasBlank && !nextBlank && (t.startsWith('@') || (!hasLower(t) && hasLetter(t)))) {
            els.push({ type: 'character', text: t.replace(/^@/, '').replace(/\s*\^$/, '') });
            dialogue = true;
            continue;
        }
        const last = els[els.length - 1];
        if (!wasBlank && last?.type === 'action') last.text += `\n${t}`;
        else els.push({ type: 'action', text: t });
    }
    return finish('fountain', title, meta, els, src);
}

const decodeEntities = (s: string): string => s
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&');

const FDX_TYPES: Record<string, ElementType> = {
    'scene heading': 'scene', action: 'action', character: 'character', dialogue: 'dialogue', parenthetical: 'parenthetical',
    transition: 'transition', shot: 'shot', general: 'action',
};

function parseFdx(text: string): ScriptDoc {
    if (!/<FinalDraft[\s>]/.test(text)) throw new FormatError('notFdx');
    const body = text.replace(/<TitlePage[\s\S]*?<\/TitlePage>/, '');
    const titleBlock = /<TitlePage[\s\S]*?<\/TitlePage>/.exec(text)?.[0] ?? '';
    const meta: Array<[string, string]> = [];
    const paragraph = /<Paragraph\b([^>]*?)(?:\/>|>([\s\S]*?)<\/Paragraph>)/g;
    const textOf = (inner: string): string => {
        const parts: string[] = [];
        for (const m of inner.matchAll(/<Text\b[^>]*?(?:\/>|>([\s\S]*?)<\/Text>)/g)) parts.push(decodeEntities((m[1] ?? '').replace(/<[^>]+>/g, '')));
        return parts.join('');
    };
    for (const m of titleBlock.matchAll(paragraph)) {
        const t = textOf(m[2] ?? '').trim();
        if (t) meta.push([/Type="([^"]*)"/.exec(m[1])?.[1] ?? '', t]);
    }
    const els: ScriptElement[] = [];
    for (const m of body.matchAll(paragraph)) {
        if (els.length >= MAX_ELEMENTS) break;
        const type = FDX_TYPES[(/Type="([^"]*)"/.exec(m[1])?.[1] ?? 'Action').toLowerCase()] ?? 'action';
        const t = textOf(m[2] ?? '');
        if (t.trim() === '' && type !== 'action') continue;
        els.push({ type, text: t, scene: type === 'scene' ? /\bNumber="([^"]*)"/.exec(m[2] ?? '')?.[1] : undefined });
    }
    if (els.length === 0) throw new FormatError('noScript');
    const title = meta.find(([k, v]) => /title/i.test(k) && v)?.[1] ?? '';
    return finish('fdx', title, meta, els, text);
}

const CELTX_CLASSES: Record<string, ElementType> = {
    sceneheading: 'scene', action: 'action', character: 'character', dialog: 'dialogue', dialogue: 'dialogue', parenthetical: 'parenthetical',
    transition: 'transition', shot: 'shot', text: 'action',
};

const MAX_CELTX_ENTRY = 32 * 1024 * 1024;

function parseCeltx(bytes: Uint8Array): ScriptDoc {
    let files: Record<string, Uint8Array>;
    try {
        files = unzipSync(bytes, { filter: f => f.originalSize <= MAX_CELTX_ENTRY && /\.(html?|xml|rdf)$/i.test(f.name) });
    } catch {
        throw new FormatError('notZip');
    }
    const names = Object.keys(files);
    const scriptName = names.find(n => /(^|\/)script[^/]*\.html?$/i.test(n)) ?? names.find(n => /\.html?$/i.test(n));
    if (!scriptName) throw new FormatError('noScript', names.join(', '));
    const html = new TextDecoder('utf-8').decode(files[scriptName]);
    const els: ScriptElement[] = [];
    for (const m of html.matchAll(/<p\b([^>]*)>([\s\S]*?)<\/p>/gi)) {
        if (els.length >= MAX_ELEMENTS) break;
        const cls = /class="([^"]*)"/i.exec(m[1])?.[1].toLowerCase() ?? 'action';
        const type = CELTX_CLASSES[cls.split(/\s+/)[0]] ?? 'action';
        const t = decodeEntities(m[2].replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')).trim();
        if (t) els.push({ type, text: type === 'scene' || type === 'character' || type === 'transition' ? t.toUpperCase() : t });
    }
    if (els.length === 0) throw new FormatError('noScript', scriptName);
    const rdf = names.find(n => /\.rdf$/i.test(n));
    const title = rdf ? /<dc:title[^>]*>([^<]*)</i.exec(new TextDecoder('utf-8').decode(files[rdf]))?.[1] ?? '' : '';
    return finish('celtx', decodeEntities(title), [['file', scriptName]], els, html);
}

export function parseScript(bytes: Uint8Array, filename: string): ScriptDoc {
    const name = filename.toLowerCase();
    if (name.endsWith('.celtx')) return parseCeltx(bytes);
    const text = new TextDecoder('utf-8').decode(bytes);
    return name.endsWith('.fdx') ? parseFdx(text) : parseFountain(text);
}
