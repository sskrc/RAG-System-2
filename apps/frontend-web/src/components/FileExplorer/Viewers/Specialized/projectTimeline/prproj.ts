import { gunzipSync, strFromU8 } from 'fflate';
import { MAX_CLIPS, dominantKind, emptyModel, newTrack, num, type ClipKind, type ProjectModel, type Timeline, type TimelineTrack } from './model';
import { child, find, kids, parseXml, textOf, type XmlNode } from './xml';

// Adobe Premiere Pro project: gzip XML in which objects point at each other
// with ObjectID / ObjectRef / ObjectURef instead of nesting. Sequence ->
// track groups -> tracks -> track items -> sub clips is followed as far as the
// references go; what cannot be followed is reported as a structure summary.
// Premiere counts time in ticks, 254016000000 to the second.

const TICKS_PER_SECOND = 254016000000;

function inflateProject(bytes: Uint8Array): string {
    const isGzip = bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
    return strFromU8(isGzip ? gunzipSync(bytes) : bytes);
}

const nameOfNode = (n: XmlNode | undefined): string => {
    if (!n) return '';
    return textOf(child(n, 'Name')) || textOf(find(n, 'Name')[0]) || '';
};

export function parsePrproj(bytes: Uint8Array): ProjectModel {
    const xml = inflateProject(bytes);
    const root = parseXml(xml);
    const model = emptyModel('Adobe Premiere Pro project', xml);
    const byId = new Map<string, XmlNode>();
    const byUid = new Map<string, XmlNode>();
    const counts = new Map<string, number>();
    const index = (n: XmlNode, depth: number) => {
        for (const c of n.children) {
            if (depth === 0) counts.set(c.name, (counts.get(c.name) ?? 0) + 1);
            if (c.attrs.ObjectID) byId.set(c.attrs.ObjectID, c);
            if (c.attrs.ObjectUID) byUid.set(c.attrs.ObjectUID, c);
            index(c, depth + 1);
        }
    };
    index(root, 0);
    model.meta.push(['Version', root.attrs.Version ?? ''], ['Objects', String(byId.size + byUid.size)]);

    const media: string[] = [];
    for (const m of find(root, 'Media')) {
        const p = textOf(child(m, 'ActualMediaFilePath')) || textOf(child(m, 'FilePath'));
        if (p) media.push(p);
    }
    model.media = [...new Set(media)];

    let count = 0;
    const clipsOfTrack = (track: XmlNode, kind: ClipKind, index: number): TimelineTrack => {
        const tr = newTrack(nameOfNode(track) || `${kind === 'audio' ? 'A' : 'V'}${index + 1}`, kind);
        const items = find(child(track, 'ClipTrack') ?? track, 'TrackItem').filter((x) => x.attrs.ObjectRef);
        for (const ref of items) {
            const item = byId.get(ref.attrs.ObjectRef);
            if (!item) continue;
            const cti = child(item, 'ClipTrackItem') ?? item;
            const ti = find(cti, 'TrackItem').find((x) => child(x, 'Start')) ?? cti;
            const start = num(textOf(child(ti, 'Start'))) / TICKS_PER_SECOND;
            const end = num(textOf(child(ti, 'End'))) / TICKS_PER_SECOND;
            const sub = byId.get(child(cti, 'SubClip')?.attrs.ObjectRef ?? '');
            const clipName = nameOfNode(sub) || nameOfNode(item) || item.name;
            const details: [string, string][] = [['Object', item.name], ['Start / end', `${start.toFixed(3)} s / ${end.toFixed(3)} s`]];
            const isTransition = /Transition/.test(item.name);
            if (count++ < MAX_CLIPS) tr.clips.push({ start, length: Math.max(0, end - start), name: clipName, kind: isTransition ? 'transition' : kind, details });
        }
        tr.clips.sort((a, b) => a.start - b.start);
        tr.kind = dominantKind(tr.clips, kind);
        return tr;
    };
    const trackOf = (ref: XmlNode, index: number): TimelineTrack | null => {
        const t = (ref.attrs.ObjectURef ? byUid.get(ref.attrs.ObjectURef) : undefined) ?? byId.get(ref.attrs.ObjectRef ?? '');
        if (!t) return null;
        return clipsOfTrack(t, /Audio/.test(t.name) ? 'audio' : 'video', index);
    };

    for (const seq of find(root, 'Sequence').filter((s) => s.attrs.ObjectUID || s.attrs.ObjectID)) {
        const tracks: TimelineTrack[] = [];
        for (const group of find(seq, 'Second').filter((x) => x.attrs.ObjectRef)) {
            const g = byId.get(group.attrs.ObjectRef);
            if (!g) continue;
            for (const t of find(g, 'Track').filter((x) => x.attrs.ObjectURef || x.attrs.ObjectRef)) {
                const tr = trackOf(t, num(t.attrs.Index));
                if (tr) tracks.push(tr);
            }
        }
        if (tracks.length === 0) continue;
        const tl: Timeline = { name: nameOfNode(seq) || `Sequence ${model.timelines.length + 1}`, tracks, markers: [], offset: 0, meta: [] };
        model.timelines.push(tl);
    }
    if (model.timelines.length === 0) {
        // No readable sequence graph: gather every track on its own.
        const tracks: TimelineTrack[] = [];
        for (const n of byUid.values()) {
            if (/^(Video|Audio)ClipTrack$/.test(n.name)) tracks.push(clipsOfTrack(n, n.name.startsWith('Audio') ? 'audio' : 'video', tracks.length));
        }
        const withClips = tracks.filter((t) => t.clips.length > 0);
        if (withClips.length) model.timelines.push({ name: 'Tracks', tracks: withClips, markers: [], offset: 0, meta: [] });
        else model.warnings.push('The sequence structure could not be followed: media and an object summary are listed instead');
    }
    model.tables.push({
        title: 'Objects',
        columns: ['Element', 'Count'],
        rows: [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 80).map(([k, v]) => [k, String(v)]),
    });
    if (kids(root).length === 0) model.warnings.push('Empty project');
    return model;
}
