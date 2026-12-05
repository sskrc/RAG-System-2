// Phylogenetic trees: Newick (with NHX / BEAST comments), PhyloXML and the
// TREES block of NEXUS, plus the layouts the viewer draws (rectangular and
// circular, with or without branch lengths). Parsing is iterative, so a
// caterpillar of 20,000 internal nodes does not blow the call stack.

export interface TreeNode {
    /** Preorder index, stable for a parsed tree (the collapse set keys on it). */
    id: number;
    name: string;
    /** Distance to the parent, null when the file gives none. */
    length: number | null;
    /** An internal node's label (bootstrap, posterior, `0.95/80`). */
    support: string | null;
    children: TreeNode[];
    props: Record<string, string>;
}

export interface ParsedTree {
    name: string;
    root: TreeNode;
    leafCount: number;
    nodeCount: number;
    /** At least one branch has a length. */
    hasLengths: boolean;
    rooted: boolean | null;
}

export class TreeError extends Error {
    constructor(readonly code: 'EMPTY' | 'NOT_TREE' | 'TOO_LARGE' | 'BAD_XML') { super(code); }
}

const MAX_TREE_NODES = 120_000;
const MAX_TREES = 500;

const newNode = (): TreeNode => ({ id: 0, name: '', length: null, support: null, children: [], props: {} });

const finish = (name: string, root: TreeNode, rooted: boolean | null): ParsedTree => {
    let n = 0;
    let leaves = 0;
    let hasLengths = false;
    const stack = [root];
    // Preorder: children are pushed reversed so they pop in order.
    while (stack.length) {
        const node = stack.pop() as TreeNode;
        node.id = n++;
        if (!node.children.length) leaves++;
        if (node.length !== null) hasLengths = true;
        for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]);
    }
    return { name, root, leafCount: leaves, nodeCount: n, hasLengths, rooted };
};

const parseProps = (body: string, into: Record<string, string>) => {
    for (const part of body.split(':')) {
        const eq = part.indexOf('=');
        if (eq > 0) into[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
    }
};

/** All trees in a Newick text (one per `;`). */
export function parseNewick(text: string): ParsedTree[] {
    const trees: ParsedTree[] = [];
    const n = text.length;
    let i = 0;
    const ws = () => { while (i < n && /\s/.test(text[i])) i++; };
    while (i < n && trees.length < MAX_TREES) {
        ws();
        if (i >= n) break;
        // An optional `[&R]` / `[&U]` rooting comment before the tree.
        let rooted: boolean | null = null;
        while (text[i] === '[') {
            const end = text.indexOf(']', i);
            if (end < 0) { i = n; break; }
            const c = text.slice(i + 1, end);
            if (/^&R$/i.test(c)) rooted = true; else if (/^&U$/i.test(c)) rooted = false;
            i = end + 1;
            ws();
        }
        if (i >= n) break;
        if (text[i] !== '(' && !/[^\s;]/.test(text[i])) { i++; continue; }
        const root = newNode();
        let cur = root;
        const stack: TreeNode[] = [];
        let count = 1;
        let done = false;
        let sawStructure = false;
        const readLabel = (): string => {
            ws();
            if (text[i] === "'") {
                let out = '';
                i++;
                while (i < n) {
                    if (text[i] === "'") { if (text[i + 1] === "'") { out += "'"; i += 2; continue; } i++; break; }
                    out += text[i++];
                }
                return out;
            }
            const s = i;
            while (i < n && !'(),:;[]'.includes(text[i])) i++;
            return text.slice(s, i).trim().replace(/\s+/g, ' ').replace(/_/g, ' ');
        };
        while (i < n && !done) {
            const ch = text[i];
            if (ch === '(') {
                sawStructure = true;
                const child = newNode();
                cur.children.push(child);
                stack.push(cur);
                cur = child;
                if (++count > MAX_TREE_NODES) throw new TreeError('TOO_LARGE');
                i++;
            } else if (ch === ',') {
                const parent = stack[stack.length - 1];
                if (!parent) { i++; continue; }
                const sib = newNode();
                parent.children.push(sib);
                cur = sib;
                if (++count > MAX_TREE_NODES) throw new TreeError('TOO_LARGE');
                i++;
            } else if (ch === ')') {
                const parent = stack.pop();
                if (!parent) throw new TreeError('NOT_TREE');
                cur = parent;
                i++;
                const label = readLabel();
                if (label) cur.support = label;
            } else if (ch === ':') {
                i++;
                ws();
                const s = i;
                while (i < n && /[0-9eE+\-.]/.test(text[i])) i++;
                const v = Number(text.slice(s, i));
                cur.length = Number.isFinite(v) && i > s ? v : null;
            } else if (ch === '[') {
                const end = text.indexOf(']', i);
                const stop = end < 0 ? n : end;
                const c = text.slice(i + 1, stop);
                if (/^&&NHX:/i.test(c)) parseProps(c.slice(6), cur.props);
                else if (c.startsWith('&')) for (const m of c.slice(1).matchAll(/([\w.%-]+)=("[^"]*"|\{[^}]*\}|[^,]+)/g)) cur.props[m[1]] = m[2].replace(/^"|"$/g, '');
                i = stop + 1;
            } else if (ch === ';') {
                done = true;
                i++;
            } else if (/\s/.test(ch)) {
                i++;
            } else {
                const label = readLabel();
                if (label) cur.name = label; else i++;
            }
        }
        if (stack.length) throw new TreeError('NOT_TREE');
        if (!sawStructure && !root.name) continue;
        trees.push(finish(`#${trees.length + 1}`, root, rooted));
    }
    if (!trees.length) throw new TreeError('EMPTY');
    return trees;
}

/** PhyloXML: every `<phylogeny>`. */
export function parsePhyloXml(text: string): ParsedTree[] {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new TreeError('BAD_XML');
    const trees: ParsedTree[] = [];
    const local = (el: Element) => el.localName;
    const kids = (el: Element, name: string) => Array.from(el.children).filter(c => local(c) === name);
    const textOf = (el: Element | undefined) => (el?.textContent ?? '').trim();
    const phylos = Array.from(doc.getElementsByTagName('*')).filter(e => local(e) === 'phylogeny');
    for (const ph of phylos) {
        if (trees.length >= MAX_TREES) break;
        const top = kids(ph, 'clade')[0];
        if (!top) continue;
        const root = newNode();
        let count = 0;
        const fill = (node: TreeNode, el: Element) => {
            const tax = kids(el, 'taxonomy')[0];
            const seq = kids(el, 'sequence')[0];
            node.name = textOf(kids(el, 'name')[0])
                || (tax ? textOf(kids(tax, 'scientific_name')[0]) || textOf(kids(tax, 'common_name')[0]) : '')
                || (seq ? textOf(kids(seq, 'name')[0]) : '');
            const bl = el.getAttribute('branch_length') ?? textOf(kids(el, 'branch_length')[0]);
            const v = bl === '' || bl === null ? NaN : Number(bl);
            node.length = Number.isFinite(v) ? v : null;
            const conf = kids(el, 'confidence')[0];
            if (conf) {
                node.support = textOf(conf) || null;
                const type = conf.getAttribute('type');
                if (type) node.props.confidence_type = type;
            }
            if (tax) for (const c of Array.from(tax.children)) if (textOf(c) && local(c) !== 'scientific_name') node.props[local(c)] = textOf(c);
        };
        const stack: [TreeNode, Element][] = [[root, top]];
        while (stack.length) {
            const [node, el] = stack.pop() as [TreeNode, Element];
            if (++count > MAX_TREE_NODES) throw new TreeError('TOO_LARGE');
            fill(node, el);
            for (const c of kids(el, 'clade')) {
                const child = newNode();
                node.children.push(child);
                stack.push([child, c]);
            }
        }
        trees.push(finish(textOf(kids(ph, 'name')[0]) || `#${trees.length + 1}`, root, ph.getAttribute('rooted') === 'true' ? true : ph.getAttribute('rooted') === 'false' ? false : null));
    }
    if (!trees.length) throw new TreeError('EMPTY');
    return trees;
}

// ───────────────────────── Layout ─────────────────────────

export interface LaidNode {
    node: TreeNode;
    parent: LaidNode | null;
    /** Distance from the root: summed lengths, or the number of edges for a cladogram, normalised to [0, 1]. */
    x: number;
    /** Leaf order position in [0, 1]; an internal node sits at the middle of its children. */
    y: number;
    collapsed: boolean;
    /** Leaves under a collapsed node. */
    hidden: number;
    leaf: boolean;
    children: LaidNode[];
}

export interface Layout {
    root: LaidNode;
    /** All nodes in preorder. */
    nodes: LaidNode[];
    /** Leaves (and collapsed clades) top to bottom. */
    tips: LaidNode[];
    /** The summed length the x = 1 edge stands for (phylogram), or 0. */
    span: number;
}

/** Lay a tree out. `lengths` false gives a cladogram: every tip at the right edge. */
export function layoutTree(tree: ParsedTree, lengths: boolean, collapsed: ReadonlySet<number>): Layout {
    const nodes: LaidNode[] = [];
    const tips: LaidNode[] = [];
    const leavesUnder = new Map<TreeNode, number>();
    // Post-order leaf counts for collapsed clades.
    const order: TreeNode[] = [];
    const st = [tree.root];
    while (st.length) { const t = st.pop() as TreeNode; order.push(t); for (const c of t.children) st.push(c); }
    for (let k = order.length - 1; k >= 0; k--) {
        const t = order[k];
        leavesUnder.set(t, t.children.length ? t.children.reduce((s, c) => s + (leavesUnder.get(c) ?? 1), 0) : 1);
    }
    const useLengths = lengths && tree.hasLengths;
    const rootLaid: LaidNode = { node: tree.root, parent: null, x: 0, y: 0, collapsed: false, hidden: 0, leaf: false, children: [] };
    const stack: [LaidNode, number][] = [[rootLaid, 0]];
    let maxX = 0;
    // Preorder walk assigning raw depth (length sum or edge count); tips get their order here.
    const walk: LaidNode[] = [];
    while (stack.length) {
        const [ln, depth] = stack.pop() as [LaidNode, number];
        ln.x = depth;
        if (depth > maxX) maxX = depth;
        walk.push(ln);
        nodes.push(ln);
        const t = ln.node;
        const isCollapsed = collapsed.has(t.id) && t.children.length > 0;
        ln.collapsed = isCollapsed;
        ln.leaf = !t.children.length || isCollapsed;
        if (isCollapsed) ln.hidden = leavesUnder.get(t) ?? 0;
        if (ln.leaf) continue;
        for (let i = t.children.length - 1; i >= 0; i--) {
            const c = t.children[i];
            const cl: LaidNode = { node: c, parent: ln, x: 0, y: 0, collapsed: false, hidden: 0, leaf: false, children: [] };
            ln.children.unshift(cl);
            stack.push([cl, depth + (useLengths ? Math.max(0, c.length ?? 0) : 1)]);
        }
    }
    // Tip order = preorder of leaves; y from order, internal y from children (reverse preorder).
    for (const ln of walk) if (ln.leaf) tips.push(ln);
    const denom = Math.max(1, tips.length - 1);
    tips.forEach((tp, idx) => { tp.y = tips.length === 1 ? 0.5 : idx / denom; });
    for (let k = walk.length - 1; k >= 0; k--) {
        const ln = walk[k];
        if (!ln.leaf && ln.children.length) ln.y = (ln.children[0].y + ln.children[ln.children.length - 1].y) / 2;
    }
    const span = useLengths ? maxX : 0;
    for (const ln of walk) {
        ln.x = maxX > 0 ? ln.x / maxX : 0;
        // A cladogram's tips all end at the right edge.
        if (!useLengths && ln.leaf) ln.x = 1;
    }
    return { root: rootLaid, nodes, tips, span };
}

/** Leaf names under a node, capped. */
export function leafNames(node: TreeNode, cap = 200): string[] {
    const out: string[] = [];
    const st = [node];
    while (st.length && out.length < cap) {
        const t = st.pop() as TreeNode;
        if (!t.children.length) out.push(t.name);
        else for (let i = t.children.length - 1; i >= 0; i--) st.push(t.children[i]);
    }
    return out;
}
