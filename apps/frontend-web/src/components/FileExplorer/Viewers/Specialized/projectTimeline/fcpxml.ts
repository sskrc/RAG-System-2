import { MAX_CLIPS, dominantKind, emptyModel, newTrack, type ClipKind, type ProjectModel, type Timeline, type TimelineTrack } from './model';
import { parseRationalSeconds } from './timecode';
import { attr, find, kids, parseXml, type XmlNode } from './xml';

// Final Cut Pro X interchange XML. A <sequence> holds a <spine> of clips laid
// end to end; clips with a `lane` attribute are connected above (positive) or
// below (negative) the story line, and a connected clip's `offset` counts in
// its parent's own `start` time. Every time is a rational "1001/30000s".

const CLIP_TAGS = new Set(['clip', 'asset-clip', 'ref-clip', 'mc-clip', 'sync-clip', 'audition', 'video', 'audio', 'title', 'gap', 'transition', 'live-drawing']);

interface Ctx {
    assets: Map<string, XmlNode>;
    tracks: Map<number, TimelineTrack>;
    markers: Timeline['markers'];
    count: number;
}

function kindOf(n: XmlNode, ctx: Ctx): ClipKind {
    switch (n.name) {
        case 'title': return 'text';
        case 'gap': return 'gap';
        case 'transition': return 'transition';
        case 'audio': return 'audio';
        case 'video': return 'video';
        case 'asset-clip':
        case 'ref-clip': {
            const a = ctx.assets.get(attr(n, 'ref'));
            if (a && attr(a, 'hasVideo') !== '1' && attr(a, 'hasAudio') === '1') return 'audio';
            return 'video';
        }
        default:
            return find(n, 'video').length === 0 && find(n, 'audio').length > 0 && n.name === 'clip' ? 'audio' : 'video';
    }
}

function trackFor(ctx: Ctx, lane: number): TimelineTrack {
    let t = ctx.tracks.get(lane);
    if (!t) {
        t = newTrack(lane === 0 ? 'Primary storyline' : lane > 0 ? `Video lane ${lane}` : `Audio lane ${-lane}`, lane < 0 ? 'audio' : 'video');
        ctx.tracks.set(lane, t);
    }
    return t;
}

/** `base` is the timeline second that the parent's `start` time sits at. */
function walkItems(parent: XmlNode, base: number, ctx: Ctx, lane0: number): void {
    let cursor = 0;
    for (const n of parent.children) {
        if (n.name === 'marker' || n.name === 'chapter-marker') {
            ctx.markers.push({ time: base + parseRationalSeconds(attr(n, 'start')), name: attr(n, 'value') || attr(n, 'note') || 'Marker' });
            continue;
        }
        if (!CLIP_TAGS.has(n.name)) continue;
        const len = parseRationalSeconds(attr(n, 'duration'));
        const lane = attr(n, 'lane') ? Number(attr(n, 'lane')) || 0 : lane0;
        const offset = attr(n, 'offset') ? parseRationalSeconds(attr(n, 'offset')) : cursor;
        const pos = base + offset;
        const start = parseRationalSeconds(attr(n, 'start'));
        const isComponent = (n.name === 'audio' || n.name === 'video') && !attr(n, 'lane');
        if (!isComponent) {
            const asset = ctx.assets.get(attr(n, 'ref'));
            const details: [string, string][] = [['Element', n.name]];
            if (asset) details.push(['Asset', attr(asset, 'name')], ['Source', attr(asset, 'src') || attr(asset.children.find((c) => c.name === 'media-rep'), 'src')]);
            if (attr(n, 'start')) details.push(['Source start', `${start.toFixed(3)} s`]);
            const role = attr(n, 'role') || attr(n, 'audioRole') || attr(n, 'videoRole');
            if (role) details.push(['Role', role]);
            const fx = kids(n).filter((c) => /^(filter-|adjust-|conform-rate|timeMap)/.test(c.name)).map((c) => attr(c, 'name') || c.name);
            if (fx.length) details.push(['Effects', fx.join(', ')]);
            if (ctx.count++ < MAX_CLIPS) {
                trackFor(ctx, lane).clips.push({
                    start: pos,
                    length: len,
                    name: attr(n, 'name') || (asset ? attr(asset, 'name') : n.name),
                    kind: kindOf(n, ctx),
                    details: details.filter(([, v]) => v),
                });
            }
        }
        if (n.name !== 'transition') cursor = offset + len;
        // Connected clips and nested spines hang off this item.
        walkItems(n, pos - start, ctx, lane);
        for (const sp of kids(n, 'spine')) {
            // A connected spine: its own offset is in this item's start time, its children count from its start.
            const spLane = attr(sp, 'lane') ? Number(attr(sp, 'lane')) || 0 : lane;
            walkItems(sp, pos - start + parseRationalSeconds(attr(sp, 'offset')), ctx, spLane);
        }
    }
}

function timelineOf(seq: XmlNode, name: string, assets: Map<string, XmlNode>): Timeline {
    const ctx: Ctx = { assets, tracks: new Map(), markers: [], count: 0 };
    const tcStart = parseRationalSeconds(attr(seq, 'tcStart'));
    const offsets = kids(seq, 'spine').flatMap((sp) => kids(sp).filter((c) => attr(c, 'offset')).map((c) => parseRationalSeconds(attr(c, 'offset'))));
    // Some exports count spine offsets from the sequence's timecode start.
    const shifted = tcStart > 0 && offsets.length > 0 && Math.min(...offsets) >= tcStart - 1e-6;
    for (const sp of kids(seq, 'spine')) walkItems(sp, shifted ? -tcStart : 0, ctx, 0);
    const tracks = [...ctx.tracks.entries()].sort((a, b) => b[0] - a[0]).map(([, t]) => t);
    for (const t of tracks) {
        t.clips.sort((a, b) => a.start - b.start);
        t.kind = dominantKind(t.clips, t.kind);
    }
    const meta: [string, string][] = [];
    if (attr(seq, 'tcStart')) meta.push(['Timecode start', attr(seq, 'tcStart')]);
    if (attr(seq, 'tcFormat')) meta.push(['Timecode format', attr(seq, 'tcFormat')]);
    return { name, tracks, markers: ctx.markers, offset: shifted ? tcStart : 0, meta };
}

export function parseFcpxml(text: string): ProjectModel {
    const root = parseXml(text);
    const model = emptyModel('Final Cut Pro XML', text);
    const resources = kids(root, 'resources')[0];
    const assets = new Map<string, XmlNode>();
    const formats = new Map<string, XmlNode>();
    for (const r of resources?.children ?? []) {
        if (r.name === 'asset' || r.name === 'effect') assets.set(attr(r, 'id'), r);
        if (r.name === 'format') formats.set(attr(r, 'id'), r);
        if (r.name === 'asset') {
            const src = attr(r, 'src') || attr(r.children.find((c) => c.name === 'media-rep'), 'src');
            if (src) model.media.push(src);
        }
    }
    model.meta.push(['FCPXML version', attr(root, 'version')]);
    const seqFormat = (seq: XmlNode) => formats.get(attr(seq, 'format'));
    for (const p of find(root, 'project')) {
        for (const seq of kids(p, 'sequence')) {
            const tl = timelineOf(seq, attr(p, 'name') || 'Project', assets);
            const f = seqFormat(seq);
            if (f) tl.meta.push(['Format', `${attr(f, 'name')} ${attr(f, 'width')}x${attr(f, 'height')}`.trim()], ['Frame duration', attr(f, 'frameDuration')]);
            model.timelines.push(tl);
        }
    }
    if (model.timelines.length === 0) {
        for (const m of resources ? kids(resources, 'media') : []) {
            for (const seq of kids(m, 'sequence')) model.timelines.push(timelineOf(seq, attr(m, 'name') || 'Compound clip', assets));
        }
    }
    if (model.timelines.length === 0) {
        // An event: a bin of clips with no timeline of its own; lay them end to end.
        const ctx: Ctx = { assets, tracks: new Map(), markers: [], count: 0 };
        for (const ev of find(root, 'event')) walkItems(ev, 0, ctx, 0);
        const tracks = [...ctx.tracks.values()];
        for (const t of tracks) t.kind = dominantKind(t.clips, t.kind);
        model.timelines.push({ name: 'Event clips', tracks, markers: ctx.markers, offset: 0, meta: [] });
        model.warnings.push('No project: the event clips are shown end to end');
    }
    const nonEmpty = model.timelines.filter((t) => t.tracks.length > 0 || t.markers.length > 0);
    if (nonEmpty.length > 0) model.timelines = nonEmpty;
    return model;
}
