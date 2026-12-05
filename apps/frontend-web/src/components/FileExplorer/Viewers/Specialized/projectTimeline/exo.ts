import { type ClipKind, type ProjectModel, type TimelineClip, type TimelineTrack, MAX_CLIPS, emptyModel, newTrack, num } from './model';

// AviUtl exedit object file (`.exo`): an INI-like text in Shift_JIS. `[exedit]` holds
// the project (size, frame rate, length); `[N]` is an object on the timeline
// (start/end frame, layer); `[N.M]` are its effects (`_name=` is the effect's name).

const decode = (bytes: Uint8Array): string => {
    const utf8 = new TextDecoder('utf-8', { fatal: true });
    try { return utf8.decode(bytes); } catch { return new TextDecoder('shift_jis').decode(bytes); }
};

const KINDS: [RegExp, ClipKind][] = [
    [/^(動画ファイル|video|ビデオ)/i, 'video'],
    [/^(音声ファイル|音声波形|audio)/i, 'audio'],
    [/^(画像ファイル|image|図形)/i, 'image'],
    [/^(テキスト|text)/i, 'text'],
];

const kindOf = (effects: string[]): ClipKind => {
    for (const e of effects) for (const [re, k] of KINDS) if (re.test(e)) return k;
    return 'other';
};

export function parseExo(bytes: Uint8Array): ProjectModel {
    const text = decode(bytes);
    const model = emptyModel('AviUtl EXO', text);
    const sections = new Map<string, Map<string, string>>();
    let cur: Map<string, string> | null = null;
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        const head = /^\[([^\]]+)\]$/.exec(line);
        if (head) { cur = new Map(); sections.set(head[1], cur); continue; }
        const eq = line.indexOf('=');
        if (cur && eq > 0) cur.set(line.slice(0, eq), line.slice(eq + 1));
    }
    const proj = sections.get('exedit');
    if (!proj) throw new Error('not an AviUtl exo file');
    const rate = num(proj.get('rate'), 30) / Math.max(1, num(proj.get('scale'), 1));
    model.meta.push(['size', `${proj.get('width') ?? '?'} × ${proj.get('height') ?? '?'}`], ['fps', rate.toFixed(3)], ['frames', proj.get('length') ?? '?']);
    const layers = new Map<number, TimelineTrack>();
    let count = 0;
    for (const [key, sec] of sections) {
        if (!/^\d+$/.test(key)) continue;
        const effects: string[] = [];
        const details: [string, string][] = [];
        for (const [k2, eff] of sections) {
            if (!k2.startsWith(`${key}.`)) continue;
            const name = eff.get('_name') ?? '';
            effects.push(name);
            const file = eff.get('file');
            if (file) { details.push(['file', file]); model.media.push(file); }
            const t = eff.get('text');
            if (t && /^[0-9a-f]+$/i.test(t)) {
                // The text is UTF-16LE hex.
                let s = '';
                for (let i = 0; i + 3 < t.length; i += 4) {
                    const cp = Number.parseInt(t.slice(i + 2, i + 4) + t.slice(i, i + 2), 16);
                    if (cp === 0) break;
                    s += String.fromCharCode(cp);
                }
                details.push(['text', s]);
            }
        }
        if (++count > MAX_CLIPS) continue;
        const start = Math.max(0, num(sec.get('start'), 1) - 1) / rate;
        const end = num(sec.get('end'), 1) / rate;
        const layer = num(sec.get('layer'), 1);
        let track = layers.get(layer);
        if (!track) { track = newTrack(`Layer ${layer}`, 'other'); layers.set(layer, track); }
        const clip: TimelineClip = {
            start, length: Math.max(0, end - start), name: details.find(([k]) => k === 'text')?.[1] ?? details.find(([k]) => k === 'file')?.[1].split(/[\\/]/).pop() ?? effects[0] ?? key,
            kind: kindOf(effects), details: [['effects', effects.join(' / ')], ...details],
        };
        track.clips.push(clip);
    }
    const tracks = [...layers].sort((a, b) => a[0] - b[0]).map(([, tr]) => tr);
    for (const tr of tracks) tr.kind = tr.clips[0]?.kind ?? 'other';
    model.timelines.push({ name: 'Timeline', tracks, markers: [], offset: 0, meta: [] });
    if (count > MAX_CLIPS) model.warnings.push(`${count - MAX_CLIPS} objects not drawn`);
    return model;
}
