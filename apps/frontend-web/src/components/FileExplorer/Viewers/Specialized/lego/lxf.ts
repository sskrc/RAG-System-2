// LEGO Digital Designer's LXFML: the bricks of a model with their materials and positions.
//   <Bricks><Brick designID="3001"><Part designID="3001" materials="23,0"><Bone transformation="a..i,x,y,z"/>
// LDD measures in 0.8 (a stud) and 0.96 (a brick's height); LDraw in 20 and 24 LDU, so one LDD unit is 25 LDU.
// LDD has no build steps in the file, so the whole model is a single step.

import type { LegoModel, Ref } from './model';

export class LxfmlError extends Error {
    constructor(public code: 'NOT_LXFML') {
        super(code);
    }
}

const LDU_PER_LDD = 25;
const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1] as const;

export function parseLxfml(xml: string, picture: Uint8Array | null, fileName: string): LegoModel {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    const root = doc.documentElement;
    if (!root || root.localName.toLowerCase() !== 'lxfml' || doc.getElementsByTagName('parsererror').length > 0) throw new LxfmlError('NOT_LXFML');

    const refs: Ref[] = [];
    for (const part of Array.from(doc.getElementsByTagName('Part'))) {
        const design = part.getAttribute('designID');
        if (!design) continue;
        const color = Number((part.getAttribute('materials') ?? '').split(',')[0]);
        const bone = part.getElementsByTagName('Bone')[0];
        const t = (bone?.getAttribute('transformation') ?? '').split(',').map(Number);
        const [x, y, z] = t.length >= 12 && t.every(Number.isFinite) ? t.slice(9, 12) : [0, 0, 0];
        // LDD is right-handed with Y up, LDraw with Y down: y and z change sign.
        refs.push({
            part: design, color: Number.isFinite(color) ? color : 0, m: IDENTITY,
            x: x * LDU_PER_LDD, y: -y * LDU_PER_LDD, z: -z * LDU_PER_LDD, sub: null,
        });
    }

    const meta: Array<[string, string]> = [];
    const attr = (el: Element | undefined, name: string) => el?.getAttribute(name) ?? '';
    const app = doc.getElementsByTagName('Application')[0];
    if (app) meta.push(['Application', `${attr(app, 'name')} ${attr(app, 'versionMajor')}.${attr(app, 'versionMinor')}`.trim()]);
    const author = attr(doc.getElementsByTagName('Author')[0], 'name');
    if (author) meta.push(['Author', author]);
    const descriptions = Array.from(doc.getElementsByTagName('Description'));
    const description = descriptions.find((d) => d.getAttribute('lang') === 'en') ?? descriptions[0];
    if (description?.textContent?.trim()) meta.push(['Description', description.textContent.trim()]);
    const categories = Array.from(doc.getElementsByTagName('Category')).map((c) => c.getAttribute('category')).filter(Boolean);
    if (categories.length) meta.push(['Category', categories.join(', ')]);
    const set = doc.getElementsByTagName('BrickSet')[0];
    if (set?.getAttribute('version')) meta.push(['BrickSet', attr(set, 'version')]);
    meta.push(['LXFML', `${attr(root, 'versionMajor')}.${attr(root, 'versionMinor')}`]);

    const title = root.getAttribute('name') || fileName.replace(/\.[^.]+$/, '');
    return {
        format: 'lxfml', colorSpace: 'ldd', title, meta,
        subs: [{ name: title, title, meta: [], steps: refs.length ? [{ refs }] : [], shapeLines: 0 }],
        source: null, picture, notes: ['noSteps'],
    };
}
