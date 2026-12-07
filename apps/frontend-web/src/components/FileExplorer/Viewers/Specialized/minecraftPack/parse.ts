// Minecraft Bedrock packages: .mcpack (one resource, behavior, skin or world-template pack), .mcaddon
// (several packs, each a folder or a nested .mcpack) and .mcworld (a world: `level.dat`, `levelname.txt`,
// the icon, `db/` with the chunks). All are zip files; what is read is each pack's manifest.json
// (name, version, modules, dependencies), its icon, and the world's level.dat.

import { unzipSync } from 'fflate';
import { FormatError } from '../devArtifact/model';
import { parseNbt, nbtTree } from '../gameAsset/nbt';
import type { TreeNode } from '../gameAsset/report';
import { parseBedrockLevel } from './bedrockNbt';

export interface Pack {
    path: string;
    name: string;
    description: string;
    uuid: string;
    version: string;
    modules: Array<{ type: string; uuid: string; version: string }>;
    dependencies: Array<{ id: string; version: string }>;
    minEngine: string;
    authors: string;
    icon?: Uint8Array;
}

export interface McDoc {
    kind: 'world' | 'pack' | 'addon';
    packs: Pack[];
    levelName: string;
    level: TreeNode | null;
    levelNote: string;
    worldIcon?: Uint8Array;
    files: Array<{ name: string; size: number }>;
    totalFiles: number;
}

const MAX_NESTED = 64 * 1024 * 1024;
const MAX_FILES_LISTED = 400;
const WANTED = /(^|\/)(manifest\.json|pack_icon\.png|world_icon\.jpe?g|level\.dat|levelname\.txt|texts\/en_US\.lang)$|\.(mcpack|zip)$/i;

/** manifest.json may carry comments; Bedrock accepts them. */
function stripComments(s: string): string {
    let out = '';
    let inStr = false;
    for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (inStr) {
            out += c;
            if (c === '\\') out += s[++i] ?? '';
            else if (c === '"') inStr = false;
        } else if (c === '"') { inStr = true; out += c; }
        else if (c === '/' && s[i + 1] === '/') { while (i < s.length && s[i] !== '\n') i++; out += '\n'; }
        else if (c === '/' && s[i + 1] === '*') { const e = s.indexOf('*/', i + 2); i = e < 0 ? s.length : e + 1; }
        else out += c;
    }
    return out.replace(/,(\s*[}\]])/g, '$1');
}

const versionText = (v: unknown): string => (Array.isArray(v) ? v.join('.') : typeof v === 'string' ? v : '');
const text = (v: unknown): string => (typeof v === 'string' ? v : '');

function readLang(bytes: Uint8Array | undefined): Map<string, string> {
    const m = new Map<string, string>();
    if (!bytes) return m;
    for (const line of new TextDecoder('utf-8').decode(bytes).split(/\r?\n/)) {
        const i = line.indexOf('=');
        if (i > 0 && !line.startsWith('#')) m.set(line.slice(0, i).trim(), line.slice(i + 1).replace(/\t+#.*$/, '').trim());
    }
    return m;
}

function packFrom(path: string, files: Record<string, Uint8Array>, dir: string): Pack | null {
    let j: Record<string, unknown>;
    try { j = JSON.parse(stripComments(new TextDecoder('utf-8').decode(files[path]))) as Record<string, unknown>; } catch { return null; }
    const header = (j.header ?? {}) as Record<string, unknown>;
    const lang = readLang(files[`${dir}texts/en_US.lang`]);
    const tr = (s: string): string => lang.get(s) ?? s;
    const modules = (Array.isArray(j.modules) ? j.modules : []) as Array<Record<string, unknown>>;
    const deps = (Array.isArray(j.dependencies) ? j.dependencies : []) as Array<Record<string, unknown>>;
    const meta = (j.metadata ?? {}) as Record<string, unknown>;
    return {
        path,
        name: tr(text(header.name)) || path,
        description: tr(text(header.description)),
        uuid: text(header.uuid) || text(header.pack_id),
        version: versionText(header.version),
        minEngine: versionText(header.min_engine_version),
        modules: modules.map(m => ({ type: text(m.type), uuid: text(m.uuid), version: versionText(m.version) })),
        dependencies: deps.map(d => ({ id: text(d.uuid) || text(d.module_name), version: versionText(d.version) })),
        authors: Array.isArray(meta.authors) ? meta.authors.filter(a => typeof a === 'string').join(', ') : '',
        icon: files[`${dir}pack_icon.png`],
    };
}

function packsOf(files: Record<string, Uint8Array>): Pack[] {
    const out: Pack[] = [];
    for (const path of Object.keys(files)) {
        if (!/(^|\/)manifest\.json$/i.test(path)) continue;
        const dir = path.slice(0, path.length - 'manifest.json'.length);
        const p = packFrom(path, files, dir);
        if (p) out.push(p);
    }
    return out;
}

export function parseMinecraft(bytes: Uint8Array, filename: string, truncated: boolean): McDoc {
    if (truncated) throw new FormatError('tooBig');
    const all: Array<{ name: string; size: number }> = [];
    let files: Record<string, Uint8Array>;
    try {
        files = unzipSync(bytes, {
            filter: f => {
                if (!f.name.endsWith('/')) all.push({ name: f.name, size: f.originalSize });
                return WANTED.test(f.name) && f.originalSize <= MAX_NESTED;
            },
        });
    } catch {
        throw new FormatError('notZip');
    }
    const lower = filename.toLowerCase();
    const kind = lower.endsWith('.mcworld') ? 'world' : lower.endsWith('.mcaddon') ? 'addon' : 'pack';
    const packs = packsOf(files);
    // An add-on may hold its packs as nested .mcpack files.
    for (const [name, data] of Object.entries(files)) {
        if (!/\.(mcpack|zip)$/i.test(name)) continue;
        try {
            const inner = unzipSync(data, { filter: f => /(^|\/)(manifest\.json|pack_icon\.png|texts\/en_US\.lang)$/i.test(f.name) && f.originalSize <= 8 * 1024 * 1024 });
            for (const p of packsOf(inner)) packs.push({ ...p, path: `${name} › ${p.path}` });
        } catch { /* not a pack */ }
    }
    let level: TreeNode | null = null;
    let levelNote = '';
    const levelPath = Object.keys(files).find(n => /(^|\/)level\.dat$/i.test(n));
    if (levelPath) {
        const data = files[levelPath];
        try {
            // Bedrock states the length of what follows in its 8-byte header; Java's is gzip, or NBT straight away.
            const bedrock = data.length >= 12 && new DataView(data.buffer, data.byteOffset, data.byteLength).getInt32(4, true) === data.length - 8;
            if (!bedrock) {
                const { name, root } = parseNbt(data);
                level = nbtTree(name, root);
                levelNote = 'java';
            } else {
                const r = parseBedrockLevel(data);
                level = r.root;
                levelNote = `bedrock ${r.version}`;
            }
        } catch (e) { levelNote = e instanceof FormatError ? `error ${e.code}` : 'error'; }
    }
    const name = files[Object.keys(files).find(n => /(^|\/)levelname\.txt$/i.test(n)) ?? ''];
    const iconPath = Object.keys(files).find(n => /(^|\/)world_icon\.jpe?g$/i.test(n));
    if (kind === 'pack' && packs.length === 0 && !levelPath) throw new FormatError('noManifest');
    return {
        kind, packs, level, levelNote,
        levelName: name ? new TextDecoder('utf-8').decode(name).trim() : '',
        worldIcon: iconPath ? files[iconPath] : undefined,
        files: all.slice(0, MAX_FILES_LISTED), totalFiles: all.length,
    };
}
