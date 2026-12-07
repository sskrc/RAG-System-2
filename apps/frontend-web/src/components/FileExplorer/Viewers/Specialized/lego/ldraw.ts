// LDraw text (.ldr single model, .mpd multi-part file, Studio's model.ldr).
//   0 ...            a comment or meta command (FILE, Name:, Author:, STEP ...)
//   1 c x y z a..i f a part or a submodel placed with colour c and a 3x3 matrix
//   2-5 ...          lines and polygons (the shape of a part defined in the file)

import type { LegoModel, LegoStep, LegoSub, Ref } from './model';

export class LdrawError extends Error {
    constructor(public code: 'NOT_LDRAW') {
        super(code);
    }
}

const KNOWN_META = /^(name:|author:|!|bfc\b|step\b|rotstep\b|file\b|nofile\b|save\b|clear\b|pause\b|write\b|print\b|\/\/)/i;
const META_KEYS: ReadonlyArray<[RegExp, string]> = [
    [/^name:\s*(.*)$/i, 'Name'], [/^author:\s*(.*)$/i, 'Author'], [/^!ldraw_org\s+(.*)$/i, 'LDRAW_ORG'],
    [/^!license\s+(.*)$/i, 'LICENSE'], [/^!category\s+(.*)$/i, 'CATEGORY'], [/^!keywords\s+(.*)$/i, 'KEYWORDS'],
    [/^!theme\s+(.*)$/i, 'THEME'], [/^!help\s+(.*)$/i, 'HELP'],
];

/** `S\3001S01.DAT` and `3001.dat` are compared by this. */
const normalise = (name: string) => name.trim().replace(/\\/g, '/').toLowerCase();

/** The number a part is known by: no folder, no `.dat`. */
const partNumber = (file: string) => file.trim().replace(/\\/g, '/').replace(/\.dat$/i, '');

const isNumber = (s: string) => s !== '' && Number.isFinite(Number(s));

export function parseLdraw(text: string, fileName: string): LegoModel {
    const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
    const subs: LegoSub[] = [];
    let cur: LegoSub | null = null;
    let refs: Ref[] = [];
    let open = true;
    let sawLdraw = false;
    const rawRefs = new Map<Ref, string>();

    const begin = (name: string) => {
        cur = { name, title: '', meta: [], steps: [], shapeLines: 0 };
        subs.push(cur);
        refs = [];
        open = true;
    };
    const endStep = () => {
        if (cur && refs.length) cur.steps.push({ refs } as LegoStep);
        refs = [];
    };
    const ensure = (): LegoSub => {
        if (!cur) begin(fileName);
        return cur as unknown as LegoSub;
    };

    for (const raw of lines) {
        const line = raw.trim();
        if (line === '') continue;
        const type = line.charCodeAt(0) - 48;
        if (type < 0 || type > 5 || (line.length > 1 && !/\s/.test(line[1]))) continue;
        if (type === 0) {
            const body = line.slice(1).trim();
            const file = /^file\s+(.*)$/i.exec(body);
            if (file) {
                endStep();
                begin(file[1].trim());
                sawLdraw = true;
                continue;
            }
            if (/^nofile\b/i.test(body)) { endStep(); open = false; continue; }
            if (!open) continue;
            if (/^(step|rotstep)\b/i.test(body)) { ensure(); endStep(); continue; }
            const sub = ensure();
            for (const [re, key] of META_KEYS) {
                const m = re.exec(body);
                if (m) {
                    if (!sub.meta.some(([k]) => k === key)) sub.meta.push([key, m[1].trim()]);
                    sawLdraw = true;
                    break;
                }
            }
            if (!sub.title && body !== '' && !KNOWN_META.test(body)) sub.title = body;
            continue;
        }
        if (!open) continue;
        const sub = ensure();
        if (type === 1) {
            const tokens = line.split(/\s+/);
            if (tokens.length < 15 || !tokens.slice(1, 14).every(isNumber)) continue;
            const n = tokens.slice(2, 14).map(Number);
            const file = tokens.slice(14).join(' ');
            const ref: Ref = {
                part: partNumber(file), color: Number(tokens[1]),
                x: n[0], y: n[1], z: n[2], m: [n[3], n[4], n[5], n[6], n[7], n[8], n[9], n[10], n[11]], sub: null,
            };
            rawRefs.set(ref, file);
            refs.push(ref);
            sawLdraw = true;
        } else if (type === 3 || type === 4) {
            sub.shapeLines++;
        }
    }
    endStep();
    // A 0-line before the first FILE with nothing in it is not a model.
    const real = subs.filter((s) => s.steps.length > 0 || s.shapeLines > 0 || s.title !== '');
    if (real.length === 0 || !sawLdraw) throw new LdrawError('NOT_LDRAW');

    const byName = new Map(real.map((s) => [normalise(s.name), s]));
    for (const [ref, file] of rawRefs) {
        const sub = byName.get(normalise(file));
        if (sub) ref.sub = sub;
    }
    const root = real[0];
    const meta = root.meta.filter(([k, v]) => k !== 'Name' && v !== '');
    const hasParts = real.some((s) => s.steps.some((st) => st.refs.some((r) => !r.sub)));
    return {
        format: 'ldraw', colorSpace: 'ldraw',
        title: root.title || root.name, meta, subs: real, source: text, picture: null,
        notes: hasParts ? ['noLibrary'] : [],
    };
}

/** Whether the head of a file is LDraw: every line starts with a line type, and a part line or FILE shows up. */
export function looksLikeLdraw(head: Uint8Array): boolean {
    let text = '';
    const n = Math.min(head.length, 8192);
    for (let i = 0; i < n; i++) {
        const b = head[i];
        if (b === 0) return false;
        text += String.fromCharCode(b);
    }
    const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
    // The last line of a cut-off head may be partial.
    if (head.length > n) lines.pop();
    lines.length = Math.min(lines.length, 60);
    let seen = 0;
    let evidence = false;
    for (const raw of lines) {
        const line = raw.trim();
        if (line === '') continue;
        if (!/^[0-5](\s|$)/.test(line)) return false;
        seen++;
        if (/^0\s+(file\s|name:|!ldraw_org|!license|author:|step\b)/i.test(line)) evidence = true;
        else if (line[0] === '1') {
            const t = line.split(/\s+/);
            if (t.length >= 15 && t.slice(1, 14).every(isNumber)) evidence = true;
            else return false;
        }
    }
    return seen > 0 && evidence;
}
