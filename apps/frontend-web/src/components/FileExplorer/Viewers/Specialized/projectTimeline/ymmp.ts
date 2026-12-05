import { MAX_CLIPS, dominantKind, emptyModel, newTrack, num, str, type ClipKind, type ProjectModel, type Timeline, type TimelineTrack } from './model';

// Yukkuri MovieMaker 4 project (.ymmp): JSON with a BOM. Timeline.Items each
// carry Frame (start), Length and Layer in frames at Timeline.VideoInfo.FPS;
// $type names the item ("...VoiceItem, YukkuriMovieMaker").

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

const KIND: Record<string, ClipKind> = {
    VoiceItem: 'audio', AudioItem: 'audio', TextItem: 'text', ImageItem: 'image', TachieItem: 'image', TachieFaceItem: 'image',
    VideoItem: 'video', ShapeItem: 'other', EffectItem: 'other', TransitionItem: 'transition', GroupItem: 'other', FrameBufferItem: 'other',
};

function readTimeline(tl: Json, name: string, lines: string[][], media: Set<string>): { timeline: Timeline; meta: [string, string][] } {
    const info = isObj(tl.VideoInfo) ? tl.VideoInfo : {};
    const fps = num(info.FPS, 30) || 30;
    const layers = new Map<number, TimelineTrack>();
    let count = 0;
    for (const it of Array.isArray(tl.Items) ? tl.Items : []) {
        if (!isObj(it)) continue;
        const type = str(it.$type).split(',')[0].split('.').pop() ?? '';
        const short = type.replace(/Item$/, '');
        const kind = KIND[type] ?? 'other';
        const layer = num(it.Layer);
        const start = num(it.Frame) / fps;
        const len = num(it.Length) / fps;
        const file = str(it.FilePath);
        if (file) media.add(file);
        let clipName = short;
        const details: [string, string][] = [['Type', type]];
        if (type === 'VoiceItem') {
            const who = str(it.CharacterName);
            const serif = str(it.Serif);
            clipName = `${who ? `${who}: ` : ''}${serif}`.trim() || short;
            details.push(['Character', who], ['Serif', serif]);
            if (str(it.Hatsuon)) details.push(['Pronunciation', str(it.Hatsuon)]);
            lines.push([start.toFixed(2), who, serif]);
        } else if (type === 'TextItem') {
            clipName = str(it.Text) || short;
            details.push(['Text', str(it.Text)]);
        } else if (file) clipName = file.split(/[\\/]/).pop() || short;
        else if (type === 'TachieItem') clipName = `${short}: ${str(it.CharacterName)}`;
        if (file) details.push(['File', file]);
        details.push(['Frames', `${num(it.Frame)} + ${num(it.Length)}`], ['Layer', String(layer)]);
        if (it.IsHidden === true) details.push(['Hidden', 'yes']);
        let tr = layers.get(layer);
        if (!tr) {
            tr = newTrack(`Layer ${layer + 1}`, kind);
            layers.set(layer, tr);
        }
        if (count++ < MAX_CLIPS) tr.clips.push({ start, length: len, name: clipName, kind, details: details.filter(([, v]) => v) });
    }
    const tracks = [...layers.entries()].sort((a, b) => a[0] - b[0]).map(([, t]) => t);
    for (const t of tracks) {
        t.clips.sort((a, b) => a.start - b.start);
        t.kind = dominantKind(t.clips, t.kind);
    }
    const meta: [string, string][] = [['Frame rate', `${fps} fps`], ['Size', `${num(info.Width)}x${num(info.Height)}`], ['Sample rate', `${num(info.Hz)} Hz`], ['Length', `${(num(tl.Length) / fps).toFixed(2)} s`]];
    return { timeline: { name, tracks, markers: [], offset: 0, meta }, meta };
}

export function parseYmmp(text: string): ProjectModel {
    const model = emptyModel('YukkuriMovieMaker 4 project', text);
    const root: unknown = JSON.parse(text.replace(/^\uFEFF/, ''));
    if (!isObj(root)) throw new Error('ymmp: not a JSON object');
    // Newer files hold several timelines; older ones a single Timeline.
    const list: Json[] = Array.isArray(root.Timelines) ? root.Timelines.filter(isObj) : isObj(root.Timeline) ? [root.Timeline] : [];
    if (list.length === 0) throw new Error('ymmp: no Timeline');
    const lines: string[][] = [];
    const media = new Set<string>();
    list.forEach((tl, i) => {
        const { timeline, meta } = readTimeline(tl, str(tl.Name) || `Timeline ${i + 1}`, lines, media);
        model.timelines.push(timeline);
        if (i === 0) model.meta.push(...meta);
    });
    lines.sort((a, b) => Number(a[0]) - Number(b[0]));
    if (lines.length) model.tables.push({ title: 'Voice lines', columns: ['Time (s)', 'Character', 'Serif'], rows: lines });
    model.media = [...media];
    return model;
}
