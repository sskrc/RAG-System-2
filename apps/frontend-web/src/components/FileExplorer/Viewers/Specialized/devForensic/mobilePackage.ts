import { Bin } from './bin';
import { pbFields } from './proto';
import { parseBinaryPlist, type PlistValue } from '../../Code/binaryPlist';

// What an Android or iOS app package says about itself, read from the files inside
// it: an APK's binary AndroidManifest.xml (AXML) with its label and icon looked up in
// resources.arsc, an AAB's protobuf manifest, an IPA's Info.plist. The archive viewer
// shows it above the listing. Everything here is a best effort: a package whose
// manifest cannot be read is listed as before.

interface MobilePackageInfo {
    name?: string;
    version?: string;
    identifier?: string;
    sdk?: string;
    permissions?: string[];
    icon?: { bytes: Uint8Array; mime: string };
}

interface ListedEntry { name: string; is_dir: boolean; size: number }

/** A larger manifest or resource table than this is not fetched. */
const MAX_FETCH = 24 * 1024 * 1024;

const normalized = (name: string) => name.replace(/^\/+/, '');
const ext = (filename: string) => filename.toLowerCase().split('.').pop() ?? '';

/** Whether the archive viewer reads this package's manifest here (the others are text, in archivePackageInfo.ts). */
export const isMobilePackage = (filename: string): boolean => ['apk', 'aab', 'ipa'].includes(ext(filename));

// --- string pools (AXML and resources.arsc) ------------------------------------

class StringPool {
    readonly count: number;
    private readonly cache = new Map<number, string>();
    constructor(private readonly d: Bin, private readonly at: number) {
        this.count = d.u32(at + 8);
    }
    get(i: number): string {
        if (i < 0 || i >= this.count) return '';
        let s = this.cache.get(i);
        if (s !== undefined) return s;
        const d = this.d;
        const utf8 = (d.u32(this.at + 16) & 0x100) !== 0;
        const base = this.at + d.u32(this.at + 20) + d.u32(this.at + 28 + i * 4);
        if (!d.has(base, 2)) return '';
        if (utf8) {
            let p = base;
            if (d.u8(p) & 0x80) p += 2; else p += 1;
            let blen = d.u8(p);
            if (blen & 0x80) { blen = ((blen & 0x7f) << 8) | d.u8(p + 1); p += 2; } else p += 1;
            s = new TextDecoder().decode(d.b.subarray(p, p + blen));
        } else {
            let len = d.u16(base);
            let p = base + 2;
            if (len & 0x8000) { len = ((len & 0x7fff) << 16) | d.u16(p); p += 2; }
            s = d.utf16(p, len * 2);
        }
        this.cache.set(i, s);
        return s;
    }
}

// --- binary AndroidManifest.xml -------------------------------------------------

interface Attr { name: string; value: string; ref?: number }
interface Tag { name: string; attrs: Attr[] }

function parseAxml(bytes: Uint8Array): Tag[] {
    const d = new Bin(bytes);
    if (bytes.length < 16 || d.u16(0) !== 0x0003) throw new Error('axml');
    let p = d.u16(2);
    let pool: StringPool | null = null;
    const tags: Tag[] = [];
    while (d.has(p, 8)) {
        const type = d.u16(p);
        const size = d.u32(p + 4);
        if (size < 8) break;
        if (type === 0x0001) pool = new StringPool(d, p);
        else if (type === 0x0102 && pool) {
            const count = d.u16(p + 28);
            const attrs: Attr[] = [];
            for (let i = 0; i < count; i++) {
                const a = p + 36 + i * 20;
                if (!d.has(a, 20)) break;
                const raw = d.i32(a + 8);
                const dataType = d.u8(a + 15);
                const data = d.u32(a + 16);
                let value: string;
                if (raw >= 0) value = pool.get(raw);
                else if (dataType === 0x03) value = pool.get(data);
                else if (dataType === 0x12) value = data ? 'true' : 'false';
                else if (dataType === 0x10) value = String(data | 0);
                else if (dataType === 0x11) value = `0x${data.toString(16)}`;
                else if (dataType === 0x01) value = `@0x${data.toString(16)}`;
                else value = String(data);
                attrs.push({ name: pool.get(d.i32(a + 4)), value, ref: dataType === 0x01 && raw < 0 ? data : undefined });
            }
            tags.push({ name: pool.get(d.i32(p + 20)), attrs });
        }
        p += size;
    }
    return tags;
}

// --- resources.arsc, only as far as a label and an icon need ---------------------

interface Candidate { density: number; neutral: boolean; kind: number; data: number }

/** The string pool and the entries of the app's package (id 0x7f). */
function openArsc(bytes: Uint8Array): { strings: StringPool; entries: (id: number) => Candidate[] } | null {
    const d = new Bin(bytes);
    if (bytes.length < 12 || d.u16(0) !== 0x0002) return null;
    let strings: StringPool | null = null;
    const byType = new Map<number, Array<{ at: number; neutral: boolean; density: number }>>();
    let p = d.u16(2);
    while (d.has(p, 8)) {
        const type = d.u16(p);
        const hsize = d.u16(p + 2);
        const size = d.u32(p + 4);
        if (size < 8) break;
        if (type === 0x0001 && !strings) strings = new StringPool(d, p);
        else if (type === 0x0200 && d.u32(p + 8) === 0x7f) {
            let q = p + hsize;
            const end = p + size;
            while (d.has(q, 8) && q < end) {
                const qt = d.u16(q);
                const qs = d.u32(q + 4);
                if (qs < 8) break;
                if (qt === 0x0201) {
                    const id = d.u8(q + 8);
                    const cfg = q + 20;
                    const neutral = d.u32(cfg + 4) === 0 && d.u32(cfg + 8) === 0 && d.u16(cfg + 14) === 0;
                    const list = byType.get(id) ?? [];
                    list.push({ at: q, neutral, density: d.u16(cfg + 14) });
                    byType.set(id, list);
                }
                q += qs;
            }
        }
        p += size;
    }
    if (!strings) return null;
    return {
        strings,
        entries: (resId: number): Candidate[] => {
            const out: Candidate[] = [];
            for (const t of byType.get((resId >>> 16) & 0xff) ?? []) {
                const flags = d.u8(t.at + 9);
                const count = d.u32(t.at + 12);
                const entriesStart = d.u32(t.at + 16);
                const index = resId & 0xffff;
                if (flags & 1 || index >= count) continue;
                const off = d.u32(t.at + d.u16(t.at + 2) + index * 4);
                if (off === 0xffffffff) continue;
                const e = t.at + entriesStart + off;
                if (!d.has(e, 16) || d.u16(e + 2) & 1) continue;
                out.push({ density: t.density, neutral: t.neutral, kind: d.u8(e + 11), data: d.u32(e + 12) });
            }
            return out;
        },
    };
}

type Arsc = NonNullable<ReturnType<typeof openArsc>>;

function resolveString(arsc: Arsc, id: number, wantFile: boolean, depth = 0): string | null {
    const found = arsc.entries(id);
    if (wantFile) found.sort((a, b) => b.density - a.density);
    else found.sort((a, b) => Number(b.neutral) - Number(a.neutral));
    for (const c of found) {
        if (c.kind === 0x03) {
            const s = arsc.strings.get(c.data);
            if (wantFile && !/\.(png|webp|jpe?g)$/i.test(s)) continue;
            return s;
        }
        if (c.kind === 0x01 && depth < 3) {
            const next = resolveString(arsc, c.data, wantFile, depth + 1);
            if (next) return next;
        }
    }
    return null;
}

// --- AAB: the manifest is a protobuf XmlNode ---------------------------------------

function parseProtoManifest(b: Uint8Array): Tag[] {
    const tags: Tag[] = [];
    const text = (s: number, e: number) => new TextDecoder().decode(b.subarray(s, e));
    const element = (s: number, e: number): void => {
        const tag: Tag = { name: '', attrs: [] };
        tags.push(tag);
        const kids: Array<[number, number]> = [];
        pbFields(b, s, e, (f, w, _v, ps, pe) => {
            if (w !== 2) return;
            if (f === 3) tag.name = text(ps, pe);
            else if (f === 4) {
                const a: Attr = { name: '', value: '' };
                pbFields(b, ps, pe, (af, aw, av, as, ae) => {
                    if (af === 2 && aw === 2) a.name = text(as, ae);
                    else if (af === 3 && aw === 2) a.value = text(as, ae);
                    else if (af === 5 && aw === 0) a.ref = av;
                });
                tag.attrs.push(a);
            } else if (f === 5) kids.push([ps, pe]);
        });
        for (const [ks, ke] of kids) pbFields(b, ks, ke, (f, w, _v, ps, pe) => { if (f === 1 && w === 2) element(ps, pe); });
    };
    pbFields(b, 0, b.length, (f, w, _v, ps, pe) => { if (f === 1 && w === 2) element(ps, pe); });
    return tags;
}

// --- putting it together -------------------------------------------------------------

type Fetch = (name: string) => Promise<Uint8Array | null>;

function androidInfo(tags: Tag[]): MobilePackageInfo {
    const attr = (tag: string, name: string) => tags.find(t => t.name === tag)?.attrs.find(a => a.name === name);
    const manifest = tags.find(t => t.name === 'manifest');
    const info: MobilePackageInfo = {
        identifier: manifest?.attrs.find(a => a.name === 'package')?.value,
        version: attr('manifest', 'versionName')?.value,
    };
    const code = attr('manifest', 'versionCode')?.value;
    if (code) info.version = info.version ? `${info.version} (${code})` : code;
    const min = attr('uses-sdk', 'minSdkVersion')?.value;
    const target = attr('uses-sdk', 'targetSdkVersion')?.value;
    if (min || target) info.sdk = `${min ?? '?'} / ${target ?? '?'}`;
    info.permissions = tags.filter(t => t.name === 'uses-permission').map(t => t.attrs.find(a => a.name === 'name')?.value ?? '').filter(Boolean);
    return info;
}

const IMAGE_MIME: Record<string, string> = { png: 'image/png', webp: 'image/webp', jpg: 'image/jpeg', jpeg: 'image/jpeg' };
const mimeOf = (name: string) => IMAGE_MIME[ext(name)] ?? 'image/png';

/** The largest launcher-like image in the listing, when the manifest's own icon cannot be resolved. */
function guessIcon(files: ListedEntry[]): string | null {
    const pick = files
        .filter(f => /(?:^|\/)(?:res|Payload)\/.*(?:ic_launcher(?:_round|_foreground)?|AppIcon[^/]*)\.(?:png|webp)$/i.test(normalized(f.name)) && !/^[^/]*\/?.*\/(?:drawable|mipmap)-anydpi/.test(f.name))
        .sort((a, b) => b.size - a.size)[0];
    return pick ? pick.name : null;
}

/** An app package's name, version, identifier, permissions and icon, or null when none can be read. */
export async function readMobilePackage(filename: string, entries: readonly ListedEntry[], fetchEntry: Fetch): Promise<MobilePackageInfo | null> {
    const files = entries.filter(e => !e.is_dir);
    const find = (re: RegExp) => files.find(e => re.test(normalized(e.name)) && e.size <= MAX_FETCH);
    const get = async (e: ListedEntry | undefined) => (e ? fetchEntry(e.name) : null);
    const kind = ext(filename);
    let info: MobilePackageInfo = {};
    let iconName: string | null = null;
    if (kind === 'apk' || kind === 'aab') {
        const manifest = find(kind === 'apk' ? /^AndroidManifest\.xml$/ : /^base\/manifest\/AndroidManifest\.xml$/);
        const bytes = await get(manifest);
        if (!bytes) return null;
        const tags = kind === 'apk' ? parseAxml(bytes) : parseProtoManifest(bytes);
        info = androidInfo(tags);
        const app = tags.find(t => t.name === 'application');
        const label = app?.attrs.find(a => a.name === 'label');
        const icon = app?.attrs.find(a => a.name === 'icon');
        if (label && !label.ref) info.name = label.value;
        let arsc: Arsc | null = null;
        if (kind === 'apk' && (label?.ref || icon?.ref)) {
            const raw = await get(find(/^resources\.arsc$/));
            arsc = raw ? openArsc(raw) : null;
        }
        if (arsc && label?.ref) info.name = resolveString(arsc, label.ref, false) ?? undefined;
        if (arsc && icon?.ref) iconName = resolveString(arsc, icon.ref, true);
        if (!iconName || !files.some(f => normalized(f.name) === iconName)) iconName = guessIcon(files);
        if (!info.name) info.name = info.identifier;
    } else {
        const plist = find(/^Payload\/[^/]+\.app\/Info\.plist$/);
        const bytes = await get(plist);
        if (!bytes) return null;
        let value: PlistValue | null = null;
        try {
            if (bytes[0] === 0x62) value = parseBinaryPlist(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
            else value = plistFromXml(new TextDecoder().decode(bytes));
        } catch {
            return null;
        }
        const dict = value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
        if (!dict) return null;
        const s = (k: string) => (typeof dict[k] === 'string' ? (dict[k] as string) : typeof dict[k] === 'number' ? String(dict[k]) : undefined);
        info = {
            name: s('CFBundleDisplayName') ?? s('CFBundleName'),
            identifier: s('CFBundleIdentifier'),
            version: [s('CFBundleShortVersionString'), s('CFBundleVersion') ? `(${s('CFBundleVersion')})` : undefined].filter(Boolean).join(' ') || undefined,
            sdk: s('MinimumOSVersion') ? `iOS ${s('MinimumOSVersion')}` : undefined,
        };
        // An iOS icon is a PNG in Apple's CgBI form, which a browser cannot draw: only a plain PNG is shown.
        iconName = null;
    }
    if (iconName) {
        const bytes = await get(files.find(f => f.name === iconName));
        // CgBI PNGs carry a `CgBI` chunk right after the signature.
        if (bytes && !(bytes[12] === 0x43 && bytes[13] === 0x67 && bytes[14] === 0x42 && bytes[15] === 0x49)) info.icon = { bytes, mime: mimeOf(iconName) };
    }
    return info.name || info.identifier ? info : null;
}

/** A property list in XML form, as the plain values it holds. */
function plistFromXml(text: string): PlistValue {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    const read = (el: Element | null): PlistValue => {
        if (!el) return null;
        switch (el.tagName) {
            case 'dict': {
                const out: { [key: string]: PlistValue } = {};
                const kids = Array.from(el.children);
                for (let i = 0; i + 1 < kids.length; i += 2) out[kids[i].textContent ?? ''] = read(kids[i + 1]);
                return out;
            }
            case 'array': return Array.from(el.children).map(read);
            case 'string': return el.textContent ?? '';
            case 'integer': case 'real': return Number(el.textContent);
            case 'true': return true;
            case 'false': return false;
            default: return el.textContent ?? '';
        }
    };
    return read(doc.querySelector('plist > *'));
}
