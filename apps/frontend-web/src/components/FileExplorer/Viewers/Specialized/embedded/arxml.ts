/**
 * AUTOSAR ARXML: the named elements as a tree (packages, ECUs, frames, PDUs,
 * signals, data types, software components), plus tables of the PDUs and the
 * signals. Only the structure that names things is read, not the references.
 */

import { EmbeddedError } from './error';
import type { TreeNode } from './TreeView';

export interface ArxmlDoc {
    tree: TreeNode[];
    /** Element counts of the main kinds: [tag, count]. */
    counts: [string, number][];
    pdus: { name: string; kind: string; length: string; signals: number }[];
    signals: { name: string; length: string; pdu: string }[];
    frames: { name: string; length: string }[];
    version?: string;
}

const MAX_NODES = 30_000;
const COUNTED = [
    'AR-PACKAGE', 'ECU-INSTANCE', 'CAN-CLUSTER', 'CAN-FRAME', 'I-SIGNAL-I-PDU', 'NM-PDU', 'I-SIGNAL', 'SYSTEM-SIGNAL',
    'APPLICATION-SW-COMPONENT-TYPE', 'SENDER-RECEIVER-INTERFACE', 'IMPLEMENTATION-DATA-TYPE', 'COMPU-METHOD',
];

const kid = (el: Element, tag: string): Element | undefined => Array.from(el.children).find(c => c.tagName === tag);
const kidText = (el: Element, tag: string): string => kid(el, tag)?.textContent?.trim() ?? '';

export function parseArxml(bytes: Uint8Array): ArxmlDoc {
    const xml = new DOMParser().parseFromString(new TextDecoder().decode(bytes), 'application/xml');
    const root = xml.documentElement;
    if (xml.getElementsByTagName('parsererror').length > 0 || root.tagName !== 'AUTOSAR') throw new EmbeddedError('notArxml');
    let nodes = 0;
    // A node per element that has a SHORT-NAME; elements without one (wrappers) are looked through.
    const named = (el: Element, id: string): TreeNode[] => {
        const out: TreeNode[] = [];
        for (const c of Array.from(el.children)) {
            if (nodes > MAX_NODES) break;
            const name = kidText(c, 'SHORT-NAME');
            if (name) {
                nodes++;
                const node: TreeNode = { id: `${id}/${out.length}`, label: name, meta: c.tagName };
                node.children = named(c, node.id);
                if (!node.children.length) delete node.children;
                out.push(node);
            } else {
                out.push(...named(c, `${id}/${out.length}`));
            }
        }
        return out;
    };
    const tree = named(root, 'a');
    const counts = new Map<string, number>();
    const pdus: ArxmlDoc['pdus'] = [];
    const signals: ArxmlDoc['signals'] = [];
    const frames: ArxmlDoc['frames'] = [];
    const pduOfSignal = new Map<string, string>();
    for (const el of Array.from(xml.getElementsByTagName('*'))) {
        const tag = el.tagName;
        if (COUNTED.includes(tag)) counts.set(tag, (counts.get(tag) ?? 0) + 1);
        if (tag.endsWith('-PDU') && kid(el, 'SHORT-NAME')) {
            const mappings = el.getElementsByTagName('I-SIGNAL-TO-I-PDU-MAPPING');
            const name = kidText(el, 'SHORT-NAME');
            pdus.push({ name, kind: tag, length: kidText(el, 'LENGTH'), signals: mappings.length });
            for (const m of Array.from(mappings)) {
                const ref = kidText(m, 'I-SIGNAL-REF').split('/').pop();
                if (ref) pduOfSignal.set(ref, name);
            }
        } else if (tag === 'CAN-FRAME' && kid(el, 'SHORT-NAME')) {
            frames.push({ name: kidText(el, 'SHORT-NAME'), length: kidText(el, 'FRAME-LENGTH') });
        }
    }
    for (const el of Array.from(xml.getElementsByTagName('I-SIGNAL'))) {
        if (el.parentElement?.tagName === 'ELEMENTS' || kid(el, 'SHORT-NAME')) {
            const name = kidText(el, 'SHORT-NAME');
            if (name) signals.push({ name, length: kidText(el, 'LENGTH'), pdu: pduOfSignal.get(name) ?? '' });
        }
    }
    const schema = root.getAttribute('xsi:schemaLocation')?.match(/AUTOSAR_([\w-]+)\.xsd/)?.[1];
    return {
        tree, counts: COUNTED.filter(t => counts.has(t)).map(t => [t, counts.get(t) ?? 0]), pdus, signals, frames, version: schema,
    };
}
