import { FormatError, asArray, asRecord, section, str, type DocModel, type TableRow } from './model';
import { kid, kidText, kids, parseXml, type XNode } from './miniXml';

// Software bills of materials: CycloneDX (JSON and XML) and SPDX (JSON and the
// tag-value text). All become a component table, a dependency tree and a
// licence count.

interface Component { id: string; name: string; version: string; license: string; purl: string; type: string; supplier: string }

interface Bom {
    format: string;
    summary: Array<[string, string]>;
    components: Component[];
    /** ref → refs it depends on. */
    deps: Map<string, string[]>;
    /** Components the document itself describes (the tree starts here when it can). */
    roots: string[];
}

const MAX_COMPONENTS = 200_000;

const licenseOf = (value: unknown): string => {
    const out: string[] = [];
    for (const l of asArray(value)) {
        const o = asRecord(l);
        if (!o) continue;
        const lic = asRecord(o.license);
        if (lic) out.push(str(lic.id) || str(lic.name));
        else if (o.expression) out.push(str(o.expression));
    }
    return out.filter(Boolean).join(' AND ');
};

function cycloneJson(doc: Record<string, unknown>): Bom {
    const components: Component[] = [];
    const walk = asArray(doc.components).map(c => asRecord(c)).filter((c): c is Record<string, unknown> => !!c);
    const meta = asRecord(asRecord(doc.metadata)?.component);
    const roots: string[] = [];
    if (meta) {
        const id = str(meta['bom-ref']) || str(meta.name);
        components.push({ id, name: str(meta.name), version: str(meta.version), license: licenseOf(meta.licenses), purl: str(meta.purl), type: str(meta.type), supplier: '' });
        roots.push(id);
    }
    const stack = [...walk].reverse();
    while (stack.length) {
        const c = stack.pop()!;
        if (components.length > MAX_COMPONENTS) throw new FormatError('tooBig');
        const group = str(c.group);
        const supplier = str(asRecord(c.supplier)?.name);
        components.push({
            id: str(c['bom-ref']) || `${group}/${str(c.name)}@${str(c.version)}`,
            name: group ? `${group}/${str(c.name)}` : str(c.name),
            version: str(c.version), license: licenseOf(c.licenses), purl: str(c.purl), type: str(c.type), supplier,
        });
        for (const sub of asArray(c.components).reverse()) { const o = asRecord(sub); if (o) stack.push(o); }
    }
    const deps = new Map<string, string[]>();
    for (const d of asArray(doc.dependencies)) {
        const o = asRecord(d);
        if (o) deps.set(str(o.ref), asArray(o.dependsOn).map(str));
    }
    const summary: Array<[string, string]> = [['specVersion', str(doc.specVersion)]];
    if (doc.serialNumber) summary.push(['serial', str(doc.serialNumber)]);
    const meta2 = asRecord(doc.metadata);
    if (meta2?.timestamp) summary.push(['timestamp', str(meta2.timestamp)]);
    return { format: 'cyclonedx', summary, components, deps, roots };
}

function cycloneXml(root: XNode): Bom {
    const components: Component[] = [];
    const roots: string[] = [];
    const toComp = (c: XNode): Component => {
        const group = kidText(c, 'group');
        const name = kidText(c, 'name');
        const lics = kid(c, 'licenses');
        const license = lics ? kids(lics, 'license').map(l => kidText(l, 'id') || kidText(l, 'name')).concat(kids(lics, 'expression').map(e => e.text.trim())).filter(Boolean).join(' AND ') : '';
        return {
            id: c.attrs['bom-ref'] ?? `${group}/${name}@${kidText(c, 'version')}`,
            name: group ? `${group}/${name}` : name,
            version: kidText(c, 'version'), license, purl: kidText(c, 'purl'), type: c.attrs.type ?? '', supplier: kidText(kid(c, 'supplier'), 'name'),
        };
    };
    const metaComp = kid(kid(root, 'metadata'), 'component');
    if (metaComp) { const c = toComp(metaComp); components.push(c); roots.push(c.id); }
    const top = kid(root, 'components');
    const stack: XNode[] = top ? [...kids(top, 'component')].reverse() : [];
    while (stack.length) {
        const c = stack.pop()!;
        if (components.length > MAX_COMPONENTS) throw new FormatError('tooBig');
        components.push(toComp(c));
        const sub = kid(c, 'components');
        if (sub) for (const s of kids(sub, 'component').reverse()) stack.push(s);
    }
    const deps = new Map<string, string[]>();
    const dtop = kid(root, 'dependencies');
    if (dtop) {
        for (const d of kids(dtop, 'dependency')) {
            deps.set(d.attrs.ref ?? '', kids(d, 'dependency').map(x => x.attrs.ref ?? ''));
        }
    }
    const summary: Array<[string, string]> = [['specVersion', root.attrs.version ? `xml/${root.attrs.version}` : '']];
    if (root.attrs.serialNumber) summary.push(['serial', root.attrs.serialNumber]);
    const ts = kidText(kid(root, 'metadata'), 'timestamp');
    if (ts) summary.push(['timestamp', ts]);
    return { format: 'cyclonedx', summary, components, deps, roots };
}

function spdxJson(doc: Record<string, unknown>): Bom {
    const components: Component[] = [];
    for (const p of asArray(doc.packages)) {
        const o = asRecord(p);
        if (!o) continue;
        if (components.length > MAX_COMPONENTS) throw new FormatError('tooBig');
        let purl = '';
        for (const r of asArray(o.externalRefs)) {
            const ro = asRecord(r);
            if (ro && str(ro.referenceType) === 'purl') purl = str(ro.referenceLocator);
        }
        const lic = str(o.licenseConcluded);
        const decl = str(o.licenseDeclared);
        components.push({
            id: str(o.SPDXID), name: str(o.name), version: str(o.versionInfo),
            license: lic && lic !== 'NOASSERTION' ? lic : decl, purl, type: str(o.primaryPackagePurpose), supplier: str(o.supplier),
        });
    }
    const deps = new Map<string, string[]>();
    const add = (from: string, to: string) => { const l = deps.get(from); if (l) l.push(to); else deps.set(from, [to]); };
    for (const r of asArray(doc.relationships)) {
        const o = asRecord(r);
        if (!o) continue;
        const type = str(o.relationshipType);
        if (type === 'DEPENDS_ON' || type === 'CONTAINS') add(str(o.spdxElementId), str(o.relatedSpdxElement));
        else if (type === 'DEPENDENCY_OF' || type === 'CONTAINED_BY') add(str(o.relatedSpdxElement), str(o.spdxElementId));
    }
    const roots = asArray(doc.documentDescribes).map(str);
    const summary: Array<[string, string]> = [['specVersion', str(doc.spdxVersion)], ['name', str(doc.name)]];
    const ci = asRecord(doc.creationInfo);
    if (ci?.created) summary.push(['timestamp', str(ci.created)]);
    return { format: 'spdx', summary, components, deps, roots };
}

/** The `Tag: value` text form; `<text>…</text>` values may span lines. */
function spdxTagValue(text: string): Bom {
    const components: Component[] = [];
    const doc = new Map<string, string>();
    let cur: Component | null = null;
    const deps = new Map<string, string[]>();
    const roots: string[] = [];
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!line.trim() || line.startsWith('#')) continue;
        const m = /^([A-Za-z]+):\s*(.*)$/.exec(line);
        if (!m) continue;
        const tag = m[1];
        let value = m[2];
        if (value.startsWith('<text>')) {
            // Join lines until </text>.
            let buf = value.slice(6);
            while (!buf.includes('</text>') && i + 1 < lines.length) buf += `\n${lines[++i]}`;
            value = buf.replace(/<\/text>[\s\S]*$/, '');
        }
        if (tag === 'PackageName') {
            if (components.length > MAX_COMPONENTS) throw new FormatError('tooBig');
            cur = { id: '', name: value, version: '', license: '', purl: '', type: '', supplier: '' };
            components.push(cur);
        } else if (tag === 'FileName' || tag === 'SnippetSPDXID') cur = null;
        else if (cur && tag === 'SPDXID') cur.id = value;
        else if (cur && tag === 'PackageVersion') cur.version = value;
        else if (cur && tag === 'PackageLicenseConcluded') { if (value !== 'NOASSERTION' || !cur.license) cur.license = value; }
        else if (cur && tag === 'PackageLicenseDeclared') { if (!cur.license || cur.license === 'NOASSERTION') cur.license = value; }
        else if (cur && tag === 'PackageSupplier') cur.supplier = value;
        else if (cur && tag === 'ExternalRef') {
            const parts = value.split(/\s+/);
            if (parts[1] === 'purl') cur.purl = parts[2] ?? '';
        } else if (tag === 'Relationship') {
            const parts = value.split(/\s+/);
            const [a, type, b] = parts;
            if (type === 'DEPENDS_ON' || type === 'CONTAINS') { const l = deps.get(a); if (l) l.push(b); else deps.set(a, [b]); }
            else if (type === 'DEPENDENCY_OF' || type === 'CONTAINED_BY') { const l = deps.get(b); if (l) l.push(a); else deps.set(b, [a]); }
            else if (type === 'DESCRIBES') roots.push(b);
        } else if (!cur || ['SPDXVersion', 'DataLicense', 'DocumentName', 'Created', 'Creator', 'DocumentNamespace'].includes(tag)) {
            if (!doc.has(tag)) doc.set(tag, value);
        }
    }
    if (components.length === 0) throw new FormatError('notSbom');
    const summary: Array<[string, string]> = [['specVersion', doc.get('SPDXVersion') ?? ''], ['name', doc.get('DocumentName') ?? '']];
    if (doc.get('Created')) summary.push(['timestamp', doc.get('Created')!]);
    return { format: 'spdx', summary, components, deps, roots };
}

const MAX_TREE_ROWS = 4000;

function treeRows(bom: Bom): TableRow[] {
    const byId = new Map(bom.components.map(c => [c.id, c]));
    const label = (id: string): string => {
        const c = byId.get(id);
        return c ? `${c.name}${c.version ? ` ${c.version}` : ''}` : id;
    };
    const depended = new Set<string>();
    for (const list of bom.deps.values()) for (const d of list) depended.add(d);
    // The tree starts at the described components that have dependencies; failing that, at what nothing depends on.
    let starts = bom.roots.filter(r => (bom.deps.get(r)?.length ?? 0) > 0);
    if (starts.length === 0) starts = [...bom.deps.keys()].filter(k => !depended.has(k) && (bom.deps.get(k)?.length ?? 0) > 0);
    if (starts.length === 0) starts = bom.components.filter(c => bom.deps.has(c.id)).slice(0, 1).map(c => c.id);
    const rows: TableRow[] = [];
    const seen = new Set<string>();
    // Each package is expanded once; a second sight is marked and not entered again.
    const stack: Array<[string, number]> = starts.map(s => [s, 0] as [string, number]).reverse();
    while (stack.length && rows.length < MAX_TREE_ROWS) {
        const [id, depth] = stack.pop()!;
        const again = seen.has(id);
        const c = byId.get(id);
        const kidsOf = bom.deps.get(id) ?? [];
        rows.push({
            cells: [`${'  '.repeat(depth)}${depth ? '└ ' : ''}${label(id)}${again && kidsOf.length ? ' ↺' : ''}`, kidsOf.length, c?.license ?? ''],
        });
        if (again) continue;
        seen.add(id);
        for (let k = kidsOf.length - 1; k >= 0; k--) stack.push([kidsOf[k], depth + 1]);
    }
    return rows;
}

function readBom(bytes: Uint8Array): Bom & { raw: string } {
    const text = new TextDecoder().decode(bytes);
    const trimmed = text.replace(/^\uFEFF/, '').trimStart();
    if (trimmed.startsWith('{')) {
        let doc: Record<string, unknown> | null;
        try { doc = asRecord(JSON.parse(trimmed)); } catch { throw new FormatError('json'); }
        if (!doc) throw new FormatError('json');
        if (doc.bomFormat === 'CycloneDX' || doc.components !== undefined && doc.spdxVersion === undefined) return { ...cycloneJson(doc), raw: text };
        if (doc.spdxVersion !== undefined || doc.packages !== undefined) return { ...spdxJson(doc), raw: text };
        throw new FormatError('notSbom');
    }
    if (trimmed.startsWith('<')) {
        const root = parseXml(trimmed);
        if (root.name === 'bom') return { ...cycloneXml(root), raw: text };
        throw new FormatError('notSbom');
    }
    return { ...spdxTagValue(trimmed), raw: text };
}

export function parseSbom(bytes: Uint8Array): DocModel {
    const bom = readBom(bytes);
    const rows: TableRow[] = bom.components.map(c => ({ cells: [c.name, c.version, c.license, c.purl, c.type] }));
    const licenses = new Map<string, number>();
    for (const c of bom.components) {
        const key = c.license || '—';
        licenses.set(key, (licenses.get(key) ?? 0) + 1);
    }
    const licRows: TableRow[] = [...licenses.entries()].sort((a, b) => b[1] - a[1]).map(([name, n]) => ({ cells: [name, n] }));
    const summary: Array<[string, string]> = [...bom.summary.filter(([, v]) => v), ['components', String(bom.components.length)]];
    const sections = [
        section('components', [{ key: 'name' }, { key: 'version', mono: true }, { key: 'license' }, { key: 'purl', mono: true }, { key: 'type' }], rows),
    ];
    if (bom.deps.size > 0) sections.push(section('dependencies', [{ key: 'tree', mono: true }, { key: 'direct', num: true }, { key: 'license' }], treeRows(bom)));
    sections.push(section('licenses', [{ key: 'license' }, { key: 'count', num: true }], licRows));
    return { format: bom.format, summary, sections, notes: [], raw: bom.raw };
}

