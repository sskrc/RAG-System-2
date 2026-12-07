import { unzipSync } from 'fflate';
import { ByteReader, Tagged } from '../binaryJson/common';
import { readMsgpack } from '../binaryJson/msgpack';
import { FormatError, clip, section, type DocModel, type TableRow } from './model';

// A Terraform plan file (.tfplan, `terraform plan -out`): a zip holding `tfplan`
// (a protobuf, tfplan.Plan in planfile.proto), the state it was made from and the
// configuration. Values inside are MessagePack. This lists the resource changes
// with the attributes that differ, the output changes and the variables. A value
// Terraform marks sensitive, and one named like a secret, is hidden.

const MASK = '(sensitive)';
const UNKNOWN = '(known after apply)';
const SECRET_KEY = /(^|[_-])(password|passwd|secret|token|private_key|secret_key|access_key|api_key|apikey|credentials?|client_secret|connection_string)([_-]|$)/i;
const MAX_PLAN_BYTES = 128 * 1024 * 1024;
const MAX_CHANGES = 20_000;

const ACTIONS: Record<number, string> = { 0: 'no-op', 1: 'create', 2: 'read', 3: 'update', 5: 'delete', 6: 'replace', 7: 'replace (create first)', 8: 'forget', 9: 'create, then forget', 10: 'forget, then create' };
const REASONS: Record<number, string> = {
    1: 'tainted', 2: 'requested', 3: 'cannot update in place', 4: 'no longer in configuration', 5: 'wrong repetition', 6: 'count index', 7: 'for_each key',
    8: 'module gone', 9: 'trigger changed', 10: 'configuration unknown', 11: 'dependency pending', 12: 'no move target', 13: 'nested check',
};

// ───────────────────────── protobuf ─────────────────────────

interface Field { n: number; wire: number; num: number; bytes: Uint8Array }

function fields(buf: Uint8Array): Field[] {
    const out: Field[] = [];
    let p = 0;
    const varint = (): number => {
        let v = 0, mul = 1;
        for (let i = 0; i < 10; i++) {
            if (p >= buf.length) throw new FormatError('truncated');
            const b = buf[p++];
            v += (b & 0x7f) * mul;
            if (!(b & 0x80)) return v;
            mul *= 128;
        }
        throw new FormatError('badVarint');
    };
    while (p < buf.length) {
        const key = varint();
        const n = Math.floor(key / 8), wire = key % 8;
        if (wire === 0) out.push({ n, wire, num: varint(), bytes: buf.subarray(0, 0) });
        else if (wire === 2) {
            const len = varint();
            if (p + len > buf.length) throw new FormatError('truncated');
            out.push({ n, wire, num: len, bytes: buf.subarray(p, p + len) });
            p += len;
        } else if (wire === 1 || wire === 5) {
            const len = wire === 1 ? 8 : 4;
            if (p + len > buf.length) throw new FormatError('truncated');
            out.push({ n, wire, num: 0, bytes: buf.subarray(p, p + len) });
            p += len;
        } else throw new FormatError('badVarint');
    }
    return out;
}

const text = (f: Field): string => new TextDecoder().decode(f.bytes);
const all = (fs: Field[], n: number): Field[] => fs.filter(f => f.n === n);
const one = (fs: Field[], n: number): Field | undefined => fs.find(f => f.n === n);
const str = (fs: Field[], n: number): string => { const f = one(fs, n); return f ? text(f) : ''; };

// ───────────────────────── values ─────────────────────────

/** A DynamicValue (field 1: msgpack bytes) as a JS value; undefined when empty. */
function dynamic(f: Field | undefined): unknown {
    if (!f) return undefined;
    const inner = one(fields(f.bytes), 1);
    if (!inner || inner.bytes.length === 0) return undefined;
    try { return readMsgpack(new ByteReader(inner.bytes)); } catch { return undefined; }
}

/** The dotted key of each sensitive Path (attribute names and element keys). */
function sensitiveKeys(list: Field[]): Set<string> {
    const out = new Set<string>();
    for (const p of list) {
        const parts: string[] = [];
        for (const step of all(fields(p.bytes), 1)) {
            const sf = fields(step.bytes);
            const name = one(sf, 1);
            if (name) { parts.push(text(name)); continue; }
            const k = dynamic(one(sf, 2));
            parts.push(typeof k === 'string' || typeof k === 'number' ? String(k) : '*');
        }
        if (parts.length) out.add(parts.join('.'));
    }
    return out;
}

function show(v: unknown): string {
    if (v === null || v === undefined) return 'null';
    if (v instanceof Tagged) return UNKNOWN;
    if (typeof v === 'string') return v.length > 300 ? `${v.slice(0, 300)}…` : JSON.stringify(v);
    return String(v);
}

/** `a.b[0].c` → value text, for every leaf. A hidden path or secret-looking name gives MASK. */
function flat(value: unknown, hidden: Set<string>, limit = 600): Map<string, string> {
    const out = new Map<string, string>();
    const walk = (path: string, plain: string, v: unknown): void => {
        if (out.size >= limit) return;
        const last = plain.split('.').pop() ?? '';
        if (v instanceof Tagged) { out.set(path, UNKNOWN); return; }
        if (path && (hidden.has(plain) || SECRET_KEY.test(last))) { out.set(path, MASK); return; }
        if (Array.isArray(v)) {
            if (v.length === 0 && path) out.set(path, '[]');
            v.forEach((x, i) => walk(`${path}[${i}]`, plain ? `${plain}.${i}` : String(i), x));
        } else if (v && typeof v === 'object' && !(v instanceof Date) && !(v instanceof Uint8Array)) {
            const entries = Object.entries(v as Record<string, unknown>);
            if (entries.length === 0 && path) out.set(path, '{}');
            for (const [k, x] of entries) walk(path ? `${path}.${k}` : k, plain ? `${plain}.${k}` : k, x);
        } else if (path) out.set(path, show(v));
    };
    if (value !== undefined && value !== null) walk('', '', value);
    return out;
}

interface Change { action: number; before: unknown; after: unknown; hiddenBefore: Set<string>; hiddenAfter: Set<string> }

function change(f: Field | undefined): Change {
    const cf = f ? fields(f.bytes) : [];
    const values = all(cf, 2);
    return {
        action: one(cf, 1)?.num ?? 0, before: dynamic(values[0]), after: dynamic(values[1]),
        hiddenBefore: sensitiveKeys(all(cf, 3)), hiddenAfter: sensitiveKeys(all(cf, 4)),
    };
}

/** `~ path: old → new` lines for what differs; a created or deleted object lists its attributes. */
function diffText(c: Change): string {
    const before = flat(c.before, c.hiddenBefore), after = flat(c.after, c.hiddenAfter);
    const lines: string[] = [];
    for (const [k, v] of after) {
        const old = before.get(k);
        if (old === undefined) lines.push(`+ ${k}: ${v}`);
        else if (old !== v) lines.push(`~ ${k}: ${old} → ${v}`);
    }
    for (const [k, v] of before) if (!after.has(k)) lines.push(`- ${k}: ${v}`);
    return lines.slice(0, 400).join('\n');
}

const valueText = (v: unknown, hidden: boolean): string => {
    if (hidden) return MASK;
    if (v === undefined) return '';
    if (v instanceof Tagged) return UNKNOWN;
    if (v !== null && typeof v === 'object') return [...flat(v, new Set(), 40)].map(([k, x]) => `${k}=${x}`).join(', ');
    return show(v);
};

// ───────────────────────── plan ─────────────────────────

export function parseTfplan(bytes: Uint8Array): DocModel {
    let entries: Record<string, Uint8Array>;
    try {
        entries = unzipSync(bytes, { filter: f => f.originalSize <= MAX_PLAN_BYTES && (f.name === 'tfplan' || f.name.startsWith('tfplan')) });
    } catch { throw new FormatError('notTfplan'); }
    const planBytes = entries.tfplan;
    if (!planBytes) throw new FormatError('notTfplan');
    let plan: Field[];
    try { plan = fields(planBytes); } catch (e) { throw e instanceof FormatError ? e : new FormatError('badRecord'); }

    const changeRows = (list: Field[]): TableRow[] => list.slice(0, MAX_CHANGES).map(f => {
        const rf = fields(f.bytes);
        const c = change(one(rf, 9));
        const deposed = str(rf, 7);
        const addr = `${str(rf, 13)}${deposed ? ` (deposed ${deposed})` : ''}`;
        const provider = str(rf, 8).replace(/^provider\["?|"?\]$/g, '').replace(/^registry\.terraform\.io\//, '');
        return { cells: [addr, ACTIONS[c.action] ?? String(c.action), provider, REASONS[one(rf, 12)?.num ?? 0] ?? ''], detail: clip(diffText(c) || '(no attribute changes)', 100_000) };
    });
    const changes = changeRows(all(plan, 3));
    const drift = changeRows(all(plan, 18));
    const outputs: TableRow[] = all(plan, 4).map(f => {
        const of = fields(f.bytes);
        const c = change(one(of, 2));
        const hidden = one(of, 3)?.num === 1;
        return { cells: [str(of, 1), ACTIONS[c.action] ?? String(c.action), valueText(c.after, hidden)] };
    });
    const variables: TableRow[] = all(plan, 2).map(f => {
        const mf = fields(f.bytes); // a map entry: key = 1, value = 2
        const name = str(mf, 1);
        return { cells: [name, valueText(dynamic(one(mf, 2)), SECRET_KEY.test(name))] };
    });
    const checks = all(plan, 19).length;
    const summary: Array<[string, string]> = [];
    const tv = str(plan, 14);
    if (tv) summary.push(['terraformVersion', tv]);
    const mode = one(plan, 17)?.num ?? 0;
    summary.push(['mode', mode === 1 ? 'destroy' : mode === 2 ? 'refresh-only' : 'normal']);
    const ts = str(plan, 21);
    if (ts) summary.push(['timestamp', ts]);
    const backend = one(plan, 13);
    if (backend) { const bf = fields(backend.bytes); summary.push(['backend', [str(bf, 1), str(bf, 3)].filter(Boolean).join(' / ')]); }
    const targets = all(plan, 5).map(text);
    if (targets.length) summary.push(['targets', targets.join(', ')]);
    summary.push(['resources', String(changes.length)], ['outputs', String(outputs.length)]);
    if (checks) summary.push(['checks', String(checks)]);
    if (one(plan, 20)?.num === 1) summary.push(['errored', 'yes']);
    return {
        format: 'tfplan',
        summary,
        sections: [
            section('changes', [{ key: 'address', mono: true }, { key: 'action' }, { key: 'provider' }, { key: 'reason' }], changes),
            section('drift', [{ key: 'address', mono: true }, { key: 'action' }, { key: 'provider' }, { key: 'reason' }], drift),
            section('outputs', [{ key: 'name', mono: true }, { key: 'action' }, { key: 'value' }], outputs),
            section('variables', [{ key: 'name', mono: true }, { key: 'value' }], variables),
        ],
        notes: ['tfstateHidden'],
    };
}
