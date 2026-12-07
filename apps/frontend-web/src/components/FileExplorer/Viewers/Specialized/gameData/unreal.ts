// Unreal: `.uasset` / `.umap` (the package summary, the name, import and export tables, and the
// editor's thumbnail when the package has one) and the JSON of `.uproject` / `.uplugin`.

import { fail, readAll, sizeText, utf8, view, type Io } from '../gameAsset/binary';
import { kv, table } from '../gameAsset/report';
import type { GamePicture, GameReport, GameSection } from './types';

const TAG = 0x9e2a83c1;
const FILTER_EDITOR_ONLY = 0x80000000;
const SUMMARY_BYTES = 64 * 1024;
const MAX_ROWS = 20000;

const PACKAGE_FLAGS: [number, string][] = [
    [0x00000001, 'NewlyCreated'], [0x00000004, 'ClientOptional'], [0x00000008, 'ServerSideOnly'], [0x00000010, 'CompiledIn'],
    [0x00000100, 'AllowDownload'], [0x00000200, 'Cooked'], [0x00000400, 'DisallowLazyLoading'], [0x00002000, 'PlayInEditor'],
    [0x00080000, 'EditorOnly'], [0x00100000, 'UnversionedProperties'], [0x80000000, 'FilterEditorOnly'],
];

class Cursor {
    p = 0;
    private d: DataView;
    constructor(private b: Uint8Array) { this.d = view(b); }
    need(n: number): void { if (this.p + n > this.b.length) fail('summary cut short'); }
    i32(): number { this.need(4); const v = this.d.getInt32(this.p, true); this.p += 4; return v; }
    u32(): number { this.need(4); const v = this.d.getUint32(this.p, true); this.p += 4; return v; }
    skip(n: number): void { this.need(n); this.p += n; }
    fstring(): string {
        const len = this.i32();
        if (len === 0) return '';
        if (len > 4096 || len < -4096) fail('bad string');
        if (len > 0) { this.need(len); const s = String.fromCharCode(...this.b.subarray(this.p, this.p + len - 1)); this.p += len; return s; }
        const n = -len;
        this.need(n * 2);
        let s = '';
        for (let i = 0; i < n - 1; i++) s += String.fromCharCode(this.d.getUint16(this.p + i * 2, true));
        this.p += n * 2;
        return s;
    }
}

interface Summary {
    legacy: number; ue4: number; ue5: number; licensee: number; total: number; folder: string; flags: number;
    nameCount: number; nameOffset: number; exportCount: number; exportOffset: number; importCount: number; importOffset: number;
    dependsOffset: number; thumbnailOffset: number; customVersions: number;
}

function readSummary(b: Uint8Array): Summary {
    const c = new Cursor(b);
    if (c.u32() !== TAG) fail('not an Unreal package');
    const legacy = c.i32();
    if (legacy > -5 || legacy < -12) fail(`unsupported legacy version ${legacy}`);
    if (legacy !== -4) c.i32();
    const ue4 = c.i32();
    const ue5 = legacy <= -8 ? c.i32() : 0;
    const licensee = c.i32();
    let total = 0;
    if (ue5 >= 1016) { c.skip(20); total = c.i32(); }
    const customCount = c.i32();
    if (customCount < 0 || customCount > 2000) fail('bad custom version table');
    c.skip(customCount * 20);
    if (ue5 < 1016) total = c.i32();
    const folder = c.fstring();
    const flags = c.u32();
    const nameCount = c.i32(), nameOffset = c.i32();
    if (ue5 >= 1008) { c.i32(); c.i32(); }
    if (!(flags & FILTER_EDITOR_ONLY) && ue4 >= 516) c.fstring();
    if (ue4 >= 459) { c.i32(); c.i32(); }
    const exportCount = c.i32(), exportOffset = c.i32(), importCount = c.i32(), importOffset = c.i32(), dependsOffset = c.i32();
    if (ue4 >= 384) { c.i32(); c.i32(); }
    if (ue4 >= 510) c.i32();
    const thumbnailOffset = c.i32();
    return { legacy, ue4, ue5, licensee, total, folder, flags, nameCount, nameOffset, exportCount, exportOffset, importCount, importOffset, dependsOffset, thumbnailOffset, customVersions: customCount };
}

/** A UE4 object version, as the engine release that wrote it (the last version of each release, from `ObjectVersion.h`). */
function engineOf(ue4: number, ue5: number): string {
    if (ue5) return ue5 >= 1016 ? 'UE 5.5 or later' : ue5 >= 1012 ? 'UE 5.3 to 5.4' : ue5 >= 1008 ? 'UE 5.2' : ue5 >= 1004 ? 'UE 5.1' : 'UE 5.0';
    if (ue4 >= 522) return 'UE 4.26 to 4.27';
    if (ue4 >= 518) return 'UE 4.23 to 4.25';
    if (ue4 >= 516) return 'UE 4.20 to 4.22';
    if (ue4 >= 514) return 'UE 4.17 to 4.19';
    if (ue4 >= 510) return 'UE 4.15 to 4.16';
    if (ue4 >= 504) return 'UE 4.12 to 4.14';
    return 'UE 4.11 or earlier';
}

const plausible = (offset: number, count: number, size: number): boolean => count > 0 && offset > 0 && offset < size;

export async function describeUnrealPackage(io: Io): Promise<GameReport> {
    const head = await io.read(0, Math.min(io.size, SUMMARY_BYTES));
    const s = readSummary(head);
    const sections: GameSection[] = [];
    const flagNames = PACKAGE_FLAGS.filter(([bit]) => (s.flags & bit) !== 0).map(([, n]) => n);

    // Names.
    const names: string[] = [];
    if (plausible(s.nameOffset, s.nameCount, io.size)) {
        const limit = Math.min(s.nameCount, MAX_ROWS);
        const end = s.importOffset > s.nameOffset ? s.importOffset : s.exportOffset > s.nameOffset ? s.exportOffset : io.size;
        const area = await io.read(s.nameOffset, Math.min(io.size, Math.max(s.nameOffset + 64, end), s.nameOffset + 64 * 1024 * 1024));
        const c = new Cursor(area);
        try {
            for (let i = 0; i < limit; i++) { names.push(c.fstring()); if (s.ue4 >= 504) c.skip(4); }
        } catch { /* the names read so far are shown */ }
    }
    const nameAt = (idx: number): string => names[idx] ?? `#${idx}`;

    // Imports and exports: the stride is the table's own length over its count, which holds for every engine version.
    const tables = async (offset: number, count: number, next: number): Promise<{ b: Uint8Array; stride: number } | null> => {
        if (!plausible(offset, count, io.size)) return null;
        const end = next > offset ? next : io.size;
        const stride = Math.floor((end - offset) / count);
        if (stride < 28 || stride > 512) return null;
        const n = Math.min(count, MAX_ROWS);
        return { b: await io.read(offset, offset + n * stride), stride };
    };
    const after = (offset: number): number => [s.nameOffset, s.importOffset, s.exportOffset, s.dependsOffset, s.thumbnailOffset].filter((o) => o > offset).reduce((m, o) => Math.min(m, o), io.size);
    const imp = await tables(s.importOffset, s.importCount, after(s.importOffset));
    const imports: { cls: string; name: string; outer: number }[] = [];
    if (imp) {
        const d = view(imp.b);
        for (let o = 0; o + imp.stride <= imp.b.length; o += imp.stride) {
            imports.push({ cls: nameAt(d.getInt32(o + 8, true)), outer: d.getInt32(o + 16, true), name: nameAt(d.getInt32(o + 20, true)) });
        }
    }
    const exp = await tables(s.exportOffset, s.exportCount, after(s.exportOffset));
    const exports: { cls: number; name: string; size: number }[] = [];
    if (exp) {
        const d = view(exp.b);
        const sizeAt = s.ue4 >= 508 ? 28 : 24;
        for (let o = 0; o + exp.stride <= exp.b.length; o += exp.stride) {
            exports.push({ cls: d.getInt32(o, true), name: nameAt(d.getInt32(o + 16, true)), size: exp.stride >= sizeAt + 8 ? d.getInt32(o + sizeAt, true) : 0 });
        }
    }
    const className = (idx: number): string => idx < 0 ? (imports[-idx - 1]?.name ?? '?') : idx > 0 ? (exports[idx - 1]?.name ?? '?') : 'Class';

    // The editor's thumbnails.
    const pictures: GamePicture[] = [];
    if (plausible(s.thumbnailOffset, 1, io.size) && s.thumbnailOffset + 4 < io.size) {
        try {
            const area = await io.read(s.thumbnailOffset, Math.min(io.size, s.thumbnailOffset + 4096));
            const c = new Cursor(area);
            const count = c.i32();
            for (let i = 0; i < Math.min(count, 8) && count > 0; i++) {
                const cls = c.fstring(), path = c.fstring(), at = c.i32();
                if (at <= 0 || at + 12 > io.size) continue;
                const h = view(await io.read(at, at + 12));
                const size = h.getInt32(8, true);
                if (size <= 0 || size > 8 * 1024 * 1024 || at + 12 + size > io.size) continue;
                const bytes = await io.read(at + 12, at + 12 + size);
                const mime = bytes[0] === 0x89 ? 'image/png' : bytes[0] === 0xff ? 'image/jpeg' : '';
                if (mime) pictures.push({ caption: `${cls} ${path}`.trim(), encoded: { mime, bytes } });
            }
        } catch { /* a package without a readable thumbnail table has none */ }
    }

    sections.push(kv(undefined, [
        ['format', `Unreal package, legacy version ${s.legacy}`], ['engine', engineOf(s.ue4, s.ue5)],
        ['object version', s.ue5 ? `UE4 ${s.ue4} / UE5 ${s.ue5}` : `UE4 ${s.ue4}`], ['licensee version', s.licensee || ''],
        ['folder name', s.folder], ['package flags', flagNames.join(', ') || `0x${(s.flags >>> 0).toString(16)}`],
        ['header size', sizeText(s.total)], ['file size', sizeText(io.size)], ['custom versions', s.customVersions],
        ['names', s.nameCount], ['imports', s.importCount], ['exports', s.exportCount],
    ]));
    if (pictures.length) sections.push({ kind: 'pictures', title: 'thumbnail', pictures });
    if (exports.length) sections.push(table('exports', ['name', 'class', 'size'], exports.map((e) => [e.name, className(e.cls), e.size > 0 ? sizeText(e.size) : ''])));
    if (imports.length) sections.push(table('imports', ['name', 'class', 'outer'], imports.map((e) => [e.name, e.cls, e.outer < 0 ? (imports[-e.outer - 1]?.name ?? '') : ''])));
    if (names.length) sections.push(table('names', ['#', 'name'], names.map((n, i) => [String(i), n])));
    return { summary: `${s.exportCount} exports · ${s.nameCount} names`, sections, note: pictures.length ? 'drawNote' : 'noThumb' };
}

/** `.uproject` / `.uplugin`: a JSON file read for its modules and plugin references. */
export async function describeUnrealJson(io: Io, filename: string): Promise<GameReport> {
    const text = utf8(await readAll(io, 4 * 1024 * 1024)).replace(/^\uFEFF/, '');
    let j: Record<string, unknown>;
    try { j = JSON.parse(text) as Record<string, unknown>; } catch { return fail('not valid JSON'); }
    const str = (k: string): string => (typeof j[k] === 'string' || typeof j[k] === 'number' ? String(j[k]) : '');
    const plugin = filename.toLowerCase().endsWith('.uplugin');
    const list = (k: string): Record<string, unknown>[] => (Array.isArray(j[k]) ? (j[k] as unknown[]).filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null) : []);
    const cell = (o: Record<string, unknown>, k: string): string => (o[k] === undefined ? '' : typeof o[k] === 'object' ? JSON.stringify(o[k]) : String(o[k]));
    const modules = list('Modules'), plugins = list('Plugins');
    const sections: GameSection[] = [kv(undefined, plugin
        ? [['friendly name', str('FriendlyName')], ['version', str('VersionName') || str('Version')], ['description', str('Description')], ['category', str('Category')],
            ['created by', str('CreatedBy')], ['engine version', str('EngineVersion')], ['can contain content', cell(j, 'CanContainContent')], ['installed', cell(j, 'Installed')], ['beta', cell(j, 'IsBetaVersion')]]
        : [['engine association', str('EngineAssociation')], ['description', str('Description')], ['category', str('Category')], ['file version', str('FileVersion')], ['modules', modules.length], ['plugins', plugins.length],
            ['target platforms', Array.isArray(j.TargetPlatforms) ? (j.TargetPlatforms as unknown[]).join(', ') : '']])];
    if (modules.length) sections.push(table('modules', ['name', 'type', 'loading phase', 'platforms'], modules.map((m) => [cell(m, 'Name'), cell(m, 'Type'), cell(m, 'LoadingPhase'), cell(m, 'PlatformAllowList') || cell(m, 'WhitelistPlatforms')])));
    if (plugins.length) sections.push(table('plugins', ['name', 'enabled', 'optional'], plugins.map((m) => [cell(m, 'Name'), cell(m, 'Enabled'), cell(m, 'Optional')])));
    return { summary: plugin ? 'Unreal plugin' : 'Unreal project', sections, source: text };
}
