import { MAX_CLIPS, dominantKind, emptyModel, newTrack, num, str, type ClipKind, type ProjectModel, type TimelineTrack } from './model';

// OpenShot project JSON: clips and transitions carry `position`, `start` and
// `end` in seconds and a numbered `layer`; the tracks are those layer numbers.

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.filter(isObj) : []);

export function parseOsp(text: string): ProjectModel {
    const model = emptyModel('OpenShot project', text);
    const root: unknown = JSON.parse(text);
    if (!isObj(root)) throw new Error('OpenShot: the file is not a JSON object');
    const layers = new Map<number, TimelineTrack>();
    const labelOf = new Map<number, string>();
    for (const t of list(root.layers)) labelOf.set(num(t.number), str(t.label));
    const trackOf = (n: number) => {
        let t = layers.get(n);
        if (!t) {
            t = newTrack(labelOf.get(n) || `Track ${n}`, 'video');
            layers.set(n, t);
        }
        return t;
    };
    const media = new Set<string>();
    let count = 0;
    for (const c of list(root.clips)) {
        const reader = isObj(c.reader) ? c.reader : {};
        const path = str(reader.path) || str(c.file_path);
        const hasVideo = reader.has_video !== false;
        const hasAudio = reader.has_audio === true;
        const type = str(reader.type);
        const kind: ClipKind = /Image/.test(type) ? 'image' : /Text|Title|Blender/.test(type) ? 'text' : !hasVideo && hasAudio ? 'audio' : 'video';
        const len = Math.max(0, num(c.end) - num(c.start));
        const details: [string, string][] = [['Source in / out', `${num(c.start).toFixed(3)} s / ${num(c.end).toFixed(3)} s`]];
        if (path) {
            details.push(['File', path]);
            media.add(path);
        }
        if (type) details.push(['Reader', type]);
        const fx = list(c.effects).map((e) => str(e.type) || str(e.class_name));
        if (fx.length) details.push(['Effects', fx.join(', ')]);
        if (count++ < MAX_CLIPS) trackOf(num(c.layer)).clips.push({ start: num(c.position), length: len, name: str(c.title) || path.split(/[\\/]/).pop() || 'Clip', kind, details });
    }
    for (const e of list(root.effects)) {
        if (count++ < MAX_CLIPS) {
            trackOf(num(e.layer)).clips.push({
                start: num(e.position), length: num(e.end) - num(e.start), name: str(e.title) || str(e.type) || 'Transition', kind: 'transition',
                details: [['Type', str(e.type)]],
            });
        }
    }
    const ordered = [...layers.entries()].sort((a, b) => b[0] - a[0]);
    // Layer numbers are 5000000, 10000000 ...: name the unlabelled ones by rank from the bottom.
    const tracks = ordered.map(([n, t], i) => {
        if (!labelOf.get(n)) t.name = `Track ${ordered.length - i}`;
        return t;
    });
    for (const t of tracks) {
        t.clips.sort((a, b) => a.start - b.start);
        t.kind = dominantKind(t.clips, t.kind);
    }
    const markers = list(root.markers).map((m) => ({ time: num(m.position), name: str(m.title) || 'Marker' }));
    model.timelines.push({ name: 'Timeline', tracks, markers, offset: 0, meta: [] });
    model.media = [...media];
    const fps = isObj(root.fps) ? `${(num(root.fps.num) / (num(root.fps.den, 1) || 1)).toFixed(3)} fps` : '';
    model.meta.push(['Version', isObj(root.version) ? str(root.version.openshot_qt) : str(root.version)], ['Size', `${num(root.width)}x${num(root.height)}`], ['Frame rate', fps], ['Duration', `${num(root.duration).toFixed(2)} s`]);
    model.meta = model.meta.filter(([, v]) => v && v !== '0x0');
    return model;
}
