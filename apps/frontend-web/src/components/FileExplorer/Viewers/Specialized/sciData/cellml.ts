/**
 * CellML 1.0 / 1.1 / 2.0: components with their variables and equations,
 * units, and the connections between components (drawn as a graph).
 */
import { mathText } from './mathml';
import { DOT_HEAD, MAX_GRAPH_NODES, q } from './dot';
import { makeTable, SciError, type SciDoc, type SciTable, type SciView } from './model';
import { childrenNamed, parseXml } from '../chemDraw/xmlDoc';

const attr = (e: Element, name: string) => e.getAttribute(name) ?? '';

function unitDefinition(u: Element): string {
    return childrenNamed(u, 'unit').map(x => {
        const exp = attr(x, 'exponent'), prefix = attr(x, 'prefix'), mult = attr(x, 'multiplier');
        return `${prefix && prefix !== '0' ? `${prefix} ` : ''}${mult ? `${mult} ` : ''}${attr(x, 'units')}${exp && exp !== '1' ? `^${exp}` : ''}`;
    }).join(' · ');
}

export function parseCellml(text: string): SciDoc {
    const doc = parseXml(text);
    const root = doc.documentElement;
    if (root.localName !== 'model') throw new SciError('not a CellML file');
    const components = childrenNamed(root, 'component');
    const units = childrenNamed(root, 'units');
    const connections = childrenNamed(root, 'connection');
    const views: SciView[] = [];

    const variables: string[][] = [];
    const equations: string[][] = [];
    for (const c of components) {
        const name = attr(c, 'name');
        for (const v of childrenNamed(c, 'variable')) {
            variables.push([name, attr(v, 'name'), attr(v, 'units'), attr(v, 'initial_value'),
                [attr(v, 'interface'), attr(v, 'public_interface'), attr(v, 'private_interface')].filter(Boolean).join(' / ')]);
        }
        for (const m of childrenNamed(c, 'math')) {
            for (const eq of Array.from(m.children)) equations.push([name, mathText(eq)]);
        }
    }
    const tables = (list: [string, SciTable][]) => list.map(([, t]) => t);
    views.push({
        key: 'components', label: 'components',
        content: {
            tables: tables([['', makeTable('', ['@name', '@variables', '@equations'], components.map(c => [
                attr(c, 'name'), String(childrenNamed(c, 'variable').length),
                String(childrenNamed(c, 'math').reduce((n, m) => n + m.children.length, 0)),
            ]))]]),
        },
    });
    if (variables.length) views.push({ key: 'variables', label: 'variables', content: { tables: [makeTable('', ['@component', '@name', '@units', '@initialValue', '@interface'], variables)] } });
    if (equations.length) views.push({ key: 'equations', label: 'equations', content: { tables: [makeTable('', ['@component', '@equation'], equations)] } });
    if (units.length) views.push({ key: 'units', label: 'units', content: { tables: [makeTable('', ['@name', '@definition'], units.map(u => [attr(u, 'name'), unitDefinition(u)]))] } });
    if (connections.length) {
        // 1.x: <connection><map_components component_1 component_2/>...; 2.0 puts them on <connection>.
        const links = connections.map(c => {
            const mc = childrenNamed(c, 'map_components')[0];
            const a = attr(mc ?? c, 'component_1'), b = attr(mc ?? c, 'component_2');
            const maps = childrenNamed(c, 'map_variables').map(m => `${attr(m, 'variable_1')} ↔ ${attr(m, 'variable_2')}`);
            return { a, b, maps };
        });
        const tablesList = [makeTable('', ['@component1', '@component2', '@mappings'], links.map(l => [l.a, l.b, l.maps.join('; ')]))];
        let dot: string | undefined;
        if (components.length <= MAX_GRAPH_NODES) {
            const names = new Set(components.map(c => attr(c, 'name')));
            const lines = [`digraph cellml { ${DOT_HEAD} edge [dir=none];`];
            for (const n of names) lines.push(`${q(n)} [shape=box];`);
            for (const l of links) lines.push(`${q(l.a)} -> ${q(l.b)} [label=${q(String(l.maps.length))}];`);
            lines.push('}');
            dot = lines.join('\n');
        }
        views.push({ key: 'network', label: 'network', content: { tables: tablesList, dot } });
    }
    const meta: [string, string][] = [['components', String(components.length)], ['variables', String(variables.length)]];
    const ns = root.namespaceURI ?? '';
    const ver = /cellml\/(\d+\.\d+)/.exec(ns)?.[1];
    if (ver) meta.unshift(['version', ver]);
    return { format: 'cellml', title: attr(root, 'name'), meta, views, truncated: false };
}
