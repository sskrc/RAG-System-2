import { DccError, emptyDoc, type DccDoc, type MotionCurve, type TreeNode } from './types';

// Live2D Cubism 3+ JSON: `.model3.json` (what the model is made of: the moc,
// the textures, expressions, motions) and `.motion3.json` (parameter curves,
// sampled for a chart). The `.moc3` itself needs Cubism Core and is not read.

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');

function parse(bytes: Uint8Array): Json {
    let value: unknown;
    try {
        value = JSON.parse(new TextDecoder('utf-8').decode(bytes));
    } catch {
        throw new DccError('Not valid JSON');
    }
    if (!isObject(value)) throw new DccError('Not a Live2D file');
    return value;
}

export function parseLive2dModel(bytes: Uint8Array): DccDoc {
    const json = parse(bytes);
    const refs = json.FileReferences;
    if (!isObject(refs)) throw new DccError('Not a Live2D model file');
    const doc = emptyDoc('Live2D Cubism');
    doc.fields.push({ key: 'version', value: text(json.Version) });
    if (refs.Moc) doc.fields.push({ key: 'moc', value: text(refs.Moc) });
    for (const [k, key] of [['Physics', 'physics'], ['Pose', 'pose'], ['DisplayInfo', 'displayInfo'], ['UserData', 'userData']] as const) {
        if (refs[k]) doc.fields.push({ key, value: text(refs[k]) });
    }
    const textures = list(refs.Textures).map(text).filter(Boolean);
    doc.fields.push({ key: 'textures', value: String(textures.length) });
    const expressions = list(refs.Expressions).filter(isObject).map((e) => `${text(e.Name)}  (${text(e.File)})`);
    doc.fields.push({ key: 'expressions', value: String(expressions.length) });
    const motionGroups: TreeNode[] = [];
    let motions = 0;
    if (isObject(refs.Motions)) {
        for (const [group, items] of Object.entries(refs.Motions)) {
            const children = list(items).filter(isObject).map((m) => ({
                label: text(m.File),
                detail: [m.FadeInTime !== undefined ? `in ${text(m.FadeInTime)}s` : '', m.FadeOutTime !== undefined ? `out ${text(m.FadeOutTime)}s` : ''].filter(Boolean).join(' / ') || undefined,
            }));
            motions += children.length;
            motionGroups.push({ label: group || '-', detail: String(children.length), children });
        }
    }
    doc.fields.push({ key: 'motions', value: String(motions) });
    const hitAreas = list(json.HitAreas).filter(isObject).map((h) => `${text(h.Name)}  (${text(h.Id)})`);
    const groups = list(json.Groups).filter(isObject).map((g) => `${text(g.Name)}: ${list(g.Ids).map(text).join(', ')}`);
    doc.lists = [
        { key: 'textures', items: textures },
        { key: 'expressions', items: expressions },
        { key: 'hitAreas', items: hitAreas },
        { key: 'groups', items: groups },
    ].filter((l) => l.items.length > 0);
    if (motionGroups.length > 0) doc.tree = { title: 'live2dMotions', nodes: motionGroups };
    doc.text = new TextDecoder('utf-8').decode(bytes);
    doc.notes.push({ key: 'live2dMoc' });
    return doc;
}

const SAMPLES_PER_BEZIER = 16;

function curveOf(target: string, id: string, segments: number[]): MotionCurve {
    const points: [number, number][] = [];
    if (segments.length >= 2) {
        let t0 = segments[0];
        let v0 = segments[1];
        points.push([t0, v0]);
        let i = 2;
        while (i < segments.length) {
            const type = segments[i];
            if (type === 1 && i + 6 < segments.length) {
                const [t1, v1, t2, v2, t3, v3] = segments.slice(i + 1, i + 7);
                for (let s = 1; s <= SAMPLES_PER_BEZIER; s++) {
                    const u = s / SAMPLES_PER_BEZIER;
                    const w = 1 - u;
                    const a = w * w * w;
                    const b = 3 * w * w * u;
                    const c = 3 * w * u * u;
                    const d = u * u * u;
                    points.push([a * t0 + b * t1 + c * t2 + d * t3, a * v0 + b * v1 + c * v2 + d * v3]);
                }
                t0 = t3;
                v0 = v3;
                i += 7;
            } else if ((type === 0 || type === 2 || type === 3) && i + 2 < segments.length) {
                const t1 = segments[i + 1];
                const v1 = segments[i + 2];
                // stepped holds the old value until the new time; inverse stepped jumps first
                if (type === 2) points.push([t1, v0]);
                if (type === 3) points.push([t0, v1]);
                points.push([t1, v1]);
                t0 = t1;
                v0 = v1;
                i += 3;
            } else {
                break;
            }
        }
    }
    return { id, target, points };
}

export function parseLive2dMotion(bytes: Uint8Array): DccDoc {
    const json = parse(bytes);
    const meta = json.Meta;
    if (!isObject(meta) || !Array.isArray(json.Curves)) throw new DccError('Not a Live2D motion file');
    const doc = emptyDoc('Live2D Cubism');
    doc.fields.push({ key: 'version', value: text(json.Version) });
    doc.fields.push({ key: 'duration', value: `${text(meta.Duration)} s` });
    doc.fields.push({ key: 'fps', value: text(meta.Fps) });
    doc.fields.push({ key: 'loop', value: meta.Loop ? 'yes' : 'no' });
    doc.fields.push({ key: 'curves', value: text(meta.CurveCount) || String(json.Curves.length) });
    if (meta.TotalPointCount !== undefined) doc.fields.push({ key: 'points', value: text(meta.TotalPointCount) });
    const curves = json.Curves.filter(isObject).map((c) => curveOf(text(c.Target), text(c.Id), list(c.Segments).filter((n): n is number => typeof n === 'number')));
    doc.curves = curves.filter((c) => c.points.length > 0);
    const byTarget = new Map<string, TreeNode[]>();
    for (const c of curves) {
        const items = byTarget.get(c.target) ?? [];
        items.push({ label: c.id });
        byTarget.set(c.target, items);
    }
    doc.tree = { title: 'live2dCurves', nodes: [...byTarget].map(([label, children]) => ({ label, detail: String(children.length), children })) };
    return doc;
}
