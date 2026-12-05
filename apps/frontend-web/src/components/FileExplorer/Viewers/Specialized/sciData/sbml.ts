/**
 * SBML (Systems Biology Markup Language): the model's compartments, species,
 * parameters, reactions, rules, events, functions and units as tables, and
 * the reaction network (species → reaction → species, modifiers dashed) as
 * a Graphviz graph.
 */
import { mathText } from './mathml';
import { GRAPH } from './palette';
import { DOT_HEAD, MAX_GRAPH_NODES, q } from './dot';
import { makeTable, SciError, type SciContent, type SciDoc, type SciTable, type SciView } from './model';
import { childrenNamed, descendantsNamed, parseXml } from '../chemDraw/xmlDoc';

const attr = (e: Element, name: string) => e.getAttribute(name) ?? '';
const listOf = (parent: Element, list: string, item: string): Element[] =>
    childrenNamed(parent, list).flatMap(l => childrenNamed(l, item));
const mathOf = (e: Element): string => mathText(childrenNamed(e, 'math')[0]);

/** "2 A + B" from a list of speciesReference elements. */
function side(refs: Element[]): string {
    return refs.map(r => {
        const n = attr(r, 'stoichiometry');
        return `${n && n !== '1' ? `${n} ` : ''}${attr(r, 'species')}`;
    }).join(' + ');
}

function unitText(u: Element): string {
    return childrenNamed(u, 'listOfUnits').flatMap(l => childrenNamed(l, 'unit')).map(x => {
        const exp = attr(x, 'exponent');
        const scale = attr(x, 'scale');
        const mult = attr(x, 'multiplier');
        return `${scale && scale !== '0' ? `10^${scale} ` : ''}${mult && mult !== '1' ? `${mult} ` : ''}${attr(x, 'kind')}${exp && exp !== '1' ? `^${exp}` : ''}`;
    }).join(' · ');
}

function network(species: Element[], reactions: Element[]): SciContent['dot'] | null {
    if (reactions.length === 0 || species.length + reactions.length > MAX_GRAPH_NODES) return null;
    const index = new Map(species.map((s, i) => [attr(s, 'id'), i]));
    const lines: string[] = [`digraph sbml { ${DOT_HEAD}`];
    species.forEach((s, i) => {
        const boundary = attr(s, 'boundaryCondition') === 'true';
        lines.push(`s${i} [label=${q(attr(s, 'name') || attr(s, 'id'))}, shape=ellipse${boundary ? ', style=dashed' : ''}];`);
    });
    reactions.forEach((r, j) => {
        lines.push(`r${j} [label=${q(attr(r, 'name') || attr(r, 'id'))}, shape=box, style=filled, fillcolor="${GRAPH.reactionFill}", fontcolor="${GRAPH.reactionText}", fontsize=9];`);
        const dir = attr(r, 'reversible') === 'false' ? '' : ', dir=both';
        for (const ref of listOf(r, 'listOfReactants', 'speciesReference')) {
            const i = index.get(attr(ref, 'species'));
            if (i !== undefined) lines.push(`s${i} -> r${j} [arrowhead=none${attr(ref, 'stoichiometry') && attr(ref, 'stoichiometry') !== '1' ? `, label=${q(attr(ref, 'stoichiometry'))}` : ''}];`);
        }
        for (const ref of listOf(r, 'listOfProducts', 'speciesReference')) {
            const i = index.get(attr(ref, 'species'));
            if (i !== undefined) lines.push(`r${j} -> s${i} [${dir ? 'dir=both, arrowtail=none' : ''}${attr(ref, 'stoichiometry') && attr(ref, 'stoichiometry') !== '1' ? `${dir ? ', ' : ''}label=${q(attr(ref, 'stoichiometry'))}` : ''}];`);
        }
        for (const ref of listOf(r, 'listOfModifiers', 'modifierSpeciesReference')) {
            const i = index.get(attr(ref, 'species'));
            if (i !== undefined) lines.push(`s${i} -> r${j} [style=dashed, arrowhead=odot];`);
        }
    });
    lines.push('}');
    return lines.join('\n');
}

export function parseSbml(text: string): SciDoc {
    const doc = parseXml(text);
    const root = doc.documentElement;
    if (root.localName !== 'sbml') throw new SciError('not an SBML file');
    const model = childrenNamed(root, 'model')[0];
    if (!model) throw new SciError('no model');

    const compartments = listOf(model, 'listOfCompartments', 'compartment');
    const species = listOf(model, 'listOfSpecies', 'species');
    const parameters = listOf(model, 'listOfParameters', 'parameter');
    const reactions = listOf(model, 'listOfReactions', 'reaction');
    const rules = childrenNamed(model, 'listOfRules').flatMap(l => Array.from(l.children));
    const events = listOf(model, 'listOfEvents', 'event');
    const functions = listOf(model, 'listOfFunctionDefinitions', 'functionDefinition');
    const unitDefs = listOf(model, 'listOfUnitDefinitions', 'unitDefinition');

    const views: SciView[] = [];
    const add = (key: string, tables: SciTable[], dot?: string) => {
        if (tables.length > 0 || dot) views.push({ key, label: key, content: { tables, dot } });
    };
    add('compartments', compartments.length ? [makeTable('', ['@id', '@name', '@dimension', '@size', '@units', '@constant'],
        compartments.map(c => [attr(c, 'id'), attr(c, 'name'), attr(c, 'spatialDimensions'), attr(c, 'size'), attr(c, 'units'), attr(c, 'constant')]))] : []);
    add('species', species.length ? [makeTable('', ['@id', '@name', '@compartment', '@initialAmount', '@initialConcentration', '@boundary', '@constant'],
        species.map(s => [attr(s, 'id'), attr(s, 'name'), attr(s, 'compartment'), attr(s, 'initialAmount'), attr(s, 'initialConcentration'), attr(s, 'boundaryCondition'), attr(s, 'constant')]))] : []);
    add('parameters', parameters.length ? [makeTable('', ['@id', '@name', '@value', '@units', '@constant'],
        parameters.map(p => [attr(p, 'id'), attr(p, 'name'), attr(p, 'value'), attr(p, 'units'), attr(p, 'constant')]))] : []);
    add('reactions', reactions.length ? [makeTable('', ['@id', '@name', '@reversible', '@reactants', '@products', '@modifiers', '@kineticLaw'],
        reactions.map(r => [
            attr(r, 'id'), attr(r, 'name'), attr(r, 'reversible'),
            side(listOf(r, 'listOfReactants', 'speciesReference')),
            side(listOf(r, 'listOfProducts', 'speciesReference')),
            listOf(r, 'listOfModifiers', 'modifierSpeciesReference').map(m => attr(m, 'species')).join(', '),
            mathOf(childrenNamed(r, 'kineticLaw')[0] ?? r),
        ]))] : []);
    const other: SciTable[] = [];
    if (rules.length) other.push(makeTable('@rules', ['@type', '@variable', '@math'], rules.map(r => [r.localName.replace(/Rule$/, ''), attr(r, 'variable'), mathOf(r)])));
    if (events.length) {
        other.push(makeTable('@events', ['@id', '@name', '@trigger', '@assignments'], events.map(e => [
            attr(e, 'id'), attr(e, 'name'),
            mathText(childrenNamed(childrenNamed(e, 'trigger')[0] ?? e, 'math')[0]),
            childrenNamed(e, 'listOfEventAssignments').flatMap(l => childrenNamed(l, 'eventAssignment'))
                .map(a => `${attr(a, 'variable')} = ${mathOf(a)}`).join('; '),
        ])));
    }
    if (functions.length) other.push(makeTable('@functions', ['@id', '@name', '@math'], functions.map(f => [attr(f, 'id'), attr(f, 'name'), mathOf(f)])));
    if (unitDefs.length) other.push(makeTable('@unitDefinitions', ['@id', '@name', '@definition'], unitDefs.map(u => [attr(u, 'id'), attr(u, 'name'), unitText(u)])));
    add('other', other);
    const dot = network(species, reactions);
    if (dot) views.push({ key: 'network', label: 'network', content: { tables: [], dot } });
    else if (reactions.length > 0) {
        views.push({ key: 'network', label: 'network', content: { tables: [], note: { key: 'graphTooLarge', values: { max: MAX_GRAPH_NODES } } } });
    }
    if (views.length === 0) throw new SciError('empty model');
    const level = attr(root, 'level'), version = attr(root, 'version');
    const meta: [string, string][] = [];
    if (attr(model, 'id')) meta.push(['id', attr(model, 'id')]);
    if (level) meta.push(['level', `${level}.${version}`]);
    meta.push(['species', String(species.length)], ['reactions', String(reactions.length)], ['parameters', String(parameters.length)]);
    const notes = descendantsNamed(model, 'notes')[0];
    if (notes?.textContent?.trim()) meta.push(['notes', notes.textContent.trim().replace(/\s+/g, ' ').slice(0, 300)]);
    return { format: 'sbml', title: attr(model, 'name') || attr(model, 'id'), meta, views, truncated: false };
}
