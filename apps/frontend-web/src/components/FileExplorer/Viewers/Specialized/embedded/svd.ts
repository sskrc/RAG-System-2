/**
 * CMSIS-SVD: the register map of a microcontroller (peripherals, registers,
 * bit fields) as XML. Arrays (`dim`), clusters and `derivedFrom` are resolved
 * so that every peripheral lists its registers with absolute offsets.
 * https://arm-software.github.io/CMSIS_5/SVD/html/index.html
 */

import { hex0x } from './format';
import { EmbeddedError } from './error';
import type { TreeNode } from './TreeView';

export interface SvdField {
    name: string;
    lsb: number;
    width: number;
    access?: string;
    desc?: string;
}

export interface SvdRegister {
    name: string;
    /** From the peripheral's base address. */
    offset: number;
    size: number;
    reset?: number;
    access?: string;
    desc?: string;
    fields: SvdField[];
}

export interface SvdInterrupt {
    name: string;
    value: number;
}

export interface SvdPeripheral {
    name: string;
    base: number;
    desc?: string;
    group?: string;
    registers: SvdRegister[];
    interrupts: SvdInterrupt[];
}

export interface SvdDoc {
    name: string;
    description?: string;
    version?: string;
    cpu?: string;
    width?: number;
    peripherals: SvdPeripheral[];
}

/** What a tree node of the register map stands for. */
export type SvdSelection =
    | { kind: 'device' }
    | { kind: 'peripheral'; peripheral: SvdPeripheral }
    | { kind: 'register'; peripheral: SvdPeripheral; register: SvdRegister }
    | { kind: 'field'; peripheral: SvdPeripheral; register: SvdRegister; field: SvdField };

const MAX_DIM = 128;
const MAX_REGISTERS = 200_000;

interface Defaults {
    size: number;
    access?: string;
    reset?: number;
}

const kid = (el: Element, tag: string): Element | undefined => Array.from(el.children).find(c => c.tagName === tag);
const kids = (el: Element, tag: string): Element[] => Array.from(el.children).filter(c => c.tagName === tag);
const text = (el: Element, tag: string): string | undefined => {
    const v = kid(el, tag)?.textContent?.trim();
    return v ? v.replace(/\s+/g, ' ') : undefined;
};

/** `0x40`, `#0101` (binary), `64`; NaN becomes undefined. */
function svdNumber(s: string | undefined): number | undefined {
    if (!s) return undefined;
    const v = s.trim();
    let n: number;
    if (/^0x/i.test(v)) n = parseInt(v.slice(2), 16);
    else if (v[0] === '#') n = parseInt(v.slice(1), 2);
    else n = parseInt(v, 10);
    return Number.isNaN(n) ? undefined : n;
}

/** The names and offsets an element with a `dim` stands for: [name, index offset]. */
function dimNames(el: Element, name: string): { name: string; step: number }[] {
    const dim = svdNumber(text(el, 'dim'));
    if (!dim || dim < 1) return [{ name, step: 0 }];
    const inc = svdNumber(text(el, 'dimIncrement')) ?? 0;
    const raw = text(el, 'dimIndex');
    let labels: string[] = [];
    if (raw) {
        const range = /^(\d+)-(\d+)$/.exec(raw);
        if (range) for (let i = Number(range[1]); i <= Number(range[2]); i++) labels.push(String(i));
        else labels = raw.split(',').map(s => s.trim());
    }
    const out: { name: string; step: number }[] = [];
    for (let i = 0; i < Math.min(dim, MAX_DIM); i++) {
        const label = labels[i] ?? String(i);
        out.push({ name: name.includes('%s') ? name.replace('%s', label).replace('[]', label) : `${name}${label}`, step: i * inc });
    }
    return out;
}

function parseFields(reg: Element): SvdField[] {
    const out: SvdField[] = [];
    const box = kid(reg, 'fields');
    if (!box) return out;
    for (const f of kids(box, 'field')) {
        const name = text(f, 'name');
        if (!name) continue;
        let lsb = svdNumber(text(f, 'bitOffset'));
        let width = svdNumber(text(f, 'bitWidth'));
        const range = text(f, 'bitRange');
        const r = range ? /\[(\d+):(\d+)\]/.exec(range) : null;
        if (r) { lsb = Number(r[2]); width = Number(r[1]) - Number(r[2]) + 1; }
        if (lsb === undefined && text(f, 'lsb') !== undefined) {
            lsb = svdNumber(text(f, 'lsb'));
            const msb = svdNumber(text(f, 'msb'));
            if (lsb !== undefined && msb !== undefined) width = msb - lsb + 1;
        }
        if (lsb === undefined) continue;
        for (const d of dimNames(f, name)) {
            out.push({ name: d.name, lsb: lsb + (d.step ? d.step : 0), width: width ?? 1, access: text(f, 'access'), desc: text(f, 'description') });
        }
    }
    return out.sort((a, b) => a.lsb - b.lsb);
}

function parseRegisters(container: Element, base: number, def: Defaults, out: SvdRegister[], prefix: string, budget: { n: number }) {
    for (const el of Array.from(container.children)) {
        if (budget.n > MAX_REGISTERS) return;
        const size = svdNumber(text(el, 'size')) ?? def.size;
        const access = text(el, 'access') ?? def.access;
        const reset = svdNumber(text(el, 'resetValue')) ?? def.reset;
        const name = text(el, 'name');
        const offset = svdNumber(text(el, 'addressOffset')) ?? 0;
        if (!name) continue;
        if (el.tagName === 'register') {
            const fields = parseFields(el);
            const derived = el.getAttribute('derivedFrom');
            const source = derived ? out.find(r => r.name === derived.split('.').pop()) : undefined;
            for (const d of dimNames(el, name)) {
                budget.n++;
                out.push({
                    name: prefix + d.name, offset: base + offset + d.step, size, reset, access,
                    desc: text(el, 'description'), fields: fields.length ? fields : source?.fields ?? [],
                });
            }
        } else if (el.tagName === 'cluster') {
            for (const d of dimNames(el, name)) {
                parseRegisters(el, base + offset + d.step, { size, access, reset }, out, `${prefix}${d.name}.`, budget);
            }
        }
    }
}

function parsePeripheral(el: Element, def: Defaults, budget: { n: number }): SvdPeripheral | null {
    const name = text(el, 'name');
    if (!name) return null;
    const size = svdNumber(text(el, 'size')) ?? def.size;
    const registers: SvdRegister[] = [];
    const box = kid(el, 'registers');
    if (box) parseRegisters(box, 0, { size, access: text(el, 'access') ?? def.access, reset: svdNumber(text(el, 'resetValue')) ?? def.reset }, registers, '', budget);
    registers.sort((a, b) => a.offset - b.offset);
    return {
        name, base: svdNumber(text(el, 'baseAddress')) ?? 0, desc: text(el, 'description'), group: text(el, 'groupName'),
        registers,
        interrupts: kids(el, 'interrupt').flatMap(i => {
            const n = text(i, 'name');
            const v = svdNumber(text(i, 'value'));
            return n && v !== undefined ? [{ name: n, value: v }] : [];
        }),
    };
}

export function parseSvd(bytes: Uint8Array): SvdDoc {
    const xml = new DOMParser().parseFromString(new TextDecoder().decode(bytes), 'application/xml');
    const dev = xml.documentElement;
    if (xml.getElementsByTagName('parsererror').length > 0 || dev.tagName !== 'device') throw new EmbeddedError('notSvd');
    const def: Defaults = { size: svdNumber(text(dev, 'size')) ?? 32, access: text(dev, 'access'), reset: svdNumber(text(dev, 'resetValue')) };
    const budget = { n: 0 };
    const byName = new Map<string, SvdPeripheral>();
    const peripherals: SvdPeripheral[] = [];
    const pending: { p: SvdPeripheral; from: string }[] = [];
    const list = kid(dev, 'peripherals');
    for (const el of list ? kids(list, 'peripheral') : []) {
        for (const d of dimNames(el, text(el, 'name') ?? '')) {
            const p = parsePeripheral(el, def, budget);
            if (!p || !d.name) continue;
            p.name = d.name;
            p.base += d.step;
            const from = el.getAttribute('derivedFrom');
            if (from && p.registers.length === 0) pending.push({ p, from });
            byName.set(p.name, p);
            peripherals.push(p);
        }
    }
    // A derived peripheral takes its source's registers (the source may itself be derived).
    for (let pass = 0; pass < 4 && pending.length; pass++) {
        for (let i = pending.length - 1; i >= 0; i--) {
            const src = byName.get(pending[i].from);
            if (src && src.registers.length) {
                pending[i].p.registers = src.registers;
                pending.splice(i, 1);
            }
        }
    }
    const cpu = kid(dev, 'cpu');
    return {
        name: text(dev, 'name') ?? '', description: text(dev, 'description'), version: text(dev, 'version'),
        cpu: cpu ? [text(cpu, 'name'), text(cpu, 'revision')].filter(Boolean).join(' ') : undefined,
        width: svdNumber(text(dev, 'width')), peripherals,
    };
}

/** The register map as a tree: peripherals, their registers, the registers' fields. */
export function svdTree(doc: SvdDoc): TreeNode<SvdSelection>[] {
    return doc.peripherals.map((p, i) => ({
        id: `p${i}`, label: p.name, meta: hex0x(p.base, 8), data: { kind: 'peripheral', peripheral: p },
        children: p.registers.map((r, j) => ({
            id: `p${i}r${j}`, label: r.name, meta: `+${hex0x(r.offset, 2)}`, data: { kind: 'register', peripheral: p, register: r },
            children: r.fields.map((f, k) => ({
                id: `p${i}r${j}f${k}`, label: f.name, meta: f.width > 1 ? `[${f.lsb + f.width - 1}:${f.lsb}]` : `[${f.lsb}]`,
                data: { kind: 'field', peripheral: p, register: r, field: f },
            })),
        })),
    }));
}
