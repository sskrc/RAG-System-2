/**
 * What the HDF5 formats that sit on the container say about themselves: a few facts, the datasets worth
 * opening first, and the tables (AnnData's cells and genes, Loom's attributes, a NetCDF-4 file's variables,
 * a MAT v7.3 file's variables). Everything is read lazily and bounded; a field that is missing or
 * unreadable is left out.
 */
import { attrValue, datasetOf, entityAt, readSmall, showValue, toNumbers, typeLabel, type H5Source } from './h5io';
import { readFrame, readSparseCorner } from './dataframe';
import { TABLE_ROWS, type TableRead } from './h5read';
import type { Group } from 'h5wasm';

export type Hdf5Flavor = 'nwb' | 'snirf' | 'h5ad' | 'loom' | 'fast5' | 'netcdf4' | 'cgns' | 'mat73' | 'ims' | 'eeglab' | 'generic';

export interface Fact { key: string; value: string }
export interface Link { label: string; path: string }
export interface TableSpec { id: string; label: string; read: () => TableRead }
export interface Insight { facts: Fact[]; links: Link[]; tables: TableSpec[] }

const has = (src: H5Source, path: string) => {
    try { return entityAt(src, path) !== null; } catch { return false; }
};
const keys = (src: H5Source, path: string): string[] => {
    try {
        const g = entityAt(src, path);
        return g && (g as { type?: string }).type === 'Group' ? (g as Group).keys() : [];
    } catch { return []; }
};
const join = (a: string, b: string) => (a === '/' ? `/${b}` : `${a}/${b}`);

/** An HDF5 string (a scalar, a one-element array or an array of characters) as text. */
const textOf = (v: unknown): string | undefined => {
    if (typeof v === 'string') return v;
    if (Array.isArray(v) && v.length && typeof v[0] === 'string') return v.length === 1 ? v[0] : v.join('');
    if ((v instanceof Uint8Array || v instanceof Uint16Array) && v.length) return String.fromCharCode(...v).replace(/\0+$/, '');
    return undefined;
};

const numberAt = (src: H5Source, path: string): number | undefined => {
    const a = toNumbers(readSmall(src, path));
    return a.length ? a[0] : undefined;
};

/** The format, from the file name and, for the generic extensions, from the layout. */
export function flavorOf(filename: string, src: H5Source): Hdf5Flavor {
    const ext = /\.([^./\\]+)$/.exec(filename)?.[1]?.toLowerCase() ?? '';
    const byExt: Record<string, Hdf5Flavor> = { nwb: 'nwb', snirf: 'snirf', h5ad: 'h5ad', loom: 'loom', fast5: 'fast5', nc: 'netcdf4', nc4: 'netcdf4', cgns: 'cgns', mat: 'mat73', ims: 'ims', set: 'eeglab' };
    if (byExt[ext]) return byExt[ext];
    if (has(src, '/obs') && has(src, '/X')) return 'h5ad';
    if (has(src, '/matrix') && has(src, '/row_attrs')) return 'loom';
    if (has(src, '/nirs')) return 'snirf';
    if (has(src, '/DataSetInfo') && has(src, '/DataSet')) return 'ims';
    if (attrValue(src, '/', 'nwb_version') !== undefined) return 'nwb';
    if (keys(src, '/').some((k) => k.startsWith('read_'))) return 'fast5';
    if (has(src, '/CGNSLibraryVersion')) return 'cgns';
    return 'generic';
}

const fact = (key: string, v: unknown): Fact[] => {
    const s = textOf(v) ?? (v === undefined || v === null ? '' : showValue(v));
    return s ? [{ key, value: s.length > 200 ? `${s.slice(0, 200)}…` : s }] : [];
};

const dims = (src: H5Source, path: string): string => {
    const ds = datasetOf(src, path);
    return ds?.shape ? ds.shape.join(' × ') : '';
};

function nwb(src: H5Source): Insight {
    const facts = [
        ...fact('nwb_version', attrValue(src, '/', 'nwb_version')),
        ...fact('session_description', readSmall(src, '/session_description')),
        ...fact('identifier', readSmall(src, '/identifier')),
        ...fact('session_start_time', readSmall(src, '/session_start_time')),
    ];
    const links: Link[] = [];
    // time series: a group with a `data` dataset, under acquisition, processing and stimulus
    const walk = (path: string, depth: number) => {
        if (links.length >= 40 || depth > 3) return;
        for (const name of keys(src, path)) {
            const p = join(path, name);
            if (has(src, join(p, 'data')) && datasetOf(src, join(p, 'data'))) {
                links.push({ label: `${p}  [${dims(src, join(p, 'data'))}]`, path: join(p, 'data') });
            } else if ((entityAt(src, p) as { type?: string } | null)?.type === 'Group') walk(p, depth + 1);
        }
    };
    for (const root of ['/acquisition', '/processing', '/stimulus/presentation', '/analysis']) walk(root, 0);
    return { facts, links, tables: [] };
}

function snirf(src: H5Source): Insight {
    const nirs = keys(src, '/nirs');
    const blocks = nirs.filter((k) => /^data\d*$/.test(k));
    const links: Link[] = [];
    for (const b of blocks) links.push({ label: `/nirs/${b}/dataTimeSeries  [${dims(src, `/nirs/${b}/dataTimeSeries`)}]`, path: `/nirs/${b}/dataTimeSeries` });
    for (const k of nirs.filter((x) => x.startsWith('aux')).slice(0, 8)) links.push({ label: `/nirs/${k}/dataTimeSeries  [${dims(src, `/nirs/${k}/dataTimeSeries`)}]`, path: `/nirs/${k}/dataTimeSeries` });
    const lists = blocks.length ? keys(src, `/nirs/${blocks[0]}`).filter((k) => k.startsWith('measurementList')).length : 0;
    const facts = [
        ...fact('formatVersion', readSmall(src, '/formatVersion')),
        ...fact('SubjectID', readSmall(src, '/nirs/metaDataTags/SubjectID')),
        ...fact('MeasurementDate', readSmall(src, '/nirs/metaDataTags/MeasurementDate')),
        ...fact('LengthUnit', readSmall(src, '/nirs/metaDataTags/LengthUnit')),
        ...fact('data blocks', blocks.length || undefined),
        ...fact('measurementList', lists || undefined),
    ];
    return { facts, links, tables: [] };
}

function h5ad(src: H5Source): Insight {
    const xShape = attrValue(src, '/X', 'shape') ?? attrValue(src, '/X', 'h5sparse_shape');
    const x = datasetOf(src, '/X');
    const shape = x?.shape ?? (xShape ? Array.from(toNumbers(xShape)) : null);
    const facts = [
        ...fact('cells × genes', shape ? shape.join(' × ') : undefined),
        ...fact('X', x ? 'dense' : String(attrValue(src, '/X', 'encoding-type') ?? attrValue(src, '/X', 'h5sparse_format') ?? '')),
        ...fact('layers', keys(src, '/layers').join(', ') || undefined),
        ...fact('obsm', keys(src, '/obsm').join(', ') || undefined),
        ...fact('uns', keys(src, '/uns').slice(0, 12).join(', ') || undefined),
    ];
    const names = (group: string): string[] | null => {
        const idx = String(attrValue(src, group, '_index') ?? '_index');
        const ds = datasetOf(src, join(group, idx)) ?? datasetOf(src, join(group, '_index'));
        if (!ds) return null;
        try { const v = ds.slice([[0, TABLE_ROWS]]); return Array.isArray(v) ? v.map(String) : null; } catch { return null; }
    };
    const tables: TableSpec[] = [
        { id: 'obs', label: 'obs', read: () => readFrame(src, '/obs') },
        { id: 'var', label: 'var', read: () => readFrame(src, '/var') },
    ];
    if (!x) {
        tables.push({ id: 'X', label: 'X', read: () => {
            const t = readSparseCorner(src, '/X', names('/obs'), names('/var'));
            if (!t) throw new Error('layout');
            return t;
        } });
    }
    return { facts, links: x ? [{ label: `/X  [${dims(src, '/X')}]`, path: '/X' }] : [], tables };
}

function loom(src: H5Source): Insight {
    const spec = textOf(attrValue(src, '/', 'LOOM_SPEC_VERSION')) ?? textOf(readSmall(src, '/attrs/LOOM_SPEC_VERSION'));
    const facts = [
        ...fact('LOOM_SPEC_VERSION', spec),
        ...fact('genes × cells', dims(src, '/matrix') || undefined),
        ...fact('layers', keys(src, '/layers').join(', ') || undefined),
    ];
    return {
        facts,
        links: [{ label: `/matrix  [${dims(src, '/matrix')}]`, path: '/matrix' }],
        tables: [
            { id: 'row_attrs', label: 'row_attrs', read: () => readFrame(src, '/row_attrs') },
            { id: 'col_attrs', label: 'col_attrs', read: () => readFrame(src, '/col_attrs') },
        ],
    };
}

function fast5(src: H5Source): Insight {
    const root = keys(src, '/');
    const reads = root.filter((k) => k.startsWith('read_'));
    const links: Link[] = [];
    const single = keys(src, '/Raw/Reads');
    for (const r of reads.slice(0, 30)) links.push({ label: `/${r}/Raw/Signal  [${dims(src, `/${r}/Raw/Signal`)}]`, path: `/${r}/Raw/Signal` });
    for (const r of single.slice(0, 30)) links.push({ label: `/Raw/Reads/${r}/Signal  [${dims(src, `/Raw/Reads/${r}/Signal`)}]`, path: `/Raw/Reads/${r}/Signal` });
    const first = reads[0] ? `/${reads[0]}/channel_id` : '/UniqueGlobalKey/channel_id';
    const facts = [
        ...fact('file_version', attrValue(src, '/', 'file_version')),
        ...fact('reads', reads.length || single.length || undefined),
        ...fact('sampling_rate', attrValue(src, first, 'sampling_rate')),
        ...fact('digitisation', attrValue(src, first, 'digitisation')),
        ...fact('range', attrValue(src, first, 'range')),
        ...fact('offset', attrValue(src, first, 'offset')),
    ];
    return { facts, links, tables: [] };
}

function netcdf4(src: H5Source): Insight {
    const root = keys(src, '/');
    const isDimension = (p: string) => String(attrValue(src, p, 'NAME') ?? '').startsWith('This is a netCDF dimension');
    const vars = root.filter((k) => datasetOf(src, join('/', k)) && !isDimension(join('/', k)));
    const dimensions = root.filter((k) => datasetOf(src, join('/', k)) && isDimension(join('/', k)));
    const globals = ['title', 'institution', 'source', 'Conventions', 'history', 'references', 'comment'];
    const facts = [
        ...globals.flatMap((g) => fact(g, attrValue(src, '/', g))),
        ...fact('dimensions', dimensions.map((d) => `${d}[${dims(src, join('/', d))}]`).join(', ') || undefined),
        ...fact('variables', vars.length || undefined),
    ];
    const tables: TableSpec[] = [{
        id: 'variables',
        label: 'variables',
        read: () => ({
            columns: ['name', 'shape', 'type', 'units', 'long_name'],
            rows: vars.slice(0, TABLE_ROWS).map((v) => {
                const p = join('/', v);
                const ds = datasetOf(src, p);
                return [v, dims(src, p), ds ? typeLabel(ds.metadata) : '', textOf(attrValue(src, p, 'units')) ?? '', textOf(attrValue(src, p, 'long_name')) ?? ''];
            }),
            total: vars.length,
            cut: vars.length > TABLE_ROWS,
        }),
    }];
    return { facts, links: [], tables };
}

function cgns(src: H5Source): Insight {
    const label = (p: string) => textOf(attrValue(src, p, 'label')) ?? '';
    const root = keys(src, '/');
    const bases = root.filter((k) => label(join('/', k)) === 'CGNSBase_t');
    const facts: Fact[] = [...fact('CGNSLibraryVersion', readSmall(src, '/CGNSLibraryVersion/ data'))];
    const links: Link[] = [];
    for (const b of bases.slice(0, 4)) {
        const bp = join('/', b);
        const zones = keys(src, bp).filter((z) => label(join(bp, z)) === 'Zone_t');
        facts.push(...fact(`Base ${b}`, `${zones.length} zone(s)`));
        for (const z of zones.slice(0, 3)) {
            const gc = join(join(bp, z), 'GridCoordinates');
            for (const c of keys(src, gc).slice(0, 3)) {
                const p = join(join(gc, c), ' data');
                if (datasetOf(src, p)) links.push({ label: `${z}/${c}  [${dims(src, p)}]`, path: p });
            }
        }
    }
    return { facts, links, tables: [] };
}

function mat73(src: H5Source, head: Uint8Array | null): Insight {
    const header = head && head.length > 116 ? new TextDecoder('latin1').decode(head.subarray(0, 116)).replace(/[\0\s]+$/, '') : '';
    const names = keys(src, '/').filter((k) => !k.startsWith('#'));
    return {
        facts: fact('header', header || undefined).concat(fact('variables', names.length)),
        links: [],
        tables: [{
            id: 'variables',
            label: 'variables',
            read: () => ({
                columns: ['name', 'MATLAB_class', 'shape'],
                rows: names.slice(0, TABLE_ROWS).map((n) => {
                    const p = join('/', n);
                    // MATLAB writes column-major: the HDF5 shape is the MATLAB size reversed
                    const shape = datasetOf(src, p)?.shape;
                    return [n, textOf(attrValue(src, p, 'MATLAB_class')) ?? '', shape ? [...shape].reverse().join(' × ') : ''];
                }),
                total: names.length,
                cut: names.length > TABLE_ROWS,
            }),
        }],
    };
}

function ims(src: H5Source): Insight {
    const levels = keys(src, '/DataSet').filter((k) => k.startsWith('ResolutionLevel'));
    const l0 = '/DataSet/ResolutionLevel 0';
    const times = keys(src, l0).filter((k) => k.startsWith('TimePoint'));
    const channels = keys(src, `${l0}/TimePoint 0`).filter((k) => k.startsWith('Channel'));
    const info = (key: string) => textOf(attrValue(src, '/DataSetInfo/Image', key));
    const facts = [
        ...fact('X × Y × Z', [info('X'), info('Y'), info('Z')].every(Boolean) ? `${info('X')} × ${info('Y')} × ${info('Z')}` : undefined),
        ...fact('Unit', info('Unit')),
        ...fact('ResolutionLevels', levels.length || undefined),
        ...fact('TimePoints', times.length || undefined),
        ...fact('Channels', channels.length || undefined),
    ];
    const links = channels.slice(0, 8).map((c) => ({ label: `${l0}/TimePoint 0/${c}/Data  [${dims(src, `${l0}/TimePoint 0/${c}/Data`)}]`, path: `${l0}/TimePoint 0/${c}/Data` }));
    return { facts, links, tables: [] };
}

function eeglab(src: H5Source): Insight {
    // saved with `-struct EEG` the fields are at the root; saved as a variable they are under /EEG
    const base = has(src, '/EEG/srate') || has(src, '/EEG/data') ? '/EEG' : '';
    const facts = ['nbchan', 'pnts', 'trials', 'srate', 'xmin', 'xmax'].flatMap((k) => fact(k, numberAt(src, `${base}/${k}`)));
    const data = datasetOf(src, `${base}/data`);
    return { facts, links: data ? [{ label: `${base}/data  [${dims(src, `${base}/data`)}]`, path: `${base}/data` }] : [], tables: [] };
}

export function insightOf(flavor: Hdf5Flavor, src: H5Source, head: Uint8Array | null): Insight {
    try {
        switch (flavor) {
            case 'nwb': return nwb(src);
            case 'snirf': return snirf(src);
            case 'h5ad': return h5ad(src);
            case 'loom': return loom(src);
            case 'fast5': return fast5(src);
            case 'netcdf4': return netcdf4(src);
            case 'cgns': return cgns(src);
            case 'mat73': return mat73(src, head);
            case 'ims': return ims(src);
            case 'eeglab': return eeglab(src);
            default: return { facts: [], links: [], tables: [] };
        }
    } catch {
        return { facts: [], links: [], tables: [] };
    }
}
