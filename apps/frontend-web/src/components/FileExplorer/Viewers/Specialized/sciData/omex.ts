/**
 * COMBINE archive (OMEX): a zip with a `manifest.xml` listing its files. The
 * manifest is shown, and the SBML / CellML / SED-ML files it names are read
 * and shown as views of their own, labelled with their path.
 */
import { makeTable, SciError, type SciDoc, type SciView } from './model';
import { parseSbml } from './sbml';
import { parseCellml } from './cellml';
import { parseSedml } from './sedml';
import { descendantsNamed, parseXml } from '../chemDraw/xmlDoc';

const MAX_FILE = 16 * 1024 * 1024;
const MAX_CHILDREN = 8;

type Kind = 'sbml' | 'cellml' | 'sedml';

const kindOf = (format: string, location: string): Kind | null => {
    const s = `${format} ${location}`.toLowerCase();
    if (/sed-?ml/.test(s)) return 'sedml';
    if (/cellml/.test(s)) return 'cellml';
    if (/sbml/.test(s)) return 'sbml';
    return null;
};

const clean = (p: string) => p.replace(/^\.?\//, '');

export async function parseOmex(bytes: Uint8Array): Promise<SciDoc> {
    const { unzipSync, strFromU8 } = await import('fflate');
    let manifestText: string | null = null;
    const names: string[] = [];
    try {
        const first = unzipSync(bytes, {
            filter: f => { names.push(f.name); return clean(f.name) === 'manifest.xml' && f.originalSize <= MAX_FILE; },
        });
        const key = Object.keys(first).find(k => clean(k) === 'manifest.xml');
        if (key) manifestText = strFromU8(first[key]);
    } catch {
        throw new SciError('not a zip archive');
    }
    if (manifestText === null) throw new SciError('no manifest.xml');
    const contents = descendantsNamed(parseXml(manifestText), 'content').map(c => ({
        location: c.getAttribute('location') ?? '',
        format: c.getAttribute('format') ?? '',
        master: c.getAttribute('master') === 'true',
    })).filter(c => c.location !== '.' && c.location !== '');
    const views: SciView[] = [{
        key: 'manifest', label: 'manifest',
        content: { tables: [makeTable('', ['@location', '@format', '@master'], contents.map(c => [c.location, c.format.replace(/^.*\//, ''), c.master ? '★' : '']))] },
    }];

    const wanted = contents.map(c => ({ ...c, kind: kindOf(c.format, c.location) }))
        .filter((c): c is typeof c & { kind: Kind } => c.kind !== null && names.some(n => clean(n) === clean(c.location)))
        .slice(0, MAX_CHILDREN);
    const files = wanted.length === 0 ? {} : unzipSync(bytes, {
        filter: f => wanted.some(w => clean(w.location) === clean(f.name)) && f.originalSize <= MAX_FILE,
    });
    for (const w of wanted) {
        const key = Object.keys(files).find(k => clean(k) === clean(w.location));
        if (!key) continue;
        try {
            const text = strFromU8(files[key]);
            const child = w.kind === 'sbml' ? parseSbml(text) : w.kind === 'cellml' ? parseCellml(text) : parseSedml(text);
            for (const v of child.views) views.push({ ...v, key: `${w.location}\u0000${v.key}`, prefix: clean(w.location) });
        } catch {
            // A member that does not parse is left out; the manifest still lists it.
        }
    }
    return {
        format: 'omex', title: '',
        meta: [['files', String(names.length)], ['contents', String(contents.length)]],
        views, truncated: false,
    };
}
