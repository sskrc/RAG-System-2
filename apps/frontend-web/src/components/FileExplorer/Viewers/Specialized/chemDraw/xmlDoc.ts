/** XML parsing shared by the drawing formats: the DOM, minus the namespace noise. */

export function parseXml(text: string): Document {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    const err = doc.getElementsByTagName('parsererror')[0];
    if (err || !doc.documentElement) throw new Error((err?.textContent ?? 'XML').trim().split('\n')[0].slice(0, 160));
    return doc;
}

/** Child elements by local name (any namespace). */
export function childrenNamed(el: Element, name: string): Element[] {
    return Array.from(el.children).filter(c => c.localName === name);
}

/** Descendants by local name, in document order. */
export function descendantsNamed(el: Element | Document, name: string): Element[] {
    return Array.from(el.getElementsByTagNameNS('*', name));
}

export function hasAncestor(el: Element, name: string): boolean {
    for (let p = el.parentElement; p; p = p.parentElement) if (p.localName === name) return true;
    return false;
}

export const numAttr = (el: Element, name: string): number => Number.parseFloat(el.getAttribute(name) ?? '');
