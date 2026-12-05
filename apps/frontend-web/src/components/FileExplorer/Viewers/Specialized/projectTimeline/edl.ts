import { MAX_CLIPS, dominantKind, emptyModel, newTrack, type ClipKind, type ProjectModel, type TimelineClip, type TimelineTrack } from './model';
import { timecodeToSeconds } from './timecode';

// CMX3600 edit decision list: one event per line,
//   001  REEL  V  C  srcIn srcOut recIn recOut
// with `* FROM CLIP NAME:` style comments under it. The frame rate is not in
// the file, so it is guessed from the highest frame number seen.

const EVENT = /^(\d{1,6})\s+(\S+)\s+(\S+)\s+(\S+)\s+(?:(\d+)\s+)?(\d+[:;]\d+[:;]\d+[:;.]\d+)\s+(\d+[:;]\d+[:;]\d+[:;.]\d+)\s+(\d+[:;]\d+[:;]\d+[:;.]\d+)\s+(\d+[:;]\d+[:;]\d+[:;.]\d+)/;

const EFFECT: Record<string, string> = { C: 'Cut', D: 'Dissolve', W: 'Wipe', K: 'Key' };

function guessFps(text: string): number {
    let maxFrame = 0;
    for (const m of text.matchAll(/\d+[:;]\d+[:;]\d+[:;.](\d+)/g)) maxFrame = Math.max(maxFrame, Number(m[1]));
    return maxFrame < 24 ? 24 : maxFrame < 25 ? 25 : 30;
}

function trackKey(ch: string): { key: string; kind: ClipKind } {
    const c = ch.toUpperCase();
    if (c.startsWith('V') || c === 'B') return { key: 'V', kind: 'video' };
    const m = /^A+(\d*)$/.exec(c) ?? /^A(\d+)/.exec(c);
    return { key: `A${m?.[1] ?? ''}`, kind: 'audio' };
}

export function parseEdl(text: string): ProjectModel {
    const model = emptyModel('CMX3600 EDL', text);
    const fps = guessFps(text);
    const lines = text.split(/\r?\n/);
    let title = '';
    let drop = false;
    const tracks = new Map<string, TimelineTrack>();
    const rows: string[][] = [];
    let last: TimelineClip | null = null;
    let origin = Number.POSITIVE_INFINITY;
    let count = 0;
    const events: { clip: TimelineClip; track: string; kind: ClipKind; recIn: number }[] = [];
    for (const raw of lines) {
        const line = raw.trim();
        if (!line) continue;
        if (/^TITLE:/i.test(line)) {
            title = line.slice(6).trim();
            continue;
        }
        if (/^FCM:/i.test(line)) {
            drop = /^FCM:\s*DROP/i.test(line);
            continue;
        }
        if (line.startsWith('*')) {
            const body = line.slice(1).trim();
            const kv = /^([A-Z][A-Z ]*?):\s*(.*)$/.exec(body);
            if (last && kv) {
                const key = kv[1].trim();
                last.details.push([key, kv[2]]);
                if (key === 'FROM CLIP NAME' || key === 'CLIP NAME') last.name = kv[2];
            } else if (last && body) last.details.push(['', body]);
            continue;
        }
        const m = EVENT.exec(line);
        if (!m) continue;
        count++;
        const [, no, reel, ch, trans, dur, sIn, sOut, rIn, rOut] = m;
        const rec0 = timecodeToSeconds(drop ? rIn.replace(/:(\d+)$/, ';$1') : rIn, fps);
        const rec1 = timecodeToSeconds(drop ? rOut.replace(/:(\d+)$/, ';$1') : rOut, fps);
        rows.push([no, reel, ch, trans, dur ?? '', sIn, sOut, rIn, rOut]);
        if (rec1 <= rec0) {
            last = null;
            continue;
        }
        const { key, kind } = trackKey(ch);
        const clip: TimelineClip = {
            start: rec0,
            length: rec1 - rec0,
            name: reel,
            kind: trans !== 'C' ? 'transition' : kind,
            details: [
                ['Event', no],
                ['Reel', reel],
                ['Channels', ch],
                ['Edit', (EFFECT[trans[0]] ?? trans) + (dur ? ` (${dur} frames)` : '')],
                ['Source in / out', `${sIn} / ${sOut}`],
                ['Record in / out', `${rIn} / ${rOut}`],
            ],
        };
        origin = Math.min(origin, rec0);
        events.push({ clip, track: key, kind, recIn: rec0 });
        last = clip;
    }
    for (const e of events) {
        let tr = tracks.get(e.track);
        if (!tr) {
            tr = newTrack(e.track, e.kind);
            tracks.set(e.track, tr);
        }
        if (tr.clips.length < MAX_CLIPS) tr.clips.push({ ...e.clip, start: e.clip.start - origin });
    }
    const trackList = [...tracks.values()].sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'video' ? -1 : 1));
    for (const t of trackList) t.kind = dominantKind(t.clips, t.kind);
    model.timelines.push({ name: title || 'EDL', tracks: trackList, markers: [], offset: Number.isFinite(origin) ? origin : 0, meta: [] });
    model.tables.push({
        title: 'Events',
        columns: ['#', 'Reel', 'Ch', 'Edit', 'Dur', 'Source in', 'Source out', 'Record in', 'Record out'],
        rows,
    });
    model.meta.push(['Title', title], ['Events', String(count)], ['Frame rate (guessed)', `${fps}${drop ? ' drop frame' : ''}`]);
    if (count === 0) model.warnings.push('No events found');
    return model;
}
