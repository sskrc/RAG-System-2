import { unzipSync, strFromU8 } from 'fflate';
import { MAX_CLIPS, capSource, dominantKind, emptyModel, newTrack, num, str, type ClipKind, type ProjectModel, type Timeline, type TimelineMarker, type TimelineTrack } from './model';

// OpenTimelineIO JSON (.otio) and the zip that bundles one (.otioz). A Timeline
// holds a Stack of Tracks; a Track holds Clips, Gaps, Transitions and nested
// Stacks laid end to end. Times are RationalTime { value, rate }.

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const schemaOf = (v: Json) => str(v.OTIO_SCHEMA).split('.')[0];

function seconds(rt: unknown): number {
    if (!isObj(rt)) return 0;
    const rate = num(rt.rate, 1);
    return rate > 0 ? num(rt.value) / rate : 0;
}

const rangeOf = (r: unknown): { start: number; duration: number } | null =>
    isObj(r) ? { start: seconds(r.start_time), duration: seconds(r.duration) } : null;

function mediaTarget(ref: unknown): string {
    if (!isObj(ref)) return '';
    return str(ref.target_url) || str(ref.name);
}

function itemLength(item: Json): number {
    const sr = rangeOf(item.source_range);
    if (sr) return sr.duration;
    const ar = isObj(item.media_reference) ? rangeOf(item.media_reference.available_range) : null;
    if (ar) return ar.duration;
    const kids = Array.isArray(item.children) ? item.children : [];
    const schema = schemaOf(item);
    if (schema === 'Stack') return Math.max(0, ...kids.filter(isObj).map(itemLength));
    if (schema === 'Track') return kids.filter(isObj).filter((k) => schemaOf(k) !== 'Transition').reduce((s, k) => s + itemLength(k), 0);
    return 0;
}

function effectNames(item: Json): string[] {
    return (Array.isArray(item.effects) ? item.effects : []).filter(isObj).map((e) => str(e.name) || str(e.effect_name) || schemaOf(e));
}

function walkTrack(track: Json, kind: ClipKind, out: TimelineTrack, markers: TimelineMarker[], base: number, media: Set<string>): void {
    let at = base;
    for (const it of Array.isArray(track.children) ? track.children : []) {
        if (!isObj(it)) continue;
        const schema = schemaOf(it);
        if (schema === 'Transition') {
            const inO = seconds(it.in_offset);
            const outO = seconds(it.out_offset);
            if (out.clips.length < MAX_CLIPS) {
                out.clips.push({
                    start: at - inO, length: inO + outO, name: str(it.name) || str(it.transition_type) || 'Transition', kind: 'transition',
                    details: [['Type', str(it.transition_type)]],
                });
            }
            continue;
        }
        const len = itemLength(it);
        const name = str(it.name) || schema;
        const sr = rangeOf(it.source_range);
        const details: [string, string][] = [['Type', str(it.OTIO_SCHEMA)]];
        if (sr) details.push(['Source range', `${sr.start.toFixed(3)} s + ${sr.duration.toFixed(3)} s`]);
        const target = isObj(it.media_reference) ? mediaTarget(it.media_reference) : '';
        if (target) {
            details.push(['Media', target]);
            media.add(target);
        }
        const fx = effectNames(it);
        if (fx.length) details.push(['Effects', fx.join(', ')]);
        for (const mk of Array.isArray(it.markers) ? it.markers : []) {
            if (isObj(mk)) {
                const mr = rangeOf(mk.marked_range);
                markers.push({ time: at + (mr ? mr.start - (sr?.start ?? 0) : 0), name: str(mk.name) || str(mk.color) || 'Marker' });
            }
        }
        const metaKeys = isObj(it.metadata) ? Object.keys(it.metadata) : [];
        if (metaKeys.length) details.push(['Metadata', metaKeys.join(', ')]);
        const clipKind: ClipKind = schema === 'Gap' ? 'gap' : schema === 'Stack' || schema === 'Track' ? 'other' : kind;
        if (out.clips.length < MAX_CLIPS) out.clips.push({ start: at, length: len, name, kind: clipKind, details });
        if (schema === 'Stack' || schema === 'Track') {
            // A nested sequence: its first video-ish track stands in as detail text.
            const inner = Array.isArray(it.children) ? it.children.filter(isObj).length : 0;
            details.push(['Nested children', String(inner)]);
        }
        at += len;
    }
}

function timelineFrom(root: Json, name: string, media: Set<string>): Timeline {
    const tl: Timeline = { name, tracks: [], markers: [], offset: 0, meta: [] };
    const addTrack = (track: Json, index: number) => {
        const kindText = str(track.kind).toLowerCase();
        const kind: ClipKind = kindText === 'audio' ? 'audio' : 'video';
        const tr = newTrack(str(track.name) || `${kindText === 'audio' ? 'A' : 'V'}${index + 1}`, kind);
        walkTrack(track, kind, tr, tl.markers, 0, media);
        tr.kind = dominantKind(tr.clips, kind);
        tl.tracks.push(tr);
    };
    const stackTracks = (stack: Json) => {
        (Array.isArray(stack.children) ? stack.children : []).filter(isObj).forEach((c, i) => {
            if (schemaOf(c) === 'Track') addTrack(c, i);
        });
    };
    const schema = schemaOf(root);
    if (schema === 'Timeline' && isObj(root.tracks)) {
        stackTracks(root.tracks);
        if (isObj(root.global_start_time)) tl.offset = seconds(root.global_start_time);
    } else if (schema === 'Stack') stackTracks(root);
    else if (schema === 'Track') addTrack(root, 0);
    else {
        const tr = newTrack(name, 'video');
        walkTrack({ children: [root] }, 'video', tr, tl.markers, 0, media);
        tl.tracks.push(tr);
    }
    // Marker lists of the stack itself.
    const holder = schema === 'Timeline' && isObj(root.tracks) ? root.tracks : root;
    for (const mk of Array.isArray(holder.markers) ? holder.markers : []) {
        if (isObj(mk)) tl.markers.push({ time: rangeOf(mk.marked_range)?.start ?? 0, name: str(mk.name) || 'Marker' });
    }
    return tl;
}

export function parseOtioText(text: string, format = 'OpenTimelineIO'): ProjectModel {
    const model = emptyModel(format, text);
    const root: unknown = JSON.parse(text);
    if (!isObj(root)) throw new Error('OpenTimelineIO: the file is not a JSON object');
    const media = new Set<string>();
    model.timelines.push(timelineFrom(root, str(root.name) || 'Timeline', media));
    model.media = [...media];
    model.meta.push(['Schema', str(root.OTIO_SCHEMA)]);
    const md = isObj(root.metadata) ? Object.keys(root.metadata) : [];
    if (md.length) model.meta.push(['Metadata', md.join(', ')]);
    return model;
}

export function parseOtioz(bytes: Uint8Array): ProjectModel {
    const files = unzipSync(bytes, { filter: (f) => f.name.endsWith('.otio') && f.originalSize < 64 * 1024 * 1024 });
    const name = Object.keys(files).find((n) => n === 'content.otio') ?? Object.keys(files)[0];
    if (!name) throw new Error('OTIOZ: no .otio inside');
    const model = parseOtioText(strFromU8(files[name]), 'OpenTimelineIO bundle');
    model.source = capSource(strFromU8(files[name]));
    return model;
}
