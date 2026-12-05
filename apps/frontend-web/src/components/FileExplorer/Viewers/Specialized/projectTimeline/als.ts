import { MAX_CLIPS, emptyModel, newTrack, num, type ClipKind, type MidiNote, type ProjectModel, type TimelineClip, type TimelineTrack } from './model';
import { child, find, kids, parseXml, valueOf, type XmlNode } from './xml';

// Ableton Live: a Live Set (.als), a clip (.alc) or a device preset (.adg),
// all gzip-compressed XML. Arrangement times are beats; they are turned into
// seconds at the set's tempo (tempo automation is not followed).

const TRACK_TAGS: Record<string, { label: string; kind: ClipKind }> = {
    MidiTrack: { label: 'MIDI', kind: 'midi' },
    AudioTrack: { label: 'Audio', kind: 'audio' },
    GroupTrack: { label: 'Group', kind: 'other' },
    ReturnTrack: { label: 'Return', kind: 'audio' },
    MainTrack: { label: 'Main', kind: 'audio' },
    MasterTrack: { label: 'Main', kind: 'audio' },
    PreHearTrack: { label: 'Cue', kind: 'audio' },
};

const spaced = (tag: string) => tag.replace(/([a-z0-9])([A-Z])/g, '$1 $2');

function deviceName(d: XmlNode): string {
    const user = valueOf(child(d, 'UserName'));
    if (user) return user;
    const plug = find(d, 'PlugName')[0] ?? find(d, 'Name').find((n) => /Plugin/i.test(n.name) || n.attrs.Value);
    const info = find(d, 'PluginDesc')[0];
    const pname = valueOf(find(info, 'PlugName')[0]) || valueOf(find(info, 'Name')[0]) || (info ? '' : valueOf(plug));
    const tag = spaced(d.name);
    return pname ? `${tag}: ${pname}` : tag;
}

function deviceChain(track: XmlNode): string[] {
    const chain = child(track, 'DeviceChain');
    const devices = find(chain, 'Devices', false)[0];
    return kids(devices).map(deviceName);
}

function readNotes(clip: XmlNode, secPerBeat: number): MidiNote[] {
    const notes: MidiNote[] = [];
    for (const kt of find(child(clip, 'Notes'), 'KeyTrack')) {
        const key = num(valueOf(child(kt, 'MidiKey')));
        for (const ev of find(kt, 'MidiNoteEvent')) {
            if (ev.attrs.IsEnabled === 'false') continue;
            if (notes.length >= 20000) return notes;
            notes.push({ start: num(ev.attrs.Time) * secPerBeat, length: num(ev.attrs.Duration) * secPerBeat, key, velocity: num(ev.attrs.Velocity, 100) });
        }
    }
    return notes;
}

function clipOf(c: XmlNode, secPerBeat: number, absolute: boolean): TimelineClip {
    const start = num(valueOf(child(c, 'CurrentStart')), num(c.attrs.Time));
    const end = num(valueOf(child(c, 'CurrentEnd')), start);
    const isMidi = c.name === 'MidiClip';
    const name = valueOf(child(c, 'Name'));
    const details: [string, string][] = [['Type', isMidi ? 'MIDI clip' : 'Audio clip'], ['Start / end', `${start} / ${end} beats`]];
    const file = valueOf(find(c, 'Path')[0]) || valueOf(find(c, 'RelativePath')[0]);
    if (file) details.push(['Sample', file]);
    const loop = child(c, 'Loop');
    if (loop && valueOf(child(loop, 'LoopOn')) === 'true') details.push(['Loop', `${valueOf(child(loop, 'LoopStart'))} - ${valueOf(child(loop, 'LoopEnd'))} beats`]);
    const clip: TimelineClip = {
        start: absolute ? start * secPerBeat : 0,
        length: Math.max(0, end - start) * secPerBeat,
        name: name || (isMidi ? 'MIDI clip' : file.split(/[\\/]/).pop() || 'Audio clip'),
        kind: isMidi ? 'midi' : 'audio',
        details,
    };
    if (isMidi) clip.notes = readNotes(c, secPerBeat);
    return clip;
}

export function parseAls(xml: string, ext: string): ProjectModel {
    const root = parseXml(xml);
    const model = emptyModel(ext === 'alc' ? 'Ableton Live clip' : ext === 'adg' ? 'Ableton device group' : 'Ableton Live Set', xml);
    const liveSet = child(root, 'LiveSet');
    model.meta.push(['Creator', root.attrs.Creator ?? ''], ['Revision', root.attrs.MinorVersion ?? '']);
    if (!liveSet) {
        const clips = [...find(root, 'MidiClip', false), ...find(root, 'AudioClip', false)];
        const devices = ext === 'adg' ? find(root, 'Devices', false).flatMap((d) => kids(d).map(deviceName)) : [];
        const bpm = 120;
        const tr = newTrack(ext === 'adg' ? 'Device chain' : 'Clip', clips[0]?.name === 'AudioClip' ? 'audio' : 'midi');
        tr.clips = clips.slice(0, MAX_CLIPS).map((c) => clipOf(c, 60 / bpm, false));
        tr.devices = devices;
        model.timelines.push({ name: ext === 'adg' ? 'Devices' : 'Clip', tracks: ext === 'adg' ? [] : [tr], markers: [], offset: 0, meta: [] });
        if (devices.length) model.tables.push({ title: 'Devices', columns: ['#', 'Device'], rows: devices.map((d, i) => [String(i + 1), d]) });
        if (clips.length) model.warnings.push('A saved clip has no position: it is shown from 0');
        return model;
    }
    const mainTrack = child(liveSet, 'MainTrack') ?? child(liveSet, 'MasterTrack');
    const tempoNode = find(mainTrack, 'Tempo')[0];
    const bpm = num(valueOf(child(tempoNode, 'Manual')), 120) || 120;
    const spb = 60 / bpm;
    const sig = find(liveSet, 'RemoteableTimeSignature')[0];
    model.meta.push(['Tempo', `${bpm} bpm`]);
    if (sig) model.meta.push(['Time signature', `${valueOf(child(sig, 'Numerator'))}/${valueOf(child(sig, 'Denominator'))}`]);
    const tracks: TimelineTrack[] = [];
    const tracksNode = child(liveSet, 'Tracks');
    const all = [...kids(tracksNode), ...(mainTrack ? [mainTrack] : [])];
    let count = 0;
    for (const t of all) {
        const spec = TRACK_TAGS[t.name];
        if (!spec) continue;
        const nameNode = child(t, 'Name');
        const name = valueOf(child(nameNode, 'EffectiveName')) || valueOf(child(nameNode, 'UserName')) || spec.label;
        const tr = newTrack(name, spec.kind);
        tr.details.push(['Kind', spec.label]);
        tr.devices = deviceChain(t);
        for (const arr of find(t, 'ArrangerAutomation')) {
            for (const c of kids(child(arr, 'Events'))) {
                if ((c.name === 'MidiClip' || c.name === 'AudioClip') && count++ < MAX_CLIPS) tr.clips.push(clipOf(c, spb, true));
            }
        }
        const slots = find(t, 'ClipSlot').filter((s) => find(s, 'MidiClip').length + find(s, 'AudioClip').length > 0).length;
        if (slots) tr.details.push(['Session clips', String(slots)]);
        tr.clips.sort((a, b) => a.start - b.start);
        tracks.push(tr);
    }
    const markers = find(child(liveSet, 'Locators'), 'Locator').map((l) => ({ time: num(valueOf(child(l, 'Time'))) * spb, name: valueOf(child(l, 'Name')) || 'Locator' }));
    model.timelines.push({ name: 'Arrangement', tracks, markers, offset: 0, meta: [] });
    model.tables.push({
        title: 'Devices',
        columns: ['Track', 'Devices'],
        rows: tracks.filter((t) => t.devices.length).map((t) => [t.name, t.devices.join(' > ')]),
    });
    const samples = new Set<string>();
    for (const r of find(liveSet, 'SampleRef')) {
        const p = valueOf(find(r, 'RelativePath')[0]) || valueOf(find(r, 'Path')[0]);
        if (p) samples.add(p);
    }
    model.media = [...samples];
    model.warnings.push('Times use the starting tempo; tempo automation is ignored');
    return model;
}
