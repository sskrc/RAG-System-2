import { FormatError, asArray, asRecord, clip, section, str, type DocModel, type TableRow } from './model';

// Terraform state (.tfstate, JSON): one row per resource instance, its
// attributes in the detail. A value Terraform marks sensitive is hidden, and so
// is one whose name says it is a secret (a state written by an old version or a
// provider that forgot to mark it).

const MASK = '(sensitive)';
const SECRET_KEY = /(^|[_-])(password|passwd|secret|token|private_key|secret_key|access_key|api_key|apikey|credentials?|client_secret|connection_string)([_-]|$)/i;

type PathKey = string;

/** `sensitive_attributes` lists paths such as [{type:"get_attr",value:"password"},{type:"index",value:{...}}]. */
function sensitivePaths(value: unknown): Set<PathKey> {
    const out = new Set<PathKey>();
    for (const p of asArray(value)) {
        const parts: string[] = [];
        for (const step of asArray(p)) {
            const o = asRecord(step);
            if (!o) continue;
            const v = o.value;
            parts.push(typeof v === 'string' || typeof v === 'number' ? String(v) : '*');
        }
        if (parts.length) out.add(parts.join('.'));
    }
    return out;
}

const shown = (v: unknown): string => {
    if (v === null || v === undefined) return 'null';
    if (typeof v === 'string') return v.length > 300 ? `${v.slice(0, 300)}…` : v;
    return String(v);
};

/** Attributes as `a.b[0].c = value` lines, with the sensitive ones hidden. */
function flatten(attrs: unknown, hidden: Set<PathKey>, maxLines = 400): string {
    const lines: string[] = [];
    const stack: Array<[string, unknown, string]> = [['', attrs, '']];
    while (stack.length && lines.length < maxLines) {
        const [path, value, plain] = stack.pop()!;
        const rec = asRecord(value);
        const arr = Array.isArray(value) ? value : null;
        const secret = hidden.has(plain) || (plain !== '' && SECRET_KEY.test(plain.split('.').pop() ?? ''));
        if (secret) { lines.push(`${path} = ${MASK}`); continue; }
        if (rec && Object.keys(rec).length > 0) {
            const entries = Object.entries(rec);
            for (let i = entries.length - 1; i >= 0; i--) {
                const [k, v] = entries[i];
                stack.push([path ? `${path}.${k}` : k, v, plain ? `${plain}.${k}` : k]);
            }
        } else if (arr && arr.length > 0) {
            for (let i = arr.length - 1; i >= 0; i--) stack.push([`${path}[${i}]`, arr[i], plain ? `${plain}.${i}` : String(i)]);
        } else if (path) {
            lines.push(`${path} = ${rec ? '{}' : arr ? '[]' : shown(value)}`);
        }
    }
    return lines.join('\n');
}

interface Inst { module: string; mode: string; type: string; name: string; provider: string; index: string; attrs: unknown; hidden: Set<PathKey>; status: string }

export function parseTfstate(bytes: Uint8Array): DocModel {
    const text = new TextDecoder().decode(bytes).replace(/^\uFEFF/, '');
    let doc: Record<string, unknown> | null;
    try { doc = asRecord(JSON.parse(text)); } catch { throw new FormatError('json'); }
    if (!doc || (doc.resources === undefined && doc.modules === undefined && doc.version === undefined)) throw new FormatError('notTfstate');

    const instances: Inst[] = [];
    for (const r of asArray(doc.resources)) {
        const o = asRecord(r);
        if (!o) continue;
        for (const inst of asArray(o.instances)) {
            const io = asRecord(inst) ?? {};
            const key = io.index_key;
            instances.push({
                module: str(o.module), mode: str(o.mode), type: str(o.type), name: str(o.name),
                provider: str(o.provider).replace(/^provider\["?|"?\]$/g, '').replace(/^registry\.terraform\.io\//, ''),
                index: key === undefined ? '' : typeof key === 'number' ? `[${key}]` : `["${str(key)}"]`,
                attrs: io.attributes, hidden: sensitivePaths(io.sensitive_attributes),
                status: io.status === 'tainted' ? 'tainted' : '',
            });
        }
    }
    // The old (v3) layout: modules[].resources{ "type.name": { primary: { attributes } } }.
    for (const m of asArray(doc.modules)) {
        const mo = asRecord(m);
        if (!mo) continue;
        const path = asArray(mo.path).map(str).filter(p => p !== 'root').map(p => `module.${p}`).join('.');
        for (const [addr, res] of Object.entries(asRecord(mo.resources) ?? {})) {
            const ro = asRecord(res) ?? {};
            const dot = addr.indexOf('.');
            instances.push({
                module: path, mode: 'managed', type: str(ro.type) || addr.slice(0, dot), name: addr.slice(dot + 1), provider: str(ro.provider),
                index: '', attrs: asRecord(ro.primary)?.attributes, hidden: new Set(), status: '',
            });
        }
    }
    const rows: TableRow[] = instances.map(i => {
        const attrs = asRecord(i.attrs);
        const id = attrs ? str(attrs.id) : '';
        const prefix = `${i.module ? `${i.module}.` : ''}${i.mode === 'data' ? 'data.' : ''}`;
        return {
            cells: [`${prefix}${i.type}.${i.name}${i.index}`, i.mode, i.provider, id, i.status],
            detail: clip(flatten(i.attrs, i.hidden)),
        };
    });
    const outputs: TableRow[] = Object.entries(asRecord(doc.outputs) ?? {}).map(([name, v]) => {
        const o = asRecord(v) ?? {};
        const sensitive = o.sensitive === true;
        const value = sensitive ? MASK : (typeof o.value === 'object' && o.value !== null ? clip(JSON.stringify(o.value), 300) : shown(o.value));
        return { cells: [name, typeof o.type === 'string' ? o.type : '', value], detail: sensitive || typeof o.value !== 'object' || o.value === null ? undefined : flatten(o.value, new Set(), 200) };
    });
    const summary: Array<[string, string]> = [];
    if (doc.version !== undefined) summary.push(['stateVersion', str(doc.version)]);
    if (doc.terraform_version) summary.push(['terraformVersion', str(doc.terraform_version)]);
    if (doc.serial !== undefined) summary.push(['serial', str(doc.serial)]);
    if (doc.lineage) summary.push(['lineage', str(doc.lineage)]);
    summary.push(['resources', String(instances.length)], ['outputs', String(outputs.length)]);
    return {
        format: 'tfstate',
        summary,
        sections: [
            section('resources', [{ key: 'address', mono: true }, { key: 'mode' }, { key: 'provider' }, { key: 'id', mono: true }, { key: 'status' }], rows),
            section('outputs', [{ key: 'name', mono: true }, { key: 'type', mono: true }, { key: 'value' }], outputs),
        ],
        notes: ['tfstateHidden'],
        // The raw text is not offered: it holds the values that were hidden above.
    };
}
