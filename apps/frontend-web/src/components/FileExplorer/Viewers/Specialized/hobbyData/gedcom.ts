import { descendants, kid, kids, parseXml, txt, type XNode } from './xml';
import { decodeText, decodeWith, splitLines } from './text';

// GEDCOM 5.5 / 5.5.1 / 7 (a line-numbered tree of tags) and, when the file is a
// zip, GEDCOM X (.gedx: persons and relationships in XML). Both end up in the
// same person / family model.

export interface GedEvent {
    tag: string;
    type: string;
    value: string;
    date: string;
    place: string;
    note: string;
    sources: string[];
}

export interface GedPerson {
    id: string;
    names: string[];
    name: string;
    sex: string;
    events: GedEvent[];
    famc: string[];
    fams: string[];
    notes: string[];
    birth: string;
    death: string;
    birthPlace: string;
    deathPlace: string;
}

export interface GedFamily {
    id: string;
    husb: string;
    wife: string;
    chil: string[];
    events: GedEvent[];
}

export interface GedcomData {
    people: GedPerson[];
    byId: Map<string, GedPerson>;
    families: Map<string, GedFamily>;
    header: Array<[string, string]>;
    encoding: string;
}

interface GNode {
    level: number;
    tag: string;
    xref: string;
    value: string;
    children: GNode[];
}

const MAX_NODES = 2_000_000;

// ---- ANSEL (the default character set of old GEDCOM) ----------------------

const ANSEL_SINGLE: Readonly<Record<number, string>> = {
    0xa1: 'Ł', 0xa2: 'Ø', 0xa3: 'Đ', 0xa4: 'Þ', 0xa5: 'Æ', 0xa6: 'Œ', 0xa7: 'ʹ', 0xa8: '·', 0xa9: '♭', 0xaa: '®',
    0xab: '±', 0xac: 'Ơ', 0xad: 'Ư', 0xae: 'ʼ', 0xb0: 'ʻ', 0xb1: 'ł', 0xb2: 'ø', 0xb3: 'đ', 0xb4: 'þ', 0xb5: 'æ',
    0xb6: 'œ', 0xb7: 'ʺ', 0xb8: 'ı', 0xb9: '£', 0xba: 'ð', 0xbc: 'ơ', 0xbd: 'ư', 0xc0: '°', 0xc1: 'ℓ', 0xc2: '℗',
    0xc3: '©', 0xc4: '♯', 0xc5: '¿', 0xc6: '¡', 0xcf: 'ß',
};

const ANSEL_COMBINING: Readonly<Record<number, string>> = {
    0xe0: '̉', 0xe1: '̀', 0xe2: '́', 0xe3: '̂', 0xe4: '̃', 0xe5: '̄', 0xe6: '̆',
    0xe7: '̇', 0xe8: '̈', 0xe9: '̌', 0xea: '̊', 0xee: '̋', 0xef: '̐', 0xf0: '̧',
    0xf1: '̨', 0xf2: '̣', 0xf3: '̤', 0xf4: '̥', 0xf5: '̳', 0xf6: '̲', 0xf7: '̦',
    0xf8: '̜', 0xf9: '̮', 0xfe: '̓',
};

/** ANSEL puts a diacritic before its letter; Unicode puts it after. */
function decodeAnsel(bytes: Uint8Array): string {
    let out = '';
    let pending = '';
    for (const b of bytes) {
        if (b < 0x80) {
            out += String.fromCharCode(b) + pending;
            pending = '';
        } else if (ANSEL_COMBINING[b]) {
            pending += ANSEL_COMBINING[b];
        } else {
            out += (ANSEL_SINGLE[b] ?? '�') + pending;
            pending = '';
        }
    }
    return (out + pending).normalize('NFC');
}

const KANA = /[ぁ-ヿ]/g;

/** Read the file's own CHAR line, then decode accordingly. */
export function decodeGedcom(bytes: Uint8Array): { text: string; encoding: string } {
    if (bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))) {
        return { text: decodeText(bytes), encoding: 'UTF-16' };
    }
    if (bytes.length >= 4 && bytes[0] === 0 && bytes[1] !== 0 && bytes[2] === 0) return { text: decodeWith(bytes, 'utf-16be'), encoding: 'UTF-16' };
    if (bytes.length >= 4 && bytes[0] !== 0 && bytes[1] === 0 && bytes[2] !== 0) return { text: decodeWith(bytes, 'utf-16le'), encoding: 'UTF-16' };
    const head = new TextDecoder('windows-1252').decode(bytes.subarray(0, 4096));
    const declared = /^\s*1\s+CHAR\s+([^\s]+)/im.exec(head)?.[1]?.toUpperCase() ?? '';
    const bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
    if (declared === 'ANSEL' && !bom) return { text: decodeAnsel(bytes), encoding: 'ANSEL' };
    if (/^(SJIS|SHIFT[-_]?JIS|CP932|MS932)$/.test(declared)) return { text: decodeWith(bytes, 'shift_jis'), encoding: 'Shift_JIS' };
    try {
        return { text: new TextDecoder('utf-8', { fatal: true }).decode(bom ? bytes.subarray(3) : bytes), encoding: 'UTF-8' };
    } catch {
        const sjis = decodeWith(bytes, 'shift_jis');
        if ((sjis.match(KANA)?.length ?? 0) >= 2 && !sjis.includes('�')) return { text: sjis, encoding: 'Shift_JIS' };
        return { text: decodeWith(bytes, 'windows-1252'), encoding: declared === 'ANSEL' ? 'ANSEL' : 'ANSI' };
    }
}

// ---- the line tree ---------------------------------------------------------

const LINE = /^\s*(\d+)\s+(?:(@[^@\s]+@)\s+)?(\S+)(?: (.*))?$/;

function parseTree(text: string): GNode[] {
    const roots: GNode[] = [];
    const stack: GNode[] = [];
    let count = 0;
    for (const raw of splitLines(text)) {
        const m = LINE.exec(raw.replace(/^\uFEFF/, ''));
        if (!m) continue;
        if (++count > MAX_NODES) break;
        const level = Number(m[1]);
        const tag = m[3].toUpperCase();
        const value = (m[4] ?? '').replace(/^@@/, '@');
        const parent = level > 0 ? stack[level - 1] : undefined;
        if (parent && (tag === 'CONC' || tag === 'CONT')) {
            parent.value += (tag === 'CONT' ? '\n' : '') + value;
            continue;
        }
        const node: GNode = { level, tag, xref: m[2] ?? '', value, children: [] };
        if (level === 0 || !parent) {
            roots.push(node);
            stack.length = 0;
            stack[0] = node;
        } else {
            parent.children.push(node);
            stack.length = level;
            stack[level] = node;
        }
    }
    return roots;
}

const sub = (n: GNode, tag: string): GNode | undefined => n.children.find(c => c.tag === tag);
const subs = (n: GNode, tag: string): GNode[] => n.children.filter(c => c.tag === tag);
const subValue = (n: GNode, tag: string): string => sub(n, tag)?.value.trim() ?? '';

const NON_EVENT = new Set(['NAME', 'SEX', 'FAMC', 'FAMS', 'NOTE', 'SOUR', 'OBJE', 'CHAN', 'CREA', 'REFN', 'RIN', 'RFN', 'AFN', 'UID', 'HUSB', 'WIFE', 'CHIL', 'ALIA', 'ASSO', 'SUBM', 'ANCI', 'DESI', 'TYPE', 'EXID']);

function noteText(n: GNode, notes: Map<string, string>): string {
    const parts: string[] = [];
    for (const c of subs(n, 'NOTE')) {
        const v = c.value.trim();
        parts.push(/^@[^@]+@$/.test(v) ? notes.get(v) ?? '' : v);
    }
    return parts.filter(Boolean).join('\n');
}

function sourceRefs(n: GNode, sources: Map<string, string>): string[] {
    return subs(n, 'SOUR').map(c => {
        const v = c.value.trim();
        const title = /^@[^@]+@$/.test(v) ? sources.get(v) ?? v : v;
        const page = subValue(c, 'PAGE');
        return page ? `${title} (${page})` : title;
    }).filter(Boolean);
}

function toEvent(n: GNode, notes: Map<string, string>, sources: Map<string, string>): GedEvent {
    return {
        tag: n.tag,
        type: subValue(n, 'TYPE'),
        value: n.value.trim() === 'Y' ? '' : n.value.trim(),
        date: subValue(n, 'DATE'),
        place: subValue(n, 'PLAC'),
        note: noteText(n, notes),
        sources: sourceRefs(n, sources),
    };
}

function displayName(raw: string): string {
    const m = /^([^/]*)\/([^/]*)\/?(.*)$/.exec(raw);
    if (!m) return raw.trim();
    const given = m[1].trim();
    const surname = m[2].trim();
    const suffix = m[3].trim();
    const cjk = /[\u3000-\u9fff]/.test(raw);
    return (cjk ? [surname, given, suffix] : [given, surname, suffix]).filter(Boolean).join(' ');
}

const refId = (v: string) => v.trim();

function finishPerson(p: GedPerson) {
    const first = (tag: string) => p.events.find(e => e.tag === tag);
    p.birth = first('BIRT')?.date || first('CHR')?.date || first('BAPM')?.date || '';
    p.birthPlace = first('BIRT')?.place || first('CHR')?.place || '';
    p.death = first('DEAT')?.date || first('BURI')?.date || '';
    p.deathPlace = first('DEAT')?.place || first('BURI')?.place || '';
}

function fromTree(roots: GNode[], encoding: string): GedcomData {
    const notes = new Map<string, string>();
    const sources = new Map<string, string>();
    for (const r of roots) {
        if (r.tag === 'NOTE' && r.xref) notes.set(r.xref, r.value);
        if (r.tag === 'SOUR' && r.xref) sources.set(r.xref, subValue(r, 'TITL') || subValue(r, 'ABBR') || r.xref);
    }
    const people: GedPerson[] = [];
    const byId = new Map<string, GedPerson>();
    const families = new Map<string, GedFamily>();
    const header: Array<[string, string]> = [];
    for (const r of roots) {
        if (r.tag === 'HEAD') {
            const src = sub(r, 'SOUR');
            if (src) header.push(['source', [src.value, subValue(src, 'NAME'), subValue(src, 'VERS')].filter(Boolean).join(' ')]);
            const ged = sub(r, 'GEDC');
            if (ged) header.push(['version', subValue(ged, 'VERS')]);
            const date = subValue(r, 'DATE');
            if (date) header.push(['date', [date, subValue(sub(r, 'DATE') ?? r, 'TIME')].filter(Boolean).join(' ')]);
            const subm = subValue(r, 'SUBM');
            if (subm) header.push(['submitter', subm]);
        } else if (r.tag === 'INDI' && r.xref) {
            const p: GedPerson = {
                id: r.xref, names: [], name: '', sex: subValue(r, 'SEX'), events: [], famc: [], fams: [], notes: [],
                birth: '', death: '', birthPlace: '', deathPlace: '',
            };
            for (const n of r.children) {
                if (n.tag === 'NAME') p.names.push(displayName(n.value));
                else if (n.tag === 'FAMC') p.famc.push(refId(n.value));
                else if (n.tag === 'FAMS') p.fams.push(refId(n.value));
                else if (!NON_EVENT.has(n.tag) && !n.tag.startsWith('_') ) p.events.push(toEvent(n, notes, sources));
            }
            p.notes = [noteText(r, notes)].filter(Boolean);
            p.name = p.names.find(Boolean) ?? '';
            finishPerson(p);
            people.push(p);
            byId.set(p.id, p);
        } else if (r.tag === 'FAM' && r.xref) {
            const f: GedFamily = { id: r.xref, husb: refId(subValue(r, 'HUSB')), wife: refId(subValue(r, 'WIFE')), chil: subs(r, 'CHIL').map(c => refId(c.value)), events: [] };
            for (const n of r.children) {
                if (!NON_EVENT.has(n.tag) && !n.tag.startsWith('_')) f.events.push(toEvent(n, notes, sources));
            }
            families.set(f.id, f);
        }
    }
    return { people, byId, families, header, encoding };
}

export function parseGedcom(bytes: Uint8Array): GedcomData {
    const { text, encoding } = decodeGedcom(bytes);
    const data = fromTree(parseTree(text), encoding);
    if (data.people.length === 0 && data.families.size === 0) throw new Error('empty');
    return data;
}

// ---- GEDCOM X (zip of XML) --------------------------------------------------

const factTag = (type: string): string => {
    const t = type.slice(type.lastIndexOf('/') + 1).toLowerCase();
    const map: Record<string, string> = { birth: 'BIRT', death: 'DEAT', burial: 'BURI', christening: 'CHR', baptism: 'BAPM', marriage: 'MARR', divorce: 'DIV', occupation: 'OCCU', residence: 'RESI', education: 'EDUC' };
    return map[t] ?? t.toUpperCase();
};

function gxEvent(f: XNode): GedEvent {
    const place = txt(kid(f, 'place'), 'original') || txt(kid(f, 'place'), 'description');
    return {
        tag: factTag(f.attrs.type ?? ''), type: '', value: txt(f, 'value'),
        date: txt(kid(f, 'date'), 'original') || txt(kid(f, 'date'), 'formal'), place, note: '', sources: [],
    };
}

/** GEDCOM X as XML: the first document in the zip that has persons. */
export function parseGedcomX(xml: string): GedcomData {
    const root = parseXml(xml);
    const people: GedPerson[] = [];
    const byId = new Map<string, GedPerson>();
    const families = new Map<string, GedFamily>();
    for (const pn of descendants(root, 'person')) {
        const id = pn.attrs.id;
        if (!id || kid(pn, 'name') === undefined && kid(pn, 'fact') === undefined && kid(pn, 'gender') === undefined) continue;
        const names = kids(pn, 'name').map(n => txt(n, 'nameForm/fullText')).filter(Boolean);
        const gender = (kid(pn, 'gender')?.attrs.type ?? '').toLowerCase();
        const p: GedPerson = {
            id, names, name: names[0] ?? '', sex: gender.endsWith('male') && !gender.endsWith('female') ? 'M' : gender.endsWith('female') ? 'F' : '',
            events: kids(pn, 'fact').map(gxEvent), famc: [], fams: [], notes: [], birth: '', death: '', birthPlace: '', deathPlace: '',
        };
        finishPerson(p);
        people.push(p);
        byId.set(id, p);
    }
    const refOf = (n: XNode | undefined) => (n?.attrs.resource ?? '').replace(/^#/, '');
    let seq = 0;
    for (const rel of descendants(root, 'relationship')) {
        const type = (rel.attrs.type ?? '').toLowerCase();
        const a = refOf(kid(rel, 'person1'));
        const b = refOf(kid(rel, 'person2'));
        if (!a || !b) continue;
        if (type.endsWith('couple')) {
            const f: GedFamily = { id: `F${++seq}`, husb: a, wife: b, chil: [], events: kids(rel, 'fact').map(gxEvent) };
            families.set(f.id, f);
            byId.get(a)?.fams.push(f.id);
            byId.get(b)?.fams.push(f.id);
        }
    }
    for (const rel of descendants(root, 'relationship')) {
        if (!(rel.attrs.type ?? '').toLowerCase().endsWith('parentchild')) continue;
        const parent = refOf(kid(rel, 'person1'));
        const child = refOf(kid(rel, 'person2'));
        const cp = byId.get(child);
        if (!cp || !byId.has(parent)) continue;
        let fam = [...families.values()].find(f => f.husb === parent || f.wife === parent);
        if (!fam) {
            fam = { id: `F${++seq}`, husb: parent, wife: '', chil: [], events: [] };
            families.set(fam.id, fam);
            byId.get(parent)?.fams.push(fam.id);
        }
        if (!fam.chil.includes(child)) fam.chil.push(child);
        if (!cp.famc.includes(fam.id)) cp.famc.push(fam.id);
    }
    if (people.length === 0) throw new Error('empty');
    return { people, byId, families, header: [], encoding: 'GEDCOM X' };
}
