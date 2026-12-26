/**
 * FMU (Functional Mock-up Unit): a zip whose `modelDescription.xml` names the
 * model, the FMI version, the variables (causality, variability, unit, start
 * value) and the interface types. The platforms are the folders of `binaries/`.
 * FMI 2.0 writes `<ScalarVariable><Real/></ScalarVariable>`; FMI 3.0 writes the
 * variable as `<Float64 …/>` itself.
 */

import { unzipSync } from 'fflate';
import { EmbeddedError } from './error';

export interface FmuVariable {
    name: string;
    type: string;
    causality: string;
    variability: string;
    unit: string;
    start: string;
    description: string;
}

export interface FmuDoc {
    /** Header rows: [key id, value]. */
    info: [string, string][];
    interfaces: { kind: string; identifier: string }[];
    platforms: string[];
    variables: FmuVariable[];
    /** Variables in the file, which may be more than `variables` holds. */
    total: number;
}

const MAX_VARIABLES = 20_000;
const FMI3_TYPES = new Set(['Float32', 'Float64', 'Int8', 'UInt8', 'Int16', 'UInt16', 'Int32', 'UInt32', 'Int64', 'UInt64', 'Boolean', 'String', 'Binary', 'Enumeration', 'Clock']);

export function parseFmu(bytes: Uint8Array, truncated: boolean): FmuDoc {
    // The zip's directory is at its end: a file cut short cannot be opened.
    if (truncated) throw new EmbeddedError('tooLarge');
    let xmlBytes: Uint8Array | undefined;
    const platforms = new Set<string>();
    try {
        const files = unzipSync(bytes, {
            filter: f => {
                const m = /^binaries\/([^/]+)\//.exec(f.name);
                if (m) platforms.add(m[1]);
                return f.name === 'modelDescription.xml';
            },
        });
        xmlBytes = files['modelDescription.xml'];
    } catch {
        throw new EmbeddedError('notFmu');
    }
    if (!xmlBytes) throw new EmbeddedError('noModelDescription');
    const xml = new DOMParser().parseFromString(new TextDecoder().decode(xmlBytes), 'application/xml');
    const root = xml.documentElement;
    if (xml.getElementsByTagName('parsererror').length > 0 || root.tagName !== 'fmiModelDescription') throw new EmbeddedError('notFmu');
    const a = (k: string) => root.getAttribute(k) ?? '';
    const info: [string, string][] = [];
    for (const [key, attr] of [
        ['modelName', 'modelName'], ['fmiVersion', 'fmiVersion'], ['guid', 'guid'], ['guid', 'instantiationToken'], ['description', 'description'],
        ['author', 'author'], ['version', 'version'], ['generationTool', 'generationTool'], ['generationDate', 'generationDateAndTime'],
    ] as const) {
        if (a(attr)) info.push([key, a(attr)]);
    }
    const exp = Array.from(root.children).find(c => c.tagName === 'DefaultExperiment');
    if (exp) {
        const parts = ['startTime', 'stopTime', 'tolerance', 'stepSize'].filter(k => exp.getAttribute(k)).map(k => `${k} ${exp.getAttribute(k)}`);
        if (parts.length) info.push(['defaultExperiment', parts.join(', ')]);
    }
    const interfaces = Array.from(root.children)
        .filter(c => ['ModelExchange', 'CoSimulation', 'ScheduledExecution'].includes(c.tagName))
        .map(c => ({ kind: c.tagName, identifier: c.getAttribute('modelIdentifier') ?? '' }));
    const variables: FmuVariable[] = [];
    const box = Array.from(root.children).find(c => c.tagName === 'ModelVariables');
    let total = 0;
    for (const el of box ? Array.from(box.children) : []) {
        total++;
        if (variables.length >= MAX_VARIABLES) continue;
        // FMI 2: the element is the variable and holds its type; FMI 3: the element is the type.
        const typed = el.tagName === 'ScalarVariable' ? el.firstElementChild : FMI3_TYPES.has(el.tagName) ? el : null;
        variables.push({
            name: el.getAttribute('name') ?? '',
            type: typed?.tagName ?? '',
            causality: el.getAttribute('causality') ?? '',
            variability: el.getAttribute('variability') ?? '',
            unit: typed?.getAttribute('unit') ?? '',
            start: typed?.getAttribute('start') ?? '',
            description: el.getAttribute('description') ?? '',
        });
    }
    return { info, interfaces, platforms: [...platforms].sort(), variables, total };
}
