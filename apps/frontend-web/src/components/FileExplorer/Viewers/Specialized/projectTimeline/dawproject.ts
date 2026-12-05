import { strFromU8, unzipSync } from 'fflate';
import { MAX_CLIPS, dominantKind, emptyModel, newTrack, num, type ClipKind, type MidiNote, type ProjectModel, type TimelineClip, type TimelineTrack } from './model';
import { attr, child, find, kids, parseXml, textOf, type XmlNode } from './xml';

// DAWproject (Bitwig, Studio One, Cubase ...): a zip of project.xml and
// metadata.xml. Structure lists the tracks and their device chains;
// Arrangement holds, per track id, the clips and the notes in them.

function deviceName(d: XmlNode): string {
    return attr(d, 'deviceName') || attr(d, 'name') || d.name;
}

export function parseDawproject(bytes: Uint8Array): ProjectModel {
    const files = unzipSync(bytes, { filter: (f) => (f.name === 'project.xml' || f.name === 'metadata.xml') && f.originalSize < 128 * 1024 * 1024 });
    const projectXml = files['project.xml'];
    if (!projectXml) throw new Error('DAWproject: no project.xml');
    const xml = strFromU8(projectXml);
    const root = parseXml(xml);
    const model = emptyModel('DAWproject', xml);
    const app = child(root, 'Application');
    if (app) model.meta.push(['Application', `${attr(app, 'name')} ${attr(app, 'version')}`.trim()]);
    const transport = child(root, 'Transport');
    const tempo = child(transport, 'Tempo');
    const sig = child(transport, 'TimeSignature');
    const bpm = num(attr(tempo, 'value'), 120) || 120;
    if (tempo) model.meta.push(['Tempo', `${bpm.toFixed(2)} bpm`]);
    if (sig) model.meta.push(['Time signature', `${attr(sig, 'numerator')}/${attr(sig, 'denominator')}`]);
    const metaXml = files['metadata.xml'];
    if (metaXml) {
        for (const m of parseXml(strFromU8(metaXml)).children) if (textOf(m)) model.meta.push([m.name, textOf(m)]);
    }
    const tracks = new Map<string, TimelineTrack>();
    const order: TimelineTrack[] = [];
    const visit = (t: XmlNode, depth: number) => {
        const content = attr(t, 'contentType');
        const kind: ClipKind = content.includes('notes') ? 'midi' : content.includes('video') ? 'video' : 'audio';
        const tr = newTrack(`${'  '.repeat(depth)}${attr(t, 'name') || attr(t, 'id')}`.trimEnd(), kind);
        if (content) tr.details.push(['Content', content]);
        const channel = child(t, 'Channel');
        if (channel) {
            tr.details.push(['Role', attr(channel, 'role')]);
            tr.devices = kids(child(channel, 'Devices')).map(deviceName);
        }
        tracks.set(attr(t, 'id'), tr);
        // Channels not in a Track (master, returns) are listed after the tracks.
        order.push(tr);
        for (const sub of kids(t, 'Track')) visit(sub, depth + 1);
    };
    const structure = child(root, 'Structure');
    for (const t of kids(structure, 'Track')) visit(t, 0);
    for (const ch of kids(structure, 'Channel')) {
        const tr = newTrack(attr(ch, 'name') || attr(ch, 'role') || 'Channel', 'audio');
        tr.devices = kids(child(ch, 'Devices')).map(deviceName);
        tr.details.push(['Role', attr(ch, 'role')]);
        tracks.set(attr(ch, 'id'), tr);
        order.push(tr);
    }

    const arrangement = child(root, 'Arrangement');
    const rootLanes = child(arrangement, 'Lanes');
    const spb = 60 / bpm;
    const unit = attr(rootLanes, 'timeUnit') === 'seconds' ? 1 : spb;
    let count = 0;
    const laneTrack = new Map<XmlNode, TimelineTrack>();
    const orphan = newTrack('Arrangement', 'other');
    const readClips = (lane: XmlNode, offset: number, kindHint: ClipKind) => {
        for (const c of kids(child(lane, 'Clips'), 'Clip')) {
            const start = offset + num(attr(c, 'time')) * unit;
            const len = num(attr(c, 'duration')) * unit;
            const noteEls = find(c, 'Note');
            const kind: ClipKind = noteEls.length ? 'midi' : find(c, 'Video').length ? 'video' : find(c, 'Audio').length ? 'audio' : kindHint;
            const cunit = attr(c, 'contentTimeUnit') === 'seconds' ? 1 : spb;
            const notes: MidiNote[] = noteEls.slice(0, 20000).map((n) => ({ start: num(attr(n, 'time')) * cunit, length: num(attr(n, 'duration')) * cunit, key: num(attr(n, 'key')), velocity: Math.round(num(attr(n, 'vel'), 0.8) * 127) }));
            const details: [string, string][] = [['Start / length', `${num(attr(c, 'time'))} / ${num(attr(c, 'duration'))}`]];
            if (noteEls.length) details.push(['Notes', String(noteEls.length)]);
            const file = attr(find(c, 'File')[0], 'path');
            if (file) details.push(['File', file]);
            const clip: TimelineClip = { start, length: len, name: attr(c, 'name') || (kind === 'midi' ? 'Notes' : 'Clip'), kind, details };
            if (kind === 'midi') clip.notes = notes;
            if (count++ < MAX_CLIPS) (laneTrack.get(lane) ?? orphan).clips.push(clip);
        }
    };
    const walkLanes = (lane: XmlNode) => {
        const t = tracks.get(attr(lane, 'track'));
        if (t) laneTrack.set(lane, t);
        readClips(lane, 0, t?.kind ?? 'other');
        for (const sub of kids(lane, 'Lanes')) walkLanes(sub);
    };
    if (rootLanes) walkLanes(rootLanes);
    const result = [...order];
    if (orphan.clips.length) result.push(orphan);
    for (const t of result) {
        t.clips.sort((a, b) => a.start - b.start);
        t.kind = dominantKind(t.clips, t.kind);
    }
    const markers = kids(child(arrangement, 'Markers'), 'Marker').map((m) => ({ time: num(attr(m, 'time')) * unit, name: attr(m, 'name') || 'Marker' }));
    model.timelines.push({ name: 'Arrangement', tracks: result, markers, offset: 0, meta: [] });
    model.tables.push({
        title: 'Devices',
        columns: ['Track', 'Devices'],
        rows: result.filter((t) => t.devices.length).map((t) => [t.name.trim(), t.devices.join(' > ')]),
    });
    return model;
}
