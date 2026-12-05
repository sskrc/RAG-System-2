import { MAX_CLIPS, dominantKind, emptyModel, newTrack, num, type ClipKind, type ProjectModel, type Timeline, type TimelineMarker, type TimelineTrack } from './model';
import { attr, find, kids, parseXml, textOf, type XmlNode } from './xml';

// MLT XML (the engine behind Kdenlive, Shotcut and melt): producers are
// sources, playlists put producers (entries) and blanks end to end, and a
// tractor stacks playlists as tracks. Kdenlive wraps each track in a tractor
// of its own with two playlists.

const props = (n: XmlNode): Map<string, string> => {
    const m = new Map<string, string>();
    for (const p of kids(n, 'property')) m.set(attr(p, 'name'), textOf(p));
    return m;
};

function mltTime(v: string, fps: number): number {
    if (!v) return 0;
    if (v.includes(':')) {
        const parts = v.split(':');
        let s = 0;
        for (const p of parts) s = s * 60 + (Number.parseFloat(p) || 0);
        return s;
    }
    return (Number.parseFloat(v) || 0) / fps;
}

const baseName = (p: string) => p.split(/[\\/]/).pop() || p;

interface Source {
    node: XmlNode;
    props: Map<string, string>;
}

function clipKindOf(src: Source | undefined, audioTrack: boolean): ClipKind {
    if (audioTrack) return 'audio';
    const svc = src?.props.get('mlt_service') ?? '';
    if (/kdenlivetitle|qtext|pango/.test(svc)) return 'text';
    if (/qimage|pixbuf|image/.test(svc)) return 'image';
    if (svc === 'color' || svc === 'colour') return 'other';
    return 'video';
}

export function parseMlt(text: string, format: string): ProjectModel {
    const root = parseXml(text);
    const model = emptyModel(format, text);
    const profile = kids(root, 'profile')[0];
    const fps = (num(attr(profile, 'frame_rate_num'), 25) / (num(attr(profile, 'frame_rate_den'), 1) || 1)) || 25;
    const sources = new Map<string, Source>();
    for (const p of [...kids(root, 'producer'), ...kids(root, 'chain')]) sources.set(attr(p, 'id'), { node: p, props: props(p) });
    const playlists = new Map<string, XmlNode>();
    for (const p of kids(root, 'playlist')) playlists.set(attr(p, 'id'), p);
    const tractors = new Map<string, XmlNode>();
    for (const t of kids(root, 'tractor')) tractors.set(attr(t, 'id'), t);

    const referenced = new Set<string>();
    for (const t of tractors.values()) for (const tr of kids(t, 'track')) referenced.add(attr(tr, 'producer'));
    for (const p of playlists.values()) for (const e of kids(p, 'entry')) referenced.add(attr(e, 'producer'));

    const markers: TimelineMarker[] = [];
    for (const pr of find(root, 'property')) {
        if (/guides$/.test(attr(pr, 'name')) && textOf(pr).startsWith('[')) {
            try {
                for (const g of JSON.parse(textOf(pr)) as { comment?: string; pos?: number }[]) {
                    markers.push({ time: num(g.pos) / fps, name: g.comment || 'Guide' });
                }
            } catch {
                model.warnings.push('Guides could not be read');
            }
        }
    }

    const media = new Set<string>();
    let count = 0;
    const fillTrack = (tr: TimelineTrack, playlist: XmlNode, audioTrack: boolean) => {
        let at = 0;
        for (const e of playlist.children) {
            if (e.name === 'blank') {
                at += mltTime(attr(e, 'length'), fps);
            } else if (e.name === 'entry') {
                const inT = mltTime(attr(e, 'in'), fps);
                const outT = mltTime(attr(e, 'out'), fps);
                const len = Math.max(0, outT - inT) + 1 / fps;
                const pid = attr(e, 'producer');
                const src = sources.get(pid);
                const ep = src?.props;
                const resource = ep?.get('resource') ?? '';
                const name = ep?.get('kdenlive:clipname') || ep?.get('shotcut:caption') || (resource ? baseName(resource) : '') || (tractors.has(pid) ? `Sequence ${pid}` : pid);
                const details: [string, string][] = [['Producer', pid], ['Source in / out', `${inT.toFixed(3)} s / ${outT.toFixed(3)} s`]];
                if (resource) {
                    details.push(['Resource', resource]);
                    media.add(resource);
                }
                const service = ep?.get('mlt_service');
                if (service) details.push(['Service', service]);
                const fx = kids(e, 'filter').map((f) => props(f).get('mlt_service') || props(f).get('kdenlive_id') || 'filter');
                if (fx.length) details.push(['Filters', fx.join(', ')]);
                if (count++ < MAX_CLIPS) tr.clips.push({ start: at, length: len, name, kind: clipKindOf(src, audioTrack), details });
                at += len;
            }
        }
    };

    const buildTimeline = (top: XmlNode | undefined, name: string, fallbackPlaylists: XmlNode[]): Timeline => {
        const tracks: TimelineTrack[] = [];
        const trackNodes: { name: string; lists: XmlNode[]; audio: boolean }[] = [];
        if (top) {
            for (const t of kids(top, 'track')) {
                const pid = attr(t, 'producer');
                const hide = attr(t, 'hide');
                const inner = tractors.get(pid);
                if (inner) {
                    const ip = props(inner);
                    const lists = kids(inner, 'track').map((x) => playlists.get(attr(x, 'producer'))).filter((x): x is XmlNode => !!x);
                    const audio = lists.some((l) => props(l).get('kdenlive:audio_track') === '1') || ip.get('kdenlive:audio_track') === '1';
                    trackNodes.push({ name: ip.get('kdenlive:track_name') || lists.map((l) => props(l).get('kdenlive:track_name')).find(Boolean) || pid, lists, audio });
                } else {
                    const pl = playlists.get(pid);
                    if (pl && pid !== 'main_bin' && props(pl).get('kdenlive:projectTractor') === undefined) {
                        const pp = props(pl);
                        trackNodes.push({ name: pp.get('kdenlive:track_name') || pp.get('shotcut:name') || pid, lists: [pl], audio: hide === 'video' || pp.get('kdenlive:audio_track') === '1' });
                    } else if (!pl && sources.has(pid)) {
                        // A track that is a producer, not a playlist.
                        const pl2: XmlNode = { name: 'playlist', attrs: { id: pid }, text: '', children: [{ name: 'entry', attrs: { producer: pid, in: attr(sources.get(pid)?.node, 'in'), out: attr(sources.get(pid)?.node, 'out') }, text: '', children: [] }] };
                        trackNodes.push({ name: pid, lists: [pl2], audio: hide === 'video' });
                    }
                }
            }
        } else {
            for (const pl of fallbackPlaylists) trackNodes.push({ name: attr(pl, 'id'), lists: [pl], audio: false });
        }
        for (const tn of trackNodes) {
            const tr = newTrack(tn.name, tn.audio ? 'audio' : 'video');
            for (const l of tn.lists) fillTrack(tr, l, tn.audio);
            tr.clips.sort((a, b) => a.start - b.start);
            tr.kind = dominantKind(tr.clips, tr.kind);
            tracks.push(tr);
        }
        // Kdenlive lists the bottom track first; the timeline shows the top one first.
        tracks.reverse();
        const transitions = top ? kids(top, 'transition').map((t) => props(t).get('mlt_service') || 'transition') : [];
        return { name, tracks, markers, offset: 0, meta: transitions.length ? [['Transitions', transitions.join(', ')]] : [] };
    };

    const tops = [...tractors.values()].filter((t) => !referenced.has(attr(t, 'id')));
    for (const t of tops.slice(0, 8)) {
        const tp = props(t);
        model.timelines.push(buildTimeline(t, tp.get('kdenlive:sequenceproperties.sequenceName') || tp.get('kdenlive:clipname') || attr(t, 'id') || 'Tractor', []));
    }
    if (model.timelines.length === 0) {
        const lists = [...playlists.values()].filter((p) => attr(p, 'id') !== 'main_bin' && !/^main/.test(attr(p, 'id')) && !referenced.has(attr(p, 'id')));
        model.timelines.push(buildTimeline(undefined, 'Playlists', lists.length ? lists : [...playlists.values()]));
    }
    model.media = [...media];
    const root0 = attr(root, 'producer');
    model.meta.push(['Frame rate', `${fps.toFixed(3)} fps`], ['MLT version', attr(root, 'version')]);
    if (profile) model.meta.push(['Profile', `${attr(profile, 'width')}x${attr(profile, 'height')} ${attr(profile, 'description')}`.trim()]);
    if (root0) model.meta.push(['Root producer', root0]);
    return model;
}
