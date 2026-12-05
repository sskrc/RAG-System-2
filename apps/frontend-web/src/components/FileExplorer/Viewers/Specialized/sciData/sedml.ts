/**
 * SED-ML (Simulation Experiment Description Markup Language): the models,
 * simulations, tasks, data generators and outputs an experiment names.
 */
import { mathText } from './mathml';
import { makeTable, SciError, type SciDoc, type SciView } from './model';
import { childrenNamed, parseXml } from '../chemDraw/xmlDoc';

const attr = (e: Element, name: string) => e.getAttribute(name) ?? '';
const items = (parent: Element, list: string): Element[] => childrenNamed(parent, list).flatMap(l => Array.from(l.children));

export function parseSedml(text: string): SciDoc {
    const doc = parseXml(text);
    const root = doc.documentElement;
    if (root.localName !== 'sedML') throw new SciError('not a SED-ML file');
    const models = items(root, 'listOfModels');
    const sims = items(root, 'listOfSimulations');
    const tasks = items(root, 'listOfTasks');
    const gens = items(root, 'listOfDataGenerators');
    const outputs = items(root, 'listOfOutputs');
    const views: SciView[] = [];
    const add = (key: string, head: string[], rows: string[][]) => {
        if (rows.length) views.push({ key, label: key, content: { tables: [makeTable('', head, rows)] } });
    };
    add('models', ['@id', '@name', '@language', '@source'], models.map(m => [attr(m, 'id'), attr(m, 'name'), attr(m, 'language'), attr(m, 'source')]));
    add('simulations', ['@id', '@type', '@initialTime', '@outputStart', '@outputEnd', '@points', '@algorithm'], sims.map(s => [
        attr(s, 'id'), s.localName, attr(s, 'initialTime'), attr(s, 'outputStartTime'), attr(s, 'outputEndTime'),
        attr(s, 'numberOfPoints') || attr(s, 'numberOfSteps'),
        attr(childrenNamed(s, 'algorithm')[0] ?? s, 'kisaoID'),
    ]));
    add('tasks', ['@id', '@type', '@model', '@simulation'], tasks.map(t => [
        attr(t, 'id'), t.localName, attr(t, 'modelReference'), attr(t, 'simulationReference'),
    ]));
    add('dataGenerators', ['@id', '@name', '@math', '@variables'], gens.map(g => [
        attr(g, 'id'), attr(g, 'name'), mathText(childrenNamed(g, 'math')[0]),
        items(g, 'listOfVariables').map(v => `${attr(v, 'id')}${attr(v, 'target') ? ` = ${attr(v, 'target')}` : attr(v, 'symbol') ? ` = ${attr(v, 'symbol')}` : ''}`).join('; '),
    ]));
    add('outputs', ['@id', '@type', '@contents'], outputs.map(o => [
        attr(o, 'id'), o.localName,
        [...items(o, 'listOfCurves').map(c => `${attr(c, 'xDataReference')} → ${attr(c, 'yDataReference')}`),
            ...items(o, 'listOfDatasets').map(d => `${attr(d, 'label') || attr(d, 'id')} ← ${attr(d, 'dataReference')}`)].join('; '),
    ]));
    if (views.length === 0) throw new SciError('empty experiment');
    const meta: [string, string][] = [];
    if (attr(root, 'level')) meta.push(['level', `${attr(root, 'level')}.${attr(root, 'version')}`]);
    meta.push(['models', String(models.length)], ['simulations', String(sims.length)], ['tasks', String(tasks.length)]);
    return { format: 'sedml', title: '', meta, views, truncated: false };
}
