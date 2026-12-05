// XTCE (XML Telemetric and Command Exchange): the space systems, their parameters with the
// types they refer to, the packet containers and the commands, as tables.

import { IndustrialError, makeTable, type IndustrialDoc, type InfoRow, type Table } from './types';

const kids = (el: Element, tag: string): Element[] => Array.from(el.children).filter(c => c.localName === tag);
const first = (el: Element, tag: string): Element | undefined => kids(el, tag)[0];
const attr = (el: Element | undefined, name: string): string => el?.getAttribute(name) ?? '';

function describe(el: Element): string {
    const short = attr(el, 'shortDescription');
    if (short) return short;
    return (first(el, 'LongDescription')?.textContent ?? '').trim().replace(/\s+/g, ' ');
}

interface TypeInfo {
    kind: string;
    encoding: string;
    unit: string;
    extra: string;
}

function typeInfo(el: Element): TypeInfo {
    const kind = el.localName.replace(/(Parameter|Argument)Type$/, '');
    const enc = Array.from(el.children).find(c => c.localName.endsWith('DataEncoding'));
    const bits = attr(enc, 'sizeInBits') || attr(first(enc ?? el, 'SizeInBits')?.firstElementChild ?? undefined, 'fixedValue');
    const encoding = enc ? [enc.localName.replace('DataEncoding', ''), attr(enc, 'encoding'), bits ? `${bits} bit` : '', attr(enc, 'byteOrder')].filter(Boolean).join(' ') : '';
    const units = first(el, 'UnitSet');
    const unit = units ? Array.from(units.children).map(u => (u.textContent ?? '').trim()).filter(Boolean).join(', ') : '';
    const list = first(el, 'EnumerationList');
    const extra = list ? kids(list, 'Enumeration').slice(0, 6).map(e => `${attr(e, 'value')}=${attr(e, 'label')}`).join(', ') + (kids(list, 'Enumeration').length > 6 ? ', ...' : '') : '';
    return { kind, encoding, unit, extra };
}

export function parseXtce(text: string): IndustrialDoc {
    const doc = new DOMParser().parseFromString((text.charCodeAt(0) === 0xfeff ? text.slice(1) : text), 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new IndustrialError('FORMAT', 'not well-formed XML');
    const root = doc.documentElement;
    if (root.localName !== 'SpaceSystem') throw new IndustrialError('FORMAT', 'not an XTCE file');

    const systems: string[][] = [];
    const types: string[][] = [];
    const params: string[][] = [];
    const containers: string[][] = [];
    const commands: string[][] = [];
    const typeByName = new Map<string, TypeInfo>();

    const walk = (sys: Element, path: string) => {
        const name = attr(sys, 'name');
        const here = path ? `${path}/${name}` : name;
        systems.push([here, describe(sys), String(sys.getElementsByTagName('Parameter').length)]);
        const tm = first(sys, 'TelemetryMetaData');
        const cm = first(sys, 'CommandMetaData');
        const ptypes = tm ? first(tm, 'ParameterTypeSet') : undefined;
        for (const t of ptypes ? Array.from(ptypes.children) : []) {
            const info = typeInfo(t);
            typeByName.set(attr(t, 'name'), info);
            types.push([here, attr(t, 'name'), info.kind, info.encoding, info.unit, info.extra]);
        }
        const pset = tm ? first(tm, 'ParameterSet') : undefined;
        for (const p of pset ? kids(pset, 'Parameter') : []) {
            const ref = attr(p, 'parameterTypeRef');
            const info = typeByName.get(ref);
            params.push([here, attr(p, 'name'), ref, info?.kind ?? '', info?.unit ?? '', describe(p)]);
        }
        const cset = tm ? first(tm, 'ContainerSet') : undefined;
        for (const c of cset ? kids(cset, 'SequenceContainer') : []) {
            const entries = first(c, 'EntryList');
            const base = first(c, 'BaseContainer');
            const restriction = base ? Array.from(base.getElementsByTagName('Comparison')).map(x => `${attr(x, 'parameterRef')}${attr(x, 'comparisonOperator') === '!=' ? '!=' : '='}${attr(x, 'value')}`).join(' & ') : '';
            const list = entries ? Array.from(entries.children).map(e => attr(e, 'parameterRef') || attr(e, 'containerRef') || e.localName) : [];
            containers.push([here, attr(c, 'name'), attr(base, 'containerRef'), restriction, String(list.length), list.slice(0, 12).join(', ') + (list.length > 12 ? ', ...' : '')]);
        }
        const mcs = cm ? first(cm, 'MetaCommandSet') : undefined;
        for (const mc of mcs ? kids(mcs, 'MetaCommand') : []) {
            const args = first(mc, 'ArgumentList');
            commands.push([here, attr(mc, 'name'), attr(first(mc, 'BaseMetaCommand'), 'metaCommandRef'), args ? kids(args, 'Argument').map(a => attr(a, 'name')).join(', ') : '', describe(mc)]);
        }
        for (const sub of kids(sys, 'SpaceSystem')) walk(sub, here);
    };
    walk(root, '');

    const header = first(root, 'Header');
    const info: InfoRow[] = [['name', attr(root, 'name')], ['version', attr(header, 'version')], ['date', attr(header, 'date')], ['classification', attr(header, 'classification')],
        ['spaceSystems', String(systems.length)], ['parameters', String(params.length)], ['containers', String(containers.length)], ['commands', String(commands.length)]];
    const tables: Table[] = [
        makeTable('parameters', ['system', 'name', 'type', 'kind', 'unit', 'description'], params),
        makeTable('containers', ['system', 'name', 'base', 'restriction', 'entries', 'entryList'], containers),
        makeTable('parameterTypes', ['system', 'name', 'kind', 'encoding', 'unit', 'enumeration'], types),
        makeTable('commands', ['system', 'name', 'base', 'arguments', 'description'], commands),
        makeTable('spaceSystems', ['path', 'description', 'parameters'], systems),
    ].filter(t => t.total > 0);
    if (!tables.length) throw new IndustrialError('EMPTY');
    return { format: 'XTCE', title: 'XTCE', info: info.filter(r => r[1]), scenes: [], tables, text, notes: [] };
}
