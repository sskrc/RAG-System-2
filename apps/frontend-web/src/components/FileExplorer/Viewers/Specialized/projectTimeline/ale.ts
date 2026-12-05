import { MAX_CLIPS, emptyModel, newTrack, type ProjectModel } from './model';
import { timecodeToSeconds } from './timecode';

// Avid Log Exchange: Heading / Column / Data sections, tab separated. It is a
// clip log, not a timeline, so the timeline lays the clips end to end in the
// order of the file and the table carries every column.

export function parseAle(text: string): ProjectModel {
    const model = emptyModel('Avid Log Exchange', text);
    const lines = text.split(/\r?\n/);
    let section = '';
    const heading: [string, string][] = [];
    let columns: string[] = [];
    const rows: string[][] = [];
    for (const raw of lines) {
        const t = raw.trim();
        if (t === 'Heading' || t === 'Column' || t === 'Data') {
            section = t;
            continue;
        }
        if (!t) continue;
        const cells = raw.split('\t');
        if (section === 'Heading') heading.push([cells[0], cells.slice(1).join(' ')]);
        else if (section === 'Column') columns = cells.map((c) => c.trim());
        else if (section === 'Data') rows.push(cells);
    }
    const fpsText = heading.find(([k]) => k === 'FPS')?.[1];
    const fps = Number.parseFloat(fpsText ?? '') || 24;
    const col = (name: string) => columns.findIndex((c) => c.toLowerCase() === name.toLowerCase());
    const iName = Math.max(col('Name'), 0);
    const iDur = col('Duration');
    const iTracks = col('Tracks');
    const track = newTrack('Clips', 'video');
    let at = 0;
    for (const r of rows.slice(0, MAX_CLIPS)) {
        const len = iDur >= 0 ? timecodeToSeconds(r[iDur] ?? '', fps) : 0;
        const tracks = iTracks >= 0 ? (r[iTracks] ?? '') : '';
        track.clips.push({
            start: at,
            length: Math.max(len, 1 / fps),
            name: r[iName] ?? '',
            kind: /^[A\d\s]+$/.test(tracks) && !tracks.includes('V') && tracks.trim() ? 'audio' : 'video',
            details: columns.map((c, i): [string, string] => [c, (r[i] ?? '').trim()]).filter(([, v]) => v),
        });
        at += Math.max(len, 1 / fps);
    }
    model.timelines.push({ name: 'Clips', tracks: [track], markers: [], offset: 0, meta: [] });
    model.tables.push({ title: 'Clips', columns, rows: rows.map((r) => columns.map((_, i) => (r[i] ?? '').trim())) });
    model.meta.push(...heading.filter(([, v]) => v), ['Clips', String(rows.length)]);
    model.warnings.push('ALE is a clip log: the timeline lays clips end to end');
    return model;
}
