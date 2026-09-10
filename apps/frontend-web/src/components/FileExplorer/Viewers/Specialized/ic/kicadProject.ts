// `.kicad_pro` / `.kicad_prl` are JSON project files. There is no drawing to
// show, so the viewer summarises the parts an engineer actually looks up:
// design rules, net classes and the sheet list.

export interface ProjectNetClass {
    name: string;
    clearance?: number;
    trackWidth?: number;
    viaDiameter?: number;
    viaDrill?: number;
    nets: number;
}

export interface ProjectSummary {
    meta: Record<string, string>;
    rules: Array<[string, string]>;
    netClasses: ProjectNetClass[];
    sheets: Array<{ name: string; file: string }>;
    textVars: Array<[string, string]>;
    /** Everything, for the raw JSON tab. */
    raw: unknown;
}

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const mm = (v: unknown): string | null => {
    const n = num(v);
    return n === undefined ? null : `${(+n).toFixed(3).replace(/\.?0+$/, '')} mm`;
};

export function parseProject(text: string): ProjectSummary {
    const raw = JSON.parse(text) as Record<string, unknown>;
    const meta: Record<string, string> = {};
    const m = raw.meta as Record<string, unknown> | undefined;
    if (m) {
        if (m.filename) meta.filename = String(m.filename);
        if (m.version !== undefined) meta.version = String(m.version);
    }

    const board = raw.board as Record<string, unknown> | undefined;
    const ds = board?.design_settings as Record<string, unknown> | undefined;
    const rules: Array<[string, string]> = [];
    const push = (label: string, v: string | null) => { if (v) rules.push([label, v]); };
    const r = ds?.rules as Record<string, unknown> | undefined;
    if (r) {
        push('min_clearance', mm(r.min_clearance));
        push('min_track_width', mm(r.min_track_width));
        push('min_via_diameter', mm(r.min_via_diameter));
        push('min_through_hole_diameter', mm(r.min_through_hole_diameter));
        push('min_hole_clearance', mm(r.min_hole_clearance));
        push('min_silk_clearance', mm(r.min_silk_clearance));
        push('min_text_height', mm(r.min_text_height));
    }
    const defaults = ds?.defaults as Record<string, unknown> | undefined;
    if (defaults) {
        push('board_outline_line_width', mm(defaults.board_outline_line_width));
        push('silk_line_width', mm(defaults.silk_line_width));
        push('silk_text_size_h', mm(defaults.silk_text_size_h));
    }
    const stack = ds?.stackup as Record<string, unknown> | undefined;
    if (stack) {
        push('board_thickness', mm(stack.board_thickness));
        if (typeof stack.copper_finish === 'string') rules.push(['copper_finish', stack.copper_finish]);
    }

    // Net classes moved from `net_settings` (KiCad 6) to the same place in 7/8/9.
    const ns = raw.net_settings as Record<string, unknown> | undefined;
    const netClasses: ProjectNetClass[] = [];
    const assign = (ns?.netclass_assignments ?? {}) as Record<string, string>;
    const counts = new Map<string, number>();
    for (const cls of Object.values(assign)) counts.set(cls, (counts.get(cls) || 0) + 1);
    const addClass = (c: Record<string, unknown>) => {
        const name = String(c.name ?? '');
        netClasses.push({
            name,
            clearance: num(c.clearance),
            trackWidth: num(c.track_width),
            viaDiameter: num(c.via_diameter),
            viaDrill: num(c.via_drill),
            nets: counts.get(name) || 0,
        });
    };
    if (ns?.classes && Array.isArray(ns.classes)) for (const c of ns.classes) addClass(c as Record<string, unknown>);
    if (ns?.default_netclass) addClass(ns.default_netclass as Record<string, unknown>);

    const sheets: Array<{ name: string; file: string }> = [];
    if (Array.isArray(raw.sheets)) {
        for (const s of raw.sheets) {
            // Written either as ["uuid", "name"] or as an object.
            if (Array.isArray(s)) sheets.push({ name: String(s[1] ?? ''), file: String(s[0] ?? '') });
            else if (s && typeof s === 'object') {
                const o = s as Record<string, unknown>;
                sheets.push({ name: String(o.name ?? ''), file: String(o.path ?? o.file ?? '') });
            }
        }
    }

    const textVars: Array<[string, string]> = [];
    const tv = raw.text_variables as Record<string, unknown> | undefined;
    if (tv) for (const [k, v] of Object.entries(tv)) textVars.push([k, String(v)]);

    return { meta, rules, netClasses, sheets, textVars, raw };
}
