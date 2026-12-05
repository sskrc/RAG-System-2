// XML reading shared by the XML-based document formats.

const DOCTYPE = /<!DOCTYPE[^>[]*(?:\[([\s\S]*?)\])?\s*>/i;
const XML_ENTITIES = new Set(['amp', 'lt', 'gt', 'quot', 'apos']);
const HTML_ENTITIES: Record<string, string> = { nbsp: '\u00a0', copy: '©', reg: '®', trade: '™', mdash: '—', ndash: '–', hellip: '…', laquo: '«', raquo: '»', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', bull: '•', middot: '·', deg: '°', times: '×', euro: '€' };
const escapeXml = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;');

/**
 * The text without its DOCTYPE. Entities the internal subset declares are
 * written out, the common HTML ones are too, and any other is dropped: the
 * parser then never expands an entity itself, so a document cannot ask it to.
 */
function withoutDoctype(source: string): string {
    const m = DOCTYPE.exec(source);
    if (!m) return source.replace(/&(\w+);/g, (all, n: string) => (XML_ENTITIES.has(n) ? all : escapeXml(HTML_ENTITIES[n] ?? '')));
    const declared = new Map<string, string>();
    for (const e of (m[1] ?? '').matchAll(/<!ENTITY\s+(\w+)\s+(?:"([^"]*)"|'([^']*)')\s*>/g)) declared.set(e[1], e[2] ?? e[3] ?? '');
    const rest = source.slice(0, m.index) + source.slice(m.index + m[0].length);
    return rest.replace(/&(\w+);/g, (all, n: string) => (XML_ENTITIES.has(n) ? all : escapeXml(declared.get(n) ?? HTML_ENTITIES[n] ?? '')));
}

export function parseXml(source: string): Document {
    const doc = new DOMParser().parseFromString(withoutDoctype(source), 'text/xml');
    if (doc.getElementsByTagName('parsererror').length > 0 || !doc.documentElement) throw new Error('format');
    return doc;
}

export const kids = (el: Element): Element[] => Array.from(el.children);

export const kidsNamed = (el: Element, name: string): Element[] => kids(el).filter((c) => c.localName === name);

export const firstKid = (el: Element, name: string): Element | undefined => kids(el).find((c) => c.localName === name);

/** All descendants with this local name, in document order. */
export const descendants = (el: Element, name: string): Element[] =>
    Array.from(el.getElementsByTagNameNS('*', name));

export const textOf = (el: Element | null | undefined): string => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
