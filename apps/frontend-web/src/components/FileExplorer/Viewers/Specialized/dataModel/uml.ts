/**
 * UML models: XMI (1.x as Umbrello and ArgoUML write it, 2.x as Eclipse UML2,
 * Papyrus, Enterprise Architect and others write it; `.xmi` / `.uml`) and
 * StarUML's JSON (`.mdj`). Both are reduced to the same model: classifiers
 * with their attributes and operations, the relations between them, and a
 * tree of everything in the model. Diagram layouts stored in the file are not
 * used; `umlToDot` hands the classes to Graphviz.
 */

import { UML_INK } from './palette';

export type UmlKind = 'class' | 'interface' | 'enum' | 'datatype' | 'component' | 'actor' | 'usecase' | 'other';
export type UmlEdgeKind = 'generalization' | 'realization' | 'association' | 'dependency';

export interface UmlClassifier {
    id: string;
    name: string;
    kind: UmlKind;
    stereotype: string;
    abstract: boolean;
    attrs: string[];
    ops: string[];
    literals: string[];
    /** Enclosing packages, outermost first, joined with "::". */
    pkg: string;
}

export interface UmlEdge {
    from: string;
    to: string;
    kind: UmlEdgeKind;
    label: string;
    fromEnd: string;
    toEnd: string;
    /** The aggregation diamond sits at this end: `from`, `to`, or neither. */
    diamond: 'from' | 'to' | '';
    filled: boolean;
}

export interface UmlNode {
    kind: string;
    name: string;
    children: UmlNode[];
}

export interface UmlModel {
    format: 'xmi1' | 'xmi2' | 'mdj';
    name: string;
    classifiers: UmlClassifier[];
    edges: UmlEdge[];
    tree: UmlNode[];
    /** Counts of every element type in the file, most frequent first. */
    census: [string, number][];
}

const MAX_NODES = 6000;
const VIS: Record<string, string> = { public: '+', private: '-', protected: '#', package: '~' };

/** The head of an `.xmi` / `.uml` / `.mdj`: XMI, or StarUML's JSON. */
export function looksLikeUml(head: Uint8Array, filename: string): boolean {
    const text = new TextDecoder('utf-8').decode(head.subarray(0, 4096));
    if (/\.mdj$/i.test(filename)) return /"_type"\s*:\s*"Project"/.test(text) || /^\s*\{/.test(text);
    if (/<(?:\w+:)?XMI\b|xmi:version|xmlns:xmi|xmlns:uml|<uml:Model|<UML:Model/i.test(text)) return true;
    return /^\s*<\?xml/.test(text) && /<(?:\w+:)?(?:Model|Package)\b/.test(text) && /uml/i.test(text);
}

const kindOf = (t: string): UmlKind | null => {
    switch (t) {
        case 'Class': case 'UMLClass': return 'class';
        case 'Interface': case 'UMLInterface': return 'interface';
        case 'Enumeration': case 'UMLEnumeration': return 'enum';
        case 'DataType': case 'PrimitiveType': case 'UMLDataType': case 'UMLPrimitiveType': return 'datatype';
        case 'Component': case 'UMLComponent': return 'component';
        case 'Actor': case 'UMLActor': return 'actor';
        case 'UseCase': case 'UMLUseCase': return 'usecase';
        case 'Signal': case 'UMLSignal': return 'other';
        default: return null;
    }
};

function mult(lower: string, upper: string): string {
    if (!lower && !upper) return '';
    if (lower === upper || !lower) return upper || lower;
    return `${lower}..${upper}`;
}

// ───────────────────────── XMI ─────────────────────────

const attr = (e: Element, ...names: string[]): string => {
    for (const n of names) {
        const v = e.getAttribute(n);
        if (v !== null) return v;
    }
    return '';
};

const idOf = (e: Element): string => attr(e, 'xmi:id', 'xmi.id', 'id');
const refOf = (e: Element): string => attr(e, 'xmi:idref', 'xmi.idref', 'href').replace(/^.*#/, '');
const tagOf = (e: Element): string => e.tagName.replace(/^.*:/, '');
const typeOf = (e: Element): string => {
    const t = attr(e, 'xmi:type', 'xsi:type');
    if (t) return t.replace(/^.*:/, '');
    const tag = tagOf(e);
    return tag.charAt(0).toUpperCase() + tag.slice(1);
};

function childrenNamed(e: Element, ...names: string[]): Element[] {
    return Array.from(e.children).filter(c => names.includes(tagOf(c)));
}

function readXmi(text: string): UmlModel {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length > 0) throw new Error('format');
    const root = doc.documentElement;
    const xmi1 = /xmi\.version/.test(root.outerHTML.slice(0, 400)) || root.getAttribute('xmi.version') !== null;

    const byId = new Map<string, Element>();
    const census = new Map<string, number>();
    const all = Array.from(root.getElementsByTagName('*'));
    for (const e of all) {
        const id = idOf(e);
        if (id && !byId.has(id)) byId.set(id, e);
        const t = typeOf(e);
        census.set(t, (census.get(t) ?? 0) + 1);
    }
    const nameOf = (id: string): string => {
        const e = byId.get(id);
        return e ? attr(e, 'name') : id.replace(/^.*[/#]/, '');
    };
    /** The name of a type given as an attribute, a `<type href>` child, or an id. */
    const typeName = (e: Element): string => {
        const a = attr(e, 'type');
        if (a) return nameOf(a);
        const c = childrenNamed(e, 'type')[0];
        if (c) return nameOf(refOf(c) || attr(c, 'xmi:idref')) || attr(c, 'name');
        const c1 = childrenNamed(e, 'StructuralFeature.type', 'TypedElement.type', 'Parameter.type')[0];
        if (c1?.firstElementChild) return nameOf(refOf(c1.firstElementChild)) || attr(c1.firstElementChild, 'name');
        return '';
    };
    const valueOf = (e: Element, name: string): string => {
        const c = childrenNamed(e, name)[0];
        return c ? attr(c, 'value') : '';
    };
    const multOf = (e: Element): string => {
        const m = attr(e, 'multiplicity');
        if (m) return m;
        return mult(valueOf(e, 'lowerValue'), valueOf(e, 'upperValue'));
    };

    const classifiers: UmlClassifier[] = [];
    const known = new Map<string, UmlClassifier>();
    const packagePath = (e: Element): string => {
        const parts: string[] = [];
        for (let p = e.parentElement; p; p = p.parentElement) {
            const t = typeOf(p);
            if (t === 'Package' || t === 'Model' || t === 'Profile') {
                const n = attr(p, 'name');
                if (n) parts.unshift(n);
            }
        }
        return parts.join('::');
    };

    const attrLine = (e: Element): string => {
        const vis = VIS[attr(e, 'visibility') || 'public'] ?? '+';
        const t = typeName(e);
        const m = multOf(e);
        return `${vis} ${attr(e, 'name')}${t ? ` : ${t}` : ''}${m && m !== '1' ? ` [${m}]` : ''}`;
    };
    const opLine = (e: Element): string => {
        const vis = VIS[attr(e, 'visibility') || 'public'] ?? '+';
        const params: string[] = [];
        let ret = '';
        const ps = [...childrenNamed(e, 'ownedParameter'), ...childrenNamed(e, 'BehavioralFeature.parameter').flatMap(c => Array.from(c.children))];
        for (const p of ps) {
            const dir = attr(p, 'direction', 'kind');
            const t = typeName(p);
            if (dir === 'return') ret = t;
            else params.push(`${attr(p, 'name')}${t ? `: ${t}` : ''}`);
        }
        return `${vis} ${attr(e, 'name')}(${params.join(', ')})${ret ? ` : ${ret}` : ''}`;
    };

    for (const e of all) {
        const kind = kindOf(typeOf(e));
        const id = idOf(e);
        if (!kind || !id) continue;
        const features = [...Array.from(e.children), ...childrenNamed(e, 'Classifier.feature').flatMap(c => Array.from(c.children))];
        const c: UmlClassifier = {
            id,
            name: attr(e, 'name') || '(unnamed)',
            kind,
            stereotype: attr(e, 'stereotype'),
            abstract: attr(e, 'isAbstract') === 'true',
            attrs: [],
            ops: [],
            literals: [],
            pkg: packagePath(e),
        };
        for (const f of features) {
            const ft = typeOf(f);
            if ((ft === 'Property' || ft === 'Attribute' || tagOf(f) === 'ownedAttribute') && !attr(f, 'association')) c.attrs.push(attrLine(f));
            else if (ft === 'Operation' || tagOf(f) === 'ownedOperation') c.ops.push(opLine(f));
            else if (ft === 'EnumerationLiteral' || tagOf(f) === 'ownedLiteral') c.literals.push(attr(f, 'name'));
        }
        classifiers.push(c);
        known.set(id, c);
    }

    const edges: UmlEdge[] = [];
    const edge = (from: string, to: string, kind: UmlEdgeKind, extra: Partial<UmlEdge> = {}) => {
        if (known.has(from) && known.has(to)) edges.push({ from, to, kind, label: '', fromEnd: '', toEnd: '', diamond: '', filled: false, ...extra });
    };
    const refsOf = (e: Element, attrName: string, child: string): string[] => {
        const a = attr(e, attrName);
        if (a) return a.split(/\s+/).filter(Boolean);
        return childrenNamed(e, child, `${tagOf(e)}.${child}`).flatMap(c => (refOf(c) ? [refOf(c)] : Array.from(c.children).map(refOf).filter(Boolean)));
    };
    const enclosingClassifier = (e: Element): string => {
        for (let p = e.parentElement; p; p = p.parentElement) {
            const id = idOf(p);
            if (id && known.has(id)) return id;
        }
        return '';
    };

    for (const e of all) {
        const t = typeOf(e);
        if (t === 'Generalization') {
            const child = attr(e, 'child', 'specific') || refsOf(e, 'child', 'child')[0] || enclosingClassifier(e);
            const parent = attr(e, 'parent', 'general') || refsOf(e, 'parent', 'parent')[0] || refsOf(e, 'general', 'general')[0];
            if (child && parent) edge(child, parent, 'generalization');
        } else if (t === 'InterfaceRealization' || t === 'Realization' || (t === 'Abstraction' && /realiz/i.test(attr(e, 'stereotype')))) {
            const client = refsOf(e, 'client', 'client')[0] || enclosingClassifier(e);
            const supplier = refsOf(e, 'contract', 'contract')[0] || refsOf(e, 'supplier', 'supplier')[0];
            if (client && supplier) edge(client, supplier, 'realization');
        } else if (t === 'Dependency' || t === 'Usage' || t === 'Abstraction' || t === 'Permission') {
            const client = refsOf(e, 'client', 'client')[0];
            const supplier = refsOf(e, 'supplier', 'supplier')[0];
            if (client && supplier) edge(client, supplier, 'dependency');
        } else if (t === 'Association' || t === 'AssociationClass') {
            const ends = xmi1
                ? childrenNamed(e, 'Association.connection').flatMap(c => Array.from(c.children)).map(x => ({
                    type: attr(x, 'type') || refsOf(x, 'type', 'AssociationEnd.participant')[0] || '',
                    name: attr(x, 'name'), mult: multOf(x), aggregation: attr(x, 'aggregation'),
                }))
                : (refsOf(e, 'memberEnd', 'memberEnd').map(id => byId.get(id)).filter((x): x is Element => !!x)).map(x => ({
                    type: attr(x, 'type') || refOf(childrenNamed(x, 'type')[0] ?? x), name: attr(x, 'name'), mult: multOf(x), aggregation: attr(x, 'aggregation'),
                }));
            if (ends.length >= 2) {
                const [a, b] = ends;
                // UML 1.x: the end with an aggregation is the whole. UML 2: the property's aggregation names the part, the whole is the other end.
                const diamondAt = (end: typeof a, other: typeof a): 'from' | 'to' | '' => {
                    if (end.aggregation !== 'composite' && end.aggregation !== 'shared' && end.aggregation !== 'aggregate') return '';
                    return xmi1 ? (end === a ? 'from' : 'to') : (other === a ? 'from' : 'to');
                };
                const diamond = diamondAt(a, b) || diamondAt(b, a);
                const agg = [a, b].some(x => x.aggregation === 'composite');
                edge(a.type, b.type, 'association', { label: attr(e, 'name'), fromEnd: [a.mult, a.name].filter(Boolean).join(' '), toEnd: [b.mult, b.name].filter(Boolean).join(' '), diamond, filled: agg });
            }
        }
    }

    // The model tree: packages and classifiers (with their members counted), then the rest by type.
    let budget = MAX_NODES;
    const build = (e: Element): UmlNode[] => {
        const out: UmlNode[] = [];
        for (const c of Array.from(e.children)) {
            if (budget <= 0) break;
            const t = typeOf(c);
            const cls = kindOf(t);
            const holders = ['Package', 'Model', 'Profile'].includes(t) || tagOf(c).startsWith('Namespace.') || tagOf(c) === 'XMI.content' || tagOf(c) === 'ownedElement';
            if (holders || cls || ['Association', 'Generalization', 'Dependency', 'Realization', 'Usage', 'Abstraction', 'Collaboration', 'Interaction', 'StateMachine', 'Activity'].includes(t)) {
                if (!holders || attr(c, 'name') || ['Package', 'Model'].includes(t)) {
                    budget--;
                    const node: UmlNode = { kind: t, name: attr(c, 'name'), children: build(c) };
                    if (cls) {
                        const k = known.get(idOf(c));
                        if (k) node.name = `${k.name}${k.attrs.length + k.ops.length ? ` (${k.attrs.length} / ${k.ops.length})` : ''}`;
                    }
                    out.push(node);
                } else out.push(...build(c));
            } else if (tagOf(c).includes('.') || tagOf(c).startsWith('XMI')) out.push(...build(c));
            else out.push(...build(c));
        }
        return out;
    };
    const tree = build(root);

    if (classifiers.length === 0 && edges.length === 0 && tree.length === 0) throw new Error('empty');
    const model = Array.from(all).find(e => ['Model', 'Package'].includes(typeOf(e)) && attr(e, 'name'));
    return {
        format: xmi1 ? 'xmi1' : 'xmi2',
        name: model ? attr(model, 'name') : '',
        classifiers,
        edges,
        tree,
        census: [...census.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40),
    };
}

// ───────────────────────── StarUML (.mdj) ─────────────────────────

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const sv = (v: unknown): string => (typeof v === 'string' ? v : '');

function readMdj(text: string): UmlModel {
    let root: unknown;
    try { root = JSON.parse(text); } catch { throw new Error('format'); }
    if (!isObj(root)) throw new Error('format');

    const byId = new Map<string, Json>();
    const census = new Map<string, number>();
    const index = (o: unknown, depth: number) => {
        if (depth > 60) return;
        if (Array.isArray(o)) { for (const x of o) index(x, depth + 1); return; }
        if (!isObj(o)) return;
        if (typeof o._id === 'string') byId.set(o._id, o);
        if (typeof o._type === 'string') census.set(o._type, (census.get(o._type) ?? 0) + 1);
        for (const v of Object.values(o)) if (v && typeof v === 'object') index(v, depth + 1);
    };
    index(root, 0);
    const deref = (v: unknown): Json | undefined => {
        if (isObj(v) && typeof v.$ref === 'string') return byId.get(v.$ref);
        return isObj(v) ? v : undefined;
    };
    const refId = (v: unknown): string => (isObj(v) && typeof v.$ref === 'string' ? v.$ref : '');
    const typeText = (v: unknown): string => {
        if (typeof v === 'string') return v;
        const t = deref(v);
        return t ? sv(t.name) : '';
    };

    const classifiers: UmlClassifier[] = [];
    const known = new Set<string>();
    const edges: UmlEdge[] = [];
    let budget = MAX_NODES;

    const attrLine = (a: Json): string => {
        const t = typeText(a.type);
        const m = sv(a.multiplicity);
        return `${VIS[sv(a.visibility) || 'public'] ?? '+'} ${sv(a.name)}${t ? ` : ${t}` : ''}${m && m !== '1' ? ` [${m}]` : ''}`;
    };
    const opLine = (o: Json): string => {
        const params = Array.isArray(o.parameters) ? o.parameters.filter(isObj) : [];
        const ret = params.find(p => p.direction === 'return');
        const args = params.filter(p => p.direction !== 'return').map(p => `${sv(p.name)}${typeText(p.type) ? `: ${typeText(p.type)}` : ''}`);
        return `${VIS[sv(o.visibility) || 'public'] ?? '+'} ${sv(o.name)}(${args.join(', ')})${ret && typeText(ret.type) ? ` : ${typeText(ret.type)}` : ''}`;
    };

    const walk = (o: Json, pkg: string, depth: number): UmlNode[] => {
        const nodes: UmlNode[] = [];
        const kids = Array.isArray(o.ownedElements) ? o.ownedElements.filter(isObj) : [];
        for (const k of kids) {
            if (budget <= 0 || depth > 40) break;
            const t = sv(k._type);
            const kind = kindOf(t);
            const name = sv(k.name);
            if (kind) {
                const attrs = Array.isArray(k.attributes) ? k.attributes.filter(isObj) : [];
                const ops = Array.isArray(k.operations) ? k.operations.filter(isObj) : [];
                const lits = Array.isArray(k.literals) ? k.literals.filter(isObj) : [];
                const id = sv(k._id);
                classifiers.push({
                    id, name: name || '(unnamed)', kind, stereotype: typeText(k.stereotype) || '', abstract: k.isAbstract === true,
                    attrs: attrs.map(attrLine), ops: ops.map(opLine), literals: lits.map(l => sv(l.name)), pkg,
                });
                known.add(id);
            }
            budget--;
            const inner = walk(k, ['UMLPackage', 'UMLModel', 'UMLSubsystem'].includes(t) && name ? (pkg ? `${pkg}::${name}` : name) : pkg, depth + 1);
            const label = kind ? `${name}${(Array.isArray(k.attributes) ? k.attributes.length : 0) + (Array.isArray(k.operations) ? k.operations.length : 0) ? ` (${Array.isArray(k.attributes) ? k.attributes.length : 0} / ${Array.isArray(k.operations) ? k.operations.length : 0})` : ''}` : name;
            if (!/View$|Diagram$/.test(t) || /Diagram$/.test(t)) nodes.push({ kind: t.replace(/^UML/, ''), name: label, children: inner });
        }
        return nodes;
    };
    const tree = walk(root, '', 0);

    // Relations live anywhere in the tree; collect them once the classifiers are known.
    const rel = (o: unknown, depth: number) => {
        if (depth > 60) return;
        if (Array.isArray(o)) { for (const x of o) rel(x, depth + 1); return; }
        if (!isObj(o)) return;
        const t = sv(o._type);
        const s = refId(o.source);
        const g = refId(o.target);
        if (t === 'UMLGeneralization' && known.has(s) && known.has(g)) edges.push({ from: s, to: g, kind: 'generalization', label: '', fromEnd: '', toEnd: '', diamond: '', filled: false });
        else if ((t === 'UMLInterfaceRealization' || t === 'UMLRealization') && known.has(s) && known.has(g)) edges.push({ from: s, to: g, kind: 'realization', label: '', fromEnd: '', toEnd: '', diamond: '', filled: false });
        else if ((t === 'UMLDependency' || t === 'UMLUsage') && known.has(s) && known.has(g)) edges.push({ from: s, to: g, kind: 'dependency', label: sv(o.name), fromEnd: '', toEnd: '', diamond: '', filled: false });
        else if (t === 'UMLAssociation' && isObj(o.end1) && isObj(o.end2)) {
            const a = refId(o.end1.reference);
            const b = refId(o.end2.reference);
            const agg = (e: Json) => (e.aggregation === 'composite' || e.aggregation === 'shared' ? sv(e.aggregation) : '');
            if (known.has(a) && known.has(b)) {
                const aAgg = agg(o.end1);
                const bAgg = agg(o.end2);
                edges.push({
                    from: a, to: b, kind: 'association', label: sv(o.name),
                    fromEnd: [sv(o.end1.multiplicity), sv(o.end1.name)].filter(Boolean).join(' '),
                    toEnd: [sv(o.end2.multiplicity), sv(o.end2.name)].filter(Boolean).join(' '),
                    diamond: aAgg ? 'from' : bAgg ? 'to' : '',
                    filled: aAgg === 'composite' || bAgg === 'composite',
                });
            }
        }
        for (const v of Object.values(o)) if (v && typeof v === 'object' && !('$ref' in (v as Json))) rel(v, depth + 1);
    };
    rel(root, 0);

    if (classifiers.length === 0 && tree.length === 0) throw new Error('empty');
    return {
        format: 'mdj',
        name: sv(root.name),
        classifiers,
        edges,
        tree,
        census: [...census.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40),
    };
}

export function readUml(text: string): UmlModel {
    return /^\s*[{[]/.test(text) ? readMdj(text) : readXmi(text);
}

// ───────────────────────── Graphviz ─────────────────────────

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const clip = (s: string, n = 60): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

const MAX_MEMBERS = 40;

/** A class diagram in DOT: record-like tables for the classifiers, UML arrow heads for the relations. */
export function umlToDot(model: UmlModel, pkg: string | null): { dot: string; classes: number; edges: number } {
    const inPkg = model.classifiers.filter(c => pkg === null || c.pkg === pkg || c.pkg.startsWith(`${pkg}::`));
    // Primitive types (int, String ...) would crowd the page: they stay out unless a relation reaches them.
    const linked = new Set(model.edges.flatMap(e => [e.from, e.to]));
    const shown = inPkg.filter(c => c.kind !== 'datatype' || linked.has(c.id));
    const index = new Map(shown.map((c, i) => [c.id, i]));
    const lines: string[] = [
        'digraph uml {',
        `  rankdir=BT; nodesep=0.35; ranksep=0.6; bgcolor="transparent";`,
        `  node [shape=plain, fontname="Helvetica", fontsize=10, fontcolor="${UML_INK.text}"];`,
        `  edge [fontname="Helvetica", fontsize=9, color="${UML_INK.edge}", fontcolor="${UML_INK.edge}", arrowsize=0.8];`,
    ];
    const rows = (items: string[]): string => {
        const head = items.slice(0, MAX_MEMBERS).map(i => esc(clip(i, 70))).join('<br align="left"/>');
        const more = items.length > MAX_MEMBERS ? `<br align="left"/>… +${items.length - MAX_MEMBERS}` : '';
        return `${head}${more}<br align="left"/>`;
    };
    for (const c of shown) {
        const stereo = c.kind === 'interface' ? 'interface' : c.kind === 'enum' ? 'enumeration' : c.stereotype;
        const title = `${stereo ? `&lt;&lt;${esc(stereo)}&gt;&gt;<br/>` : ''}<b>${c.abstract ? '<i>' : ''}${esc(clip(c.name))}${c.abstract ? '</i>' : ''}</b>`;
        const body: string[] = [];
        if (c.kind === 'enum' && c.literals.length) body.push(`<tr><td align="left" balign="left">${rows(c.literals)}</td></tr>`);
        else {
            if (c.attrs.length) body.push(`<tr><td align="left" balign="left">${rows(c.attrs)}</td></tr>`);
            if (c.ops.length) body.push(`<tr><td align="left" balign="left">${rows(c.ops)}</td></tr>`);
        }
        lines.push(`  n${index.get(c.id)} [label=<<table border="1" cellborder="0" cellspacing="0" cellpadding="4" color="${UML_INK.stroke}" bgcolor="${UML_INK.body}"><tr><td bgcolor="${UML_INK.header}">${title}</td></tr>${body.join('')}</table>>];`);
    }
    let edgeCount = 0;
    for (const e of model.edges) {
        const a = index.get(e.from);
        const b = index.get(e.to);
        if (a === undefined || b === undefined) continue;
        edgeCount++;
        const attrs: string[] = [];
        if (e.kind === 'generalization') attrs.push('arrowhead=empty');
        else if (e.kind === 'realization') attrs.push('arrowhead=empty', 'style=dashed');
        else if (e.kind === 'dependency') attrs.push('arrowhead=vee', 'style=dashed');
        else {
            attrs.push('dir=both');
            const dia = e.filled ? 'diamond' : 'odiamond';
            attrs.push(`arrowtail=${e.diamond === 'from' ? dia : 'none'}`, `arrowhead=${e.diamond === 'to' ? dia : 'none'}`);
            if (e.fromEnd) attrs.push(`taillabel="${esc(clip(e.fromEnd, 24))}"`);
            if (e.toEnd) attrs.push(`headlabel="${esc(clip(e.toEnd, 24))}"`);
        }
        if (e.label) attrs.push(`label="${esc(clip(e.label, 30))}"`);
        lines.push(`  n${a} -> n${b} [${attrs.join(', ')}];`);
    }
    lines.push('}');
    return { dot: lines.join('\n'), classes: shown.length, edges: edgeCount };
}
