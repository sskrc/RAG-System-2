import * as vega from 'vega';
import { compile } from 'vega-lite';
import type { TopLevelSpec } from 'vega-lite';
import { expressionInterpreter } from 'vega-interpreter';
import { inlineDelimitedData } from './vegaCsv';
import { DataEngineError } from './tableSource';

/**
 * Vega and Vega-Lite specs drawn to SVG markup, with nothing that runs a string as code and nothing that
 * reaches out.
 *
 * - Vega builds its expressions with `Function(...)`; the page's policy refuses that. `vega-interpreter`
 *   evaluates the parsed expression tree instead (`parse(..., {ast: true})` and the `expr` option).
 * - d3-dsv's CSV/TSV converter also uses `new Function`, so inline CSV/TSV (`values` text with `format: csv`
 *   or `tsv`, or a `data:` URL) is parsed by `vegaCsv.ts` and handed to Vega as rows.
 * - The loader refuses every URL: a spec's `data.url` or image URL never goes to the network. They are
 *   collected and shown as a note.
 */

export type VegaDialect = 'vega' | 'vega-lite';

export interface VegaResult {
    dialect: VegaDialect;
    /** SVG markup (sanitize before it goes in the page). */
    markup: string;
    /** Data URLs the spec asked for and the viewer did not fetch. */
    blockedUrls: string[];
}

const LITE_KEYS = ['mark', 'encoding', 'layer', 'concat', 'hconcat', 'vconcat', 'facet', 'repeat'];

function dialectOf(spec: Record<string, unknown>, filename: string): VegaDialect {
    const schema = typeof spec.$schema === 'string' ? spec.$schema : '';
    if (/\/schema\/vega-lite\//.test(schema)) return 'vega-lite';
    if (/\/schema\/vega\//.test(schema)) return 'vega';
    const lower = filename.toLowerCase();
    if (/\.(vl|vegalite)(\.json)?$/.test(lower)) return 'vega-lite';
    if (/\.(vg|vega)(\.json)?$/.test(lower)) return 'vega';
    return LITE_KEYS.some((k) => k in spec) ? 'vega-lite' : 'vega';
}

/** Every `url` under a `data` key (Vega-Lite: an object; Vega: a list of sources), anywhere in the spec. */
function dataUrls(node: unknown, found: Set<string>, underData = false, depth = 0): void {
    if (depth > 40 || node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
        for (const item of node) dataUrls(item, found, underData, depth + 1);
        return;
    }
    const record = node as Record<string, unknown>;
    if (underData && typeof record.url === 'string') found.add(record.url);
    for (const [key, value] of Object.entries(record)) dataUrls(value, found, key === 'data', depth + 1);
}

function refuse(uri: unknown): Promise<never> {
    return Promise.reject(new Error(`blocked: ${String(uri)}`));
}

/** A loader that answers nothing but `data:` images, which need no request. */
const offlineLoader = {
    options: {},
    fileAccess: false,
    sanitize: (uri: string) => (/^data:image\//i.test(uri) ? Promise.resolve({ href: uri }) : refuse(uri)),
    load: (uri: string) => refuse(uri),
    http: (uri: string) => refuse(uri),
    file: (uri: string) => refuse(uri),
} as unknown as vega.Loader;

const DENIED_CODE = /code generation|unsafe-eval|content security policy/i;

export async function renderVegaSpec(text: string, filename: string): Promise<VegaResult> {
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        throw new DataEngineError('notVega');
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new DataEngineError('notVega');
    const spec = parsed as Record<string, unknown>;
    const dialect = dialectOf(spec, filename);
    const blocked = new Set<string>();
    inlineDelimitedData(spec);
    dataUrls(spec, blocked);

    let view: vega.View | null = null;
    try {
        const vegaSpec = dialect === 'vega-lite' ? compile(spec as unknown as TopLevelSpec).spec : (spec as unknown as vega.Spec);
        const runtime = vega.parse(vegaSpec, undefined, { ast: true });
        view = new vega.View(runtime, { expr: expressionInterpreter, renderer: 'none', loader: offlineLoader, logLevel: vega.None });
        await view.runAsync();
        const markup = await view.toSVG();
        return { dialect, markup, blockedUrls: [...blocked] };
    } catch (e) {
        if (e instanceof EvalError || (e instanceof Error && DENIED_CODE.test(e.message))) throw new DataEngineError('noCsv');
        throw e;
    } finally {
        view?.finalize();
    }
}
