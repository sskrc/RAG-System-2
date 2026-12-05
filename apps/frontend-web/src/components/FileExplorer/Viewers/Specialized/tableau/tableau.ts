// Tableau workbook (.twb is XML, .twbx is a zip holding a .twb and its data):
// the data sources, their fields (calculated ones with their formulas), the
// worksheets and the dashboards. Nothing is rendered; the workbook is listed.

import JSZip from 'jszip';

export interface TableauField {
    name: string;
    caption: string;
    datatype: string;
    role: string;
    type: string;
    formula?: string;
    hidden: boolean;
}

export interface TableauConnection {
    cls: string;
    /** Server, database, file name and the like, as written. */
    details: Array<[string, string]>;
}

export interface TableauDatasource {
    name: string;
    caption: string;
    isParameters: boolean;
    connections: TableauConnection[];
    fields: TableauField[];
}

export interface TableauSheet { name: string; datasources: string[]; rows: string; cols: string }
export interface TableauDashboard { name: string; sheets: string[] }

export interface TableauWorkbook {
    version: string;
    build: string;
    platform: string;
    datasources: TableauDatasource[];
    worksheets: TableauSheet[];
    dashboards: TableauDashboard[];
    /** The other files of a .twbx (extracts, images). */
    files: Array<{ name: string; size: number }>;
}

class TableauError extends Error {
    constructor(readonly code: string) { super(code); this.name = 'TableauError'; }
}

const MAX_XML_BYTES = 64 * 1024 * 1024;
const MAX_FIELDS = 5000;

const attr = (el: Element, name: string): string => el.getAttribute(name) ?? '';
const children = (el: Element, tag: string): Element[] => Array.from(el.children).filter(c => c.tagName === tag);
const stripBrackets = (s: string) => s.replace(/^\[|\]$/g, '');

function connectionOf(el: Element): TableauConnection {
    const details: Array<[string, string]> = [];
    for (const key of ['server', 'port', 'dbname', 'schema', 'filename', 'directory', 'username', 'warehouse', 'channel', 'service', 'authentication']) {
        const v = attr(el, key);
        if (v) details.push([key, v]);
    }
    return { cls: attr(el, 'class'), details };
}

function parseWorkbookXml(xml: string): TableauWorkbook {
    const doc = new DOMParser().parseFromString(xml, 'text/xml');
    if (doc.getElementsByTagName('parsererror').length > 0 || doc.documentElement.tagName !== 'workbook') throw new TableauError('notWorkbook');
    const root = doc.documentElement;
    const out: TableauWorkbook = {
        version: attr(root, 'version'),
        build: attr(root, 'source-build'),
        platform: attr(root, 'source-platform'),
        datasources: [], worksheets: [], dashboards: [], files: [],
    };
    const dsRoot = children(root, 'datasources')[0];
    for (const ds of dsRoot ? children(dsRoot, 'datasource') : []) {
        const connections: TableauConnection[] = [];
        for (const c of children(ds, 'connection')) {
            const named = children(c, 'named-connections')[0];
            if (named) {
                for (const nc of children(named, 'named-connection')) {
                    const inner = children(nc, 'connection')[0];
                    if (inner) {
                        const conn = connectionOf(inner);
                        const caption = attr(nc, 'caption');
                        if (caption) conn.details.unshift(['caption', caption]);
                        connections.push(conn);
                    }
                }
            } else {
                connections.push(connectionOf(c));
            }
        }
        const fields: TableauField[] = [];
        for (const col of children(ds, 'column')) {
            if (fields.length >= MAX_FIELDS) break;
            const calc = children(col, 'calculation')[0];
            const name = stripBrackets(attr(col, 'name'));
            fields.push({
                name,
                caption: attr(col, 'caption') || name,
                datatype: attr(col, 'datatype'),
                role: attr(col, 'role'),
                type: attr(col, 'type'),
                formula: calc ? attr(calc, 'formula') || undefined : undefined,
                hidden: attr(col, 'hidden') === 'true',
            });
        }
        const name = attr(ds, 'name');
        out.datasources.push({
            name, caption: attr(ds, 'caption') || name, isParameters: name === 'Parameters', connections, fields,
        });
    }
    const wsRoot = children(root, 'worksheets')[0];
    for (const ws of wsRoot ? children(wsRoot, 'worksheet') : []) {
        const view = children(children(ws, 'table')[0] ?? ws, 'view')[0];
        const dsList = view ? children(view, 'datasources')[0] : undefined;
        const text = (tag: string) => children(children(ws, 'table')[0] ?? ws, tag)[0]?.textContent?.trim() ?? '';
        out.worksheets.push({
            name: attr(ws, 'name'),
            datasources: dsList ? children(dsList, 'datasource').map(d => attr(d, 'caption') || attr(d, 'name')) : [],
            rows: text('rows'),
            cols: text('cols'),
        });
    }
    const dbRoot = children(root, 'dashboards')[0];
    for (const db of dbRoot ? children(dbRoot, 'dashboard') : []) {
        const sheets = new Set<string>();
        for (const z of Array.from(db.getElementsByTagName('zone'))) {
            const n = attr(z, 'name');
            if (n && out.worksheets.some(w => w.name === n)) sheets.add(n);
        }
        out.dashboards.push({ name: attr(db, 'name'), sheets: [...sheets] });
    }
    return out;
}

export async function parseTableau(bytes: Uint8Array, filename: string): Promise<TableauWorkbook> {
    const isZip = bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
    if (isZip || /\.twbx$/i.test(filename)) {
        if (!isZip) throw new TableauError('notWorkbook');
        const zip = await JSZip.loadAsync(bytes);
        const entries = Object.values(zip.files).filter(f => !f.dir);
        const twb = entries.find(f => /\.twb$/i.test(f.name) && !f.name.includes('/')) ?? entries.find(f => /\.twb$/i.test(f.name));
        if (!twb) throw new TableauError('noWorkbookInArchive');
        const size = (twb as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize;
        if (size && size > MAX_XML_BYTES) throw new TableauError('tooLarge');
        const wb = parseWorkbookXml(await twb.async('string'));
        wb.files = entries.filter(f => f !== twb).slice(0, 500).map(f => ({
            name: f.name,
            size: (f as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0,
        }));
        return wb;
    }
    if (bytes.length > MAX_XML_BYTES) throw new TableauError('tooLarge');
    return parseWorkbookXml(new TextDecoder('utf-8').decode(bytes));
}
