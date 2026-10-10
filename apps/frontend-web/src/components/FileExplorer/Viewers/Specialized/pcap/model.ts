// The dissector's output shapes and the small helpers every protocol module
// shares (kept apart from dissect.ts so appProto.ts can use them without an
// import cycle).

export interface Field {
    label: string;
    off: number;
    len: number;
    children?: Field[];
}

export interface Layer {
    /** Protocol key, the name the display filter uses (`eth`, `ip`, `tcp`, ...). */
    key: string;
    title: string;
    off: number;
    len: number;
    fields: Field[];
}

export type FieldValue = string | number;

export interface Conversation {
    /** Network-layer endpoints (IPv4 / IPv6 text). */
    a: string;
    b: string;
    l4?: 'tcp' | 'udp';
    pa?: number;
    pb?: number;
}

export interface Summary {
    src: string;
    dst: string;
    /** The Protocol column: the top-most protocol recognised. */
    proto: string;
    info: string;
    /** Protocol keys from the link layer up, e.g. ['eth', 'ip', 'tcp', 'tls']. */
    stack: string[];
    /** Values for the display filter, keyed by field name. */
    fields: Record<string, FieldValue[]>;
    conv?: Conversation;
    /** Colouring hints. */
    tcpFlags?: number;
    malformed?: boolean;
}

/**
 * Collects layers while dissecting; `null` in summary-only mode.
 *
 * Every range is clamped to the captured bytes here, once, rather than at
 * each call site: a snaplen-cut frame still gets its labels (read as zeros
 * past the end), but the hex view is never asked to highlight bytes that
 * are not there.
 */
export class TreeBuilder {
    layers: Layer[] = [];
    private cur: Layer | null = null;

    constructor(private size: number) {}

    private clamp<T extends { off: number; len: number }>(x: T): T {
        const off = Math.min(Math.max(0, x.off), this.size);
        x.len = Math.max(0, Math.min(x.len, this.size - off));
        x.off = off;
        return x;
    }

    private clampAll(fs: Field[] | undefined) {
        if (!fs) return;
        for (const f of fs) { this.clamp(f); this.clampAll(f.children); }
    }

    layer(key: string, title: string, off: number, len: number): Layer {
        const l = this.clamp<Layer>({ key, title, off, len, fields: [] });
        this.layers.push(l);
        this.cur = l;
        return l;
    }

    add(label: string, off: number, len: number, children?: Field[]): Field {
        const f = this.clamp<Field>({ label, off, len, children });
        this.clampAll(children);
        this.cur?.fields.push(f);
        return f;
    }
}

export interface Ctx {
    d: Uint8Array;
    tree: TreeBuilder | null;
    s: Summary;
    /** IP-in-IP headers entered so far in this frame. */
    tunnels?: number;
}

export const pushField = (s: Summary, name: string, v: FieldValue) => {
    const list = s.fields[name];
    if (list) list.push(v); else s.fields[name] = [v];
};

/** Record that protocol `key` is present and make it the Protocol column. */
export const markProto = (c: Ctx, key: string, label: string) => {
    c.s.stack.push(key);
    c.s.proto = label;
    c.s.fields[key] ??= [];
};

export function emptySummary(): Summary {
    return { src: '', dst: '', proto: '', info: '', stack: [], fields: {} };
}

