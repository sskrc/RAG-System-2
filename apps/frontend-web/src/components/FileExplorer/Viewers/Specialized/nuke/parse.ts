// Foundry Nuke script (.nk): a TCL-flavoured text of `Class { knob value ... }`
// blocks. The graph is not written as edges: nodes are pushed on a stack and a
// node with `inputs N` takes the top N entries (the first one popped is its
// input 0). `push $Nxxxx` / `push 0` / `set Nxxxx [stack 0]` move entries
// around, and a Group node is followed by its inner graph up to `end_group`.

export interface NukeNode {
    id: number;
    cls: string;
    name: string;
    knobs: [string, string][];
    /** Node ids feeding each input; null is an input left unconnected. */
    inputs: (number | null)[];
    disabled: boolean;
}

export interface NukeScope {
    name: string;
    nodes: NukeNode[];
}

export interface NukeScript {
    version: string;
    root: [string, string][];
    scopes: NukeScope[];
}

const ZERO_INPUT = new Set([
    'Read', 'Constant', 'ColorBar', 'ColorWheel', 'CheckerBoard', 'CheckerBoard2', 'Noise', 'Radial', 'Ramp', 'Rectangle', 'Text', 'Text2',
    'Camera', 'Camera2', 'Axis', 'Axis2', 'Light', 'Light2', 'ReadGeo', 'ReadGeo2', 'Input', 'Sphere', 'Cube', 'Cylinder', 'Card', 'Card2',
    'PostageStamp', 'Backdrop', 'StickyNote', 'BackdropNode', 'GenerateLUT', 'ParticleEmitter', 'Expression', 'FillMat', 'Group', 'LiveGroup',
]);

const MAX_NODES = 20000;

/** Reads `{ ... }` from `src[i] === '{'`, honouring quotes and backslashes; returns the inside and the index after the brace. */
function readBraced(src: string, i: number): [string, number] {
    let depth = 0;
    let quote = false;
    const start = i;
    for (; i < src.length; i++) {
        const c = src[i];
        if (c === '\\') {
            i++;
        } else if (c === '"') quote = !quote;
        else if (!quote && c === '{') depth++;
        else if (!quote && c === '}') {
            depth--;
            if (depth === 0) return [src.slice(start + 1, i), i + 1];
        }
    }
    return [src.slice(start + 1), src.length];
}

function readQuoted(src: string, i: number): [string, number] {
    let j = i + 1;
    for (; j < src.length; j++) {
        if (src[j] === '\\') j++;
        else if (src[j] === '"') break;
    }
    return [src.slice(i + 1, j), j + 1];
}

/** `key value` pairs of a node block; a value is a word, a quoted string or a braced run. */
function readKnobs(block: string): [string, string][] {
    const out: [string, string][] = [];
    let i = 0;
    const n = block.length;
    while (i < n) {
        while (i < n && /\s/.test(block[i])) i++;
        if (i >= n) break;
        let j = i;
        while (j < n && !/\s/.test(block[j])) j++;
        const key = block.slice(i, j);
        i = j;
        while (i < n && (block[i] === ' ' || block[i] === '\t')) i++;
        let value = '';
        if (block[i] === '{') {
            [value, i] = readBraced(block, i);
            value = `{${value}}`;
        } else if (block[i] === '"') {
            [value, i] = readQuoted(block, i);
            // A quoted value may be followed by more words on the line; keep them out.
            while (i < n && block[i] !== '\n') i++;
        } else {
            j = i;
            while (j < n && block[j] !== '\n') j++;
            value = block.slice(i, j).trim();
            i = j;
        }
        out.push([key, value]);
    }
    return out;
}

const inputCount = (cls: string, knobs: [string, string][]): number => {
    const v = knobs.find(([k]) => k === 'inputs')?.[1];
    if (v !== undefined) {
        return v.split('+').reduce((s, p) => s + (Number.parseInt(p, 10) || 0), 0);
    }
    return ZERO_INPUT.has(cls) ? 0 : /^Merge2?$/.test(cls) ? 2 : 1;
};

interface Ctx {
    scope: NukeScope;
    stack: (number | null)[];
    vars: Map<string, number | null>;
}

export function parseNuke(text: string): NukeScript {
    const script: NukeScript = { version: '', root: [], scopes: [] };
    const main: NukeScope = { name: 'Main graph', nodes: [] };
    script.scopes.push(main);
    const ctxs: Ctx[] = [{ scope: main, stack: [], vars: new Map() }];
    const groupNames: string[] = [];
    let count = 0;
    let i = 0;
    const n = text.length;
    while (i < n) {
        while (i < n && /\s/.test(text[i])) i++;
        if (i >= n) break;
        if (text[i] === '#') {
            while (i < n && text[i] !== '\n') i++;
            continue;
        }
        let j = i;
        while (j < n && !/\s/.test(text[j]) && text[j] !== '{') j++;
        const word = text.slice(i, j);
        i = j;
        while (i < n && (text[i] === ' ' || text[i] === '\t')) i++;
        const ctx = ctxs[ctxs.length - 1];
        if (text[i] === '{') {
            let block: string;
            [block, i] = readBraced(text, i);
            if (word === 'Root') {
                script.root = readKnobs(block).filter(([k]) => !/^(addUserKnob|define_window_layout_xml)$/.test(k));
                continue;
            }
            if (word === 'define_window_layout_xml' || word === 'addUserKnob') continue;
            if (++count > MAX_NODES) throw new Error('Nuke: too many nodes');
            const knobs = readKnobs(block);
            const wanted = inputCount(word, knobs);
            const inputs: (number | null)[] = [];
            for (let k = 0; k < wanted; k++) inputs.push(ctx.stack.length > 0 ? ctx.stack.pop() ?? null : null);
            const id = ctx.scope.nodes.length;
            const name = knobs.find(([k]) => k === 'name')?.[1] || `${word}${id + 1}`;
            ctx.scope.nodes.push({
                id, cls: word, name, knobs: knobs.filter(([k]) => k !== 'name'), inputs,
                disabled: knobs.some(([k, v]) => k === 'disable' && v === 'true'),
            });
            ctx.stack.push(id);
            if (word === 'Group' || word === 'LiveGroup') {
                // Its inner graph follows, up to end_group.
                const inner: NukeScope = { name, nodes: [] };
                script.scopes.push(inner);
                groupNames.push(name);
                ctxs.push({ scope: inner, stack: [], vars: new Map() });
            }
        } else {
            let j2 = i;
            while (j2 < n && text[j2] !== '\n') j2++;
            const rest = text.slice(i, j2).trim();
            i = j2;
            if (word === 'version') script.version = rest;
            else if (word === 'push') {
                const v = rest.replace(/^\$/, '');
                ctx.stack.push(v === '0' ? null : ctx.vars.get(v) ?? null);
            } else if (word === 'set') {
                const m = /^(\S+)\s+\[stack 0\]/.exec(rest);
                if (m) ctx.vars.set(m[1], ctx.stack.length > 0 ? ctx.stack[ctx.stack.length - 1] : null);
            } else if (word === 'pop') ctx.stack.pop();
            else if (word === 'end_group' && ctxs.length > 1) {
                ctxs.pop();
                groupNames.pop();
            }
        }
    }
    if (script.scopes.length > 1) script.scopes = script.scopes.filter((s, k) => k === 0 || s.nodes.length > 0);
    return script;
}
