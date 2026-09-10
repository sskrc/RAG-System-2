// KiCad project files. There is no drawing to show, so the viewer summarises
// the parts an engineer actually looks up: design rules, net classes and the
// sheet list.
//
// `.kicad_pro` / `.kicad_prl` are JSON. KiCad 4 and 5 wrote a plain `.pro`
// instead, an INI file with the same information under different names; both
// end up as the same summary.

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

/** True for the KiCad 4/5 `.pro`, which is an INI file rather than JSON. */
export const looksLikeLegacyProject = (text: string): boolean =>
    /^\s*(update=|version=|last_client=|\[(general|eeschema|pcbnew|cvpcb)\])/m.test(text.slice(0, 2000))
    && !/^\s*\{/.test(text);

/** `key=value` lines grouped by their `[section]`. */
function readIni(text: string): Map<string, Map<string, string>> {
    const out = new Map<string, Map<string, string>>();
    let section = out.set('', new Map()).get('') as Map<string, string>;
    for (const line of text.split(/\r?\n/)) {
        const head = /^\[(.*)\]\s*$/.exec(line.trim());
        if (head) {
            section = new Map();
            out.set(head[1], section);
            continue;
        }
        const eq = line.indexOf('=');
        if (eq > 0) section.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim());
    }
    return out;
}

function parseLegacyProject(text: string): ProjectSummary {
    const ini = readIni(text);
    const top = ini.get('') ?? new Map();
    const pcb = ini.get('pcbnew') ?? new Map();

    const meta: Record<string, string> = {};
    const stamp = top.get('update')?.replace(/^"|"$/g, '');
    if (stamp) meta.update = stamp;
    if (top.get('last_client')) meta.last_client = top.get('last_client') as string;
    if (top.get('version')) meta.version = top.get('version') as string;

    const rules: Array<[string, string]> = [];
    const push = (label: string, key: string, unit = ' mm') => {
        const v = pcb.get(key);
        if (v !== undefined && v !== '' && v !== '0') rules.push([label, v + unit]);
    };
    push('board_thickness', 'BoardThickness');
    push('min_track_width', 'MinTrackWidth');
    push('min_via_diameter', 'MinViaDiameter');
    push('min_via_drill', 'MinViaDrill');
    push('min_hole_to_hole', 'MinHoleToHole');
    push('min_microvia_diameter', 'MinMicroViaDiameter');
    if (pcb.get('CopperLayerCount')) rules.push(['copper_layers', pcb.get('CopperLayerCount') as string]);

    const netClasses: ProjectNetClass[] = [];
    for (const [name, body] of ini) {
        if (!name.startsWith('pcbnew/Netclasses/')) continue;
        const f = (k: string) => {
            const v = parseFloat(body.get(k) ?? '');
            return Number.isFinite(v) ? v : undefined;
        };
        netClasses.push({
            name: body.get('Name') ?? name.slice('pcbnew/Netclasses/'.length),
            clearance: f('Clearance'), trackWidth: f('TrackWidth'),
            viaDiameter: f('ViaDiameter'), viaDrill: f('ViaDrill'),
            // The legacy file lists a class's nets in the netlist, not here.
            nets: 0,
        });
    }

    const raw: Record<string, Record<string, string>> = {};
    for (const [k, v] of ini) raw[k || '(top)'] = Object.fromEntries(v);
    return { meta, rules, netClasses, sheets: [], textVars: [], raw };
}

export function parseProject(text: string): ProjectSummary {
    if (looksLikeLegacyProject(text)) return parseLegacyProject(text);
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
