import yaml from 'js-yaml';
import { table, utf8, type Doc, type Section, type Val, FormatError } from './doc';

// Detection rules: YARA (.yar .yara), Sigma (.sigma, YAML) and the indicator
// files .stix (JSON bundle) and .ioc (OpenIOC XML). Rules are listed and laid
// out; nothing is run.

const MAX_RULES = 300;

// ---- YARA ------------------------------------------------------------------------

const stripComments = (src: string): string => {
    let out = '';
    let i = 0;
    while (i < src.length) {
        const c = src[i];
        if (c === '"') {
            let j = i + 1;
            while (j < src.length && src[j] !== '"' && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
            out += src.slice(i, j + 1);
            i = j + 1;
        } else if (c === '/' && src[i + 1] === '/') {
            while (i < src.length && src[i] !== '\n') i++;
        } else if (c === '/' && src[i + 1] === '*') {
            const end = src.indexOf('*/', i + 2);
            i = end < 0 ? src.length : end + 2;
        } else {
            out += c;
            i++;
        }
    }
    return out;
};

const splitYaraBody = (body: string): { meta: string[]; strings: string[]; condition: string } => {
    const parts: Record<string, string[]> = { meta: [], strings: [], condition: [] };
    let current: string | null = null;
    for (const line of body.split('\n')) {
        const m = /^\s*(meta|strings|condition)\s*:(.*)$/.exec(line);
        if (m) {
            current = m[1];
            if (m[2].trim()) parts[current].push(m[2].trim());
        } else if (current && line.trim()) parts[current].push(line.trim());
    }
    return { meta: parts.meta, strings: parts.strings, condition: parts.condition.join('\n') };
};

const parseYara = (text: string): Doc => {
    const src = stripComments(text);
    const re = /(?:^|\n)[ \t]*((?:(?:private|global)[ \t]+)*)rule[ \t]+([A-Za-z_]\w*)[ \t\r\n]*(?::[ \t]*([\w \t]+?))?[ \t\r\n]*\{/g;
    const heads = [...src.matchAll(re)];
    if (heads.length === 0) throw new FormatError('yara');
    const imports = [...src.matchAll(/^[ \t]*import[ \t]+"([^"]+)"/gm)].map((m) => m[1]);
    const includes = [...src.matchAll(/^[ \t]*include[ \t]+"([^"]+)"/gm)].map((m) => m[1]);
    const rows: string[][] = [];
    const details: Section[] = [];
    heads.forEach((h, i) => {
        const bodyStart = (h.index ?? 0) + h[0].length;
        const bodyEnd = i + 1 < heads.length ? (heads[i + 1].index ?? src.length) : src.length;
        const body = src.slice(bodyStart, bodyEnd).replace(/\}\s*$/, '');
        const { meta, strings, condition } = splitYaraBody(body);
        const desc = meta.find((l) => /^description\s*=/.test(l))?.replace(/^description\s*=\s*"?/, '').replace(/"?\s*$/, '') ?? '';
        const modifiers = h[1].trim();
        rows.push([h[2], (h[3] ?? '').trim().split(/\s+/).filter(Boolean).join(', '), String(strings.length), desc, modifiers]);
        if (details.length < MAX_RULES) {
            const kv: [string, Val][] = meta.map((l): [string, Val] => {
                const eq = l.indexOf('=');
                return eq < 0 ? [l, ''] : [l.slice(0, eq).trim(), l.slice(eq + 1).trim().replace(/^"|"$/g, '')];
            });
            details.push({
                heading: h[2],
                kv,
                text: `${strings.length ? `strings:\n  ${strings.join('\n  ')}\n\n` : ''}condition:\n  ${condition.split('\n').join('\n  ')}`,
            });
        }
    });
    const kv: [string, Val][] = [['rules', String(heads.length)]];
    if (imports.length) kv.push(['imports', imports.join(', ')]);
    if (includes.length) kv.push(['includes', includes.join(', ')]);
    return {
        title: 'YARA',
        notes: [],
        sections: [
            { heading: 'overview', kv },
            { heading: 'rules', table: table(['rule', 'tags', 'strings', 'description', 'modifiers'], rows) },
            ...details,
        ],
        raw: text,
    };
};

// ---- Sigma -----------------------------------------------------------------------

const scalar = (x: unknown): string => (typeof x === 'string' || typeof x === 'number' || typeof x === 'boolean' ? String(x) : Array.isArray(x) ? x.map(scalar).join(', ') : JSON.stringify(x));

const parseSigma = (text: string): Doc => {
    const docs: unknown[] = [];
    try {
        yaml.loadAll(text, (d) => { docs.push(d); }, { schema: yaml.JSON_SCHEMA });
    } catch {
        throw new FormatError('sigma');
    }
    const rules = docs.filter((d): d is Record<string, unknown> => Boolean(d) && typeof d === 'object' && !Array.isArray(d));
    if (rules.length === 0) throw new FormatError('sigma');
    const sections: Section[] = [];
    rules.slice(0, MAX_RULES).forEach((r, i) => {
        const ls = r.logsource && typeof r.logsource === 'object' ? Object.entries(r.logsource as Record<string, unknown>).map(([k, v]) => `${k}: ${scalar(v)}`).join(', ') : '';
        const kv: [string, Val][] = [];
        for (const key of ['title', 'id', 'status', 'level', 'author', 'date', 'modified', 'description']) {
            if (r[key] !== undefined) kv.push([key, scalar(r[key])]);
        }
        if (ls) kv.push(['logsource', ls]);
        for (const key of ['tags', 'references', 'falsepositives']) {
            if (r[key] !== undefined) kv.push([key, scalar(r[key])]);
        }
        const detection = r.detection !== undefined ? yaml.dump(r.detection, { lineWidth: 100 }) : undefined;
        sections.push({ heading: rules.length > 1 ? `${scalar(r.title ?? `#${i + 1}`)}` : 'rule', kv, text: detection });
    });
    return { title: 'Sigma', notes: [], sections, raw: text };
};

// ---- STIX / OpenIOC --------------------------------------------------------------

const parseIndicators = (text: string): Doc => {
    const trimmed = text.trimStart();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        let json: unknown;
        try { json = JSON.parse(text); } catch { throw new FormatError('stix'); }
        const objects = Array.isArray(json) ? json : (json as { objects?: unknown[] }).objects;
        const sections: Section[] = [];
        if (Array.isArray(objects)) {
            const rows = objects.map((o) => {
                const x = (o ?? {}) as Record<string, unknown>;
                return [scalar(x.type ?? ''), scalar(x.name ?? x.pattern ?? x.value ?? ''), scalar(x.created ?? ''), scalar(x.id ?? '')];
            });
            sections.push({ heading: 'objects', table: table(['type', 'name', 'created', 'id'], rows) });
        }
        sections.push({ heading: 'json', text: JSON.stringify(json, null, 2).slice(0, 400_000) });
        return { title: 'STIX', notes: [], sections, raw: text };
    }
    const items = [...text.matchAll(/<IndicatorItem\b[^>]*condition="([^"]*)"[^>]*>[\s\S]*?<Context\b[^>]*search="([^"]*)"[^>]*\/?>[\s\S]*?<Content\b[^>]*>([\s\S]*?)<\/Content>/g)];
    const sections: Section[] = [];
    if (items.length) sections.push({ heading: 'indicators', table: table(['context', 'condition', 'value'], items.map((m) => [m[2], m[1], m[3].trim()])) });
    sections.push({ heading: 'xml', text: text.slice(0, 400_000) });
    return { title: 'IOC', notes: [], sections, raw: text };
};

export const parseRules = (bytes: Uint8Array, filename: string): Doc => {
    const text = utf8(bytes.subarray(0, Math.min(bytes.length, 8_000_000)));
    const lower = filename.toLowerCase();
    if (lower.endsWith('.yar') || lower.endsWith('.yara')) return parseYara(text);
    if (lower.endsWith('.sigma')) return parseSigma(text);
    return parseIndicators(text);
};
