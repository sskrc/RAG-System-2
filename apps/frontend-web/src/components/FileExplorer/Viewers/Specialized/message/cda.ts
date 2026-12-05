import { FormatError } from '../secureData/doc';

// HL7 CDA (.cda, a ClinicalDocument in XML): the header's patient and author
// and each section's title and body as plain text. The XML is parsed to a DOM
// that is never attached to the page.

export interface CdaDocument {
    summary: [string, string][];
    sections: { title: string; text: string }[];
}

const BLOCKS = new Set(['paragraph', 'item', 'tr', 'br', 'list', 'table', 'caption', 'thead', 'tbody']);

const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();

const flatten = (node: Node, out: string[]): void => {
    if (node.nodeType === 3) { out.push(squash(node.textContent ?? '') ? (node.textContent ?? '').replace(/\s+/g, ' ') : ' '); return; }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    const tag = el.localName;
    if (tag === 'item') out.push('- ');
    if (tag === 'td' || tag === 'th') out.push(' | ');
    el.childNodes.forEach((c) => flatten(c, out));
    if (BLOCKS.has(tag)) out.push('\n');
};

const nameOf = (el: Element | null): string => {
    if (!el) return '';
    const parts = [...el.getElementsByTagNameNS('*', 'given'), ...el.getElementsByTagNameNS('*', 'family')].map((x) => squash(x.textContent ?? ''));
    return parts.filter(Boolean).join(' ') || squash(el.textContent ?? '');
};

const first = (root: Element, ...path: string[]): Element | null => {
    let cur: Element | null = root;
    for (const p of path) {
        cur = cur ? ([...cur.children].find((c) => c.localName === p) ?? null) : null;
    }
    return cur;
};

const ymd = (v: string | null | undefined): string => {
    const m = /^(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?/.exec(v ?? '');
    if (!m) return v ?? '';
    return [m[1], m[2], m[3]].filter(Boolean).join('-') + (m[4] ? ` ${m[4]}:${m[5] ?? '00'}${m[6] ? `:${m[6]}` : ''}` : '');
};

export const parseCda = (text: string): CdaDocument => {
    const dom = new DOMParser().parseFromString(text, 'application/xml');
    const root = dom.documentElement;
    if (!root || root.localName !== 'ClinicalDocument') throw new FormatError('cda');
    const summary: [string, string][] = [];
    const title = squash(first(root, 'title')?.textContent ?? '');
    if (title) summary.push(['title', title]);
    const eff = first(root, 'effectiveTime')?.getAttribute('value');
    if (eff) summary.push(['effectiveTime', ymd(eff)]);
    const code = first(root, 'code');
    if (code) summary.push(['documentType', code.getAttribute('displayName') ?? code.getAttribute('code') ?? '']);
    const patient = first(root, 'recordTarget', 'patientRole', 'patient');
    if (patient) {
        summary.push(['patient', nameOf(first(patient, 'name'))]);
        const birth = first(patient, 'birthTime')?.getAttribute('value');
        if (birth) summary.push(['birthTime', ymd(birth)]);
        const sex = first(patient, 'administrativeGenderCode')?.getAttribute('code');
        if (sex) summary.push(['sex', sex]);
    }
    const author = first(root, 'author', 'assignedAuthor', 'assignedPerson', 'name');
    if (author) summary.push(['author', nameOf(author)]);
    const custodian = first(root, 'custodian', 'assignedCustodian', 'representedCustodianOrganization', 'name');
    if (custodian) summary.push(['custodian', squash(custodian.textContent ?? '')]);
    const sections: { title: string; text: string }[] = [];
    for (const s of dom.getElementsByTagNameNS('*', 'section')) {
        const t = squash(first(s, 'title')?.textContent ?? '');
        const body = first(s, 'text');
        const out: string[] = [];
        if (body) flatten(body, out);
        sections.push({ title: t, text: out.join('').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim() });
    }
    return { summary: summary.filter(([, v]) => v !== ''), sections };
};
