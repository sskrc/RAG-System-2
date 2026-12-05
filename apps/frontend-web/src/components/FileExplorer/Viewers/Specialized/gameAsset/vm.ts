// Virtual machine descriptions: OVF (XML), OVA (a tar with an OVF in it),
// VMware .vmx, VirtualBox .vbox, and the header of a Hyper-V .vhdx.

import { cstr, fail, hex, readAll, sizeText, utf8, view, type Io } from './binary';
import { kv, table, type Report, type Section } from './report';

const MAX_XML = 16 * 1024 * 1024;

const xmlDoc = (text: string, root: string): Document => {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (!doc.documentElement || doc.documentElement.localName !== root) fail(`not an XML document with a <${root}> root`);
    return doc;
};

/** An attribute by its local name, whatever namespace prefix the file uses (`ovf:id`). */
const attr = (el: Element, name: string): string => {
    for (const a of Array.from(el.attributes)) if (a.localName === name) return a.value;
    return '';
};
const kids = (el: Element, name: string): Element[] => Array.from(el.getElementsByTagNameNS('*', name));
const childText = (el: Element, name: string): string => kids(el, name)[0]?.textContent?.trim() ?? '';

const RESOURCE_TYPES: Record<string, string> = {
    '3': 'CPU', '4': 'Memory', '5': 'IDE controller', '6': 'SCSI controller', '7': 'FC HBA', '8': 'iSCSI HBA', '9': 'IB HCA', '10': 'Ethernet adapter',
    '11': 'Other storage', '14': 'Floppy', '15': 'CD drive', '16': 'DVD drive', '17': 'Disk', '20': 'SATA controller', '23': 'USB controller', '24': 'Graphics', '35': 'Sound',
};

function ovfReport(text: string, files: [string, string][] = []): Report {
    const doc = xmlDoc(text, 'Envelope');
    const root = doc.documentElement;
    const sections: Section[] = [];
    const system = kids(root, 'VirtualSystem')[0];
    const os = system ? kids(system, 'OperatingSystemSection')[0] : undefined;
    sections.push(kv(undefined, [
        ['name', system ? childText(system, 'Name') || attr(system, 'id') : ''], ['OS', os ? childText(os, 'Description') : ''],
        ['OS type', os ? attr(os, 'osType') : ''], ['OS id', os ? attr(os, 'id') : ''],
        ['product', childText(root, 'Product')], ['version', childText(root, 'Version')], ['vendor', childText(root, 'Vendor')],
    ]));
    const items = system ? kids(system, 'Item') : [];
    if (items.length) {
        sections.push(table('virtual hardware', ['type', 'name', 'quantity', 'detail'], items.map((it) => {
            const t = childText(it, 'ResourceType');
            const sub = childText(it, 'ResourceSubType');
            const unit = childText(it, 'AllocationUnits');
            const q = childText(it, 'VirtualQuantity');
            return [RESOURCE_TYPES[t] ?? t, childText(it, 'ElementName'), q ? `${q}${t === '4' && unit ? ` (${unit})` : ''}` : '', [sub, childText(it, 'Connection'), childText(it, 'HostResource'), childText(it, 'Address')].filter(Boolean).join(' / ')];
        })));
    }
    const disks = kids(root, 'Disk');
    if (disks.length) {
        sections.push(table('disks', ['id', 'capacity', 'format', 'file'], disks.map((d) => {
            const cap = attr(d, 'capacity'), unit = attr(d, 'capacityAllocationUnits');
            return [attr(d, 'diskId'), `${cap}${unit ? ` (${unit})` : ''}`, attr(d, 'format').replace(/^.*\//, ''), attr(d, 'fileRef')];
        })));
    }
    const nets = kids(root, 'Network');
    if (nets.length) sections.push(table('networks', ['name', 'description'], nets.map((n) => [attr(n, 'name'), childText(n, 'Description')])));
    const refs = kids(root, 'File');
    if (refs.length) sections.push(table('files', ['id', 'file', 'size'], refs.map((f) => [attr(f, 'id'), attr(f, 'href'), attr(f, 'size')])));
    if (files.length) sections.push(table('archive', ['file', 'size'], files));
    const cpu = items.find((i) => childText(i, 'ResourceType') === '3');
    const mem = items.find((i) => childText(i, 'ResourceType') === '4');
    return { summary: `OVF / ${cpu ? childText(cpu, 'VirtualQuantity') + ' vCPU' : ''} ${mem ? childText(mem, 'VirtualQuantity') + ' ' + childText(mem, 'AllocationUnits') : ''}`.trim(), sections, source: text };
}

export async function describeOvf(io: Io): Promise<Report> {
    return ovfReport(utf8(await readAll(io, MAX_XML)));
}

/** OVA: walk the tar headers (never the data), read the .ovf, list the rest. */
export async function describeOva(io: Io): Promise<Report> {
    const files: [string, string][] = [];
    let ovf: Uint8Array | null = null;
    let pos = 0;
    for (let i = 0; i < 2000 && pos + 512 <= io.size; i++) {
        const h = await io.read(pos, pos + 512);
        if (h.length < 512 || h.every((x) => x === 0)) break;
        const name = (cstr(h, 345, 155) ? cstr(h, 345, 155) + '/' : '') + cstr(h, 0, 100);
        const size = parseInt(cstr(h, 124, 12).trim() || '0', 8);
        if (!Number.isFinite(size)) fail('not a tar archive');
        if (h[156] === 0x30 || h[156] === 0) {
            files.push([name, sizeText(size)]);
            if (/\.ovf$/i.test(name) && size <= MAX_XML) ovf = await io.read(pos + 512, pos + 512 + size);
        }
        pos += 512 + Math.ceil(size / 512) * 512;
    }
    if (!files.length) fail('not a tar archive (an OVA is a tar)');
    if (!ovf) return { summary: `OVA / ${files.length} files`, sections: [table('archive', ['file', 'size'], files)] };
    const r = ovfReport(utf8(ovf), files);
    return { ...r, summary: r.summary.replace(/^OVF/, 'OVA') };
}

/** `.vmx`: `key = "value"` lines, with the settings people look for first. */
export function describeVmx(text: string): Report {
    const rows: [string, string][] = [];
    for (const raw of text.split(/\r\n|\r|\n/)) {
        const m = /^\s*([^#=\s][^=]*?)\s*=\s*"?(.*?)"?\s*$/.exec(raw);
        if (m) rows.push([m[1], m[2]]);
    }
    if (!rows.length) fail('no key = value lines');
    const get = (k: string) => rows.find(([x]) => x.toLowerCase() === k.toLowerCase())?.[1];
    const disks = rows.filter(([k]) => /^(scsi|sata|ide|nvme)\d+:\d+\.filename$/i.test(k));
    const nets = rows.filter(([k]) => /^ethernet\d+\.(connectiontype|virtualdev)$/i.test(k));
    const sections: Section[] = [kv(undefined, [['name', get('displayName')], ['guest OS', get('guestOS')], ['memory (MB)', get('memsize')], ['CPUs', get('numvcpus')], ['cores per socket', get('cpuid.coresPerSocket')], ['hardware version', get('virtualHW.version')], ['firmware', get('firmware')], ['UUID', get('uuid.bios')]])];
    if (disks.length) sections.push(table('drives', ['slot', 'file'], disks.map(([k, v]) => [k.replace(/\.filename$/i, ''), v])));
    if (nets.length) sections.push(table('network', ['setting', 'value'], nets));
    sections.push(table('all settings', ['key', 'value'], rows));
    return { summary: `VMX / ${get('displayName') ?? ''} / ${rows.length} settings`, sections, source: text };
}

export function describeVbox(text: string): Report {
    const doc = xmlDoc(text, 'VirtualBox');
    const root = doc.documentElement;
    const machine = kids(root, 'Machine')[0];
    if (!machine) fail('no <Machine> element');
    const hw = kids(machine, 'Hardware')[0];
    const cpu = hw ? kids(hw, 'CPU')[0] : undefined;
    const mem = hw ? kids(hw, 'Memory')[0] : undefined;
    const display = hw ? kids(hw, 'Display')[0] : undefined;
    const sections: Section[] = [kv(undefined, [
        ['name', machine.getAttribute('name')], ['OS type', machine.getAttribute('OSType')], ['uuid', machine.getAttribute('uuid')],
        ['version', root.getAttribute('version')], ['CPUs', cpu?.getAttribute('count') ?? '1'], ['RAM (MB)', mem?.getAttribute('RAMSize')], ['video RAM (MB)', display?.getAttribute('VRAMSize')],
        ['graphics', display?.getAttribute('controller')],
    ])];
    const adapters = hw ? kids(hw, 'Adapter') : [];
    if (adapters.length) {
        sections.push(table('network adapters', ['slot', 'enabled', 'type', 'MAC', 'attached to'], adapters.map((a) => {
            const mode = Array.from(a.children).find((c) => ['NAT', 'BridgedInterface', 'InternalNetwork', 'HostOnlyInterface', 'GenericDriver', 'NATNetwork'].includes(c.localName));
            return [a.getAttribute('slot') ?? '', a.getAttribute('enabled') ?? 'true', a.getAttribute('type') ?? '', a.getAttribute('MACAddress') ?? '', mode ? `${mode.localName}${mode.getAttribute('name') ? ' ' + mode.getAttribute('name') : ''}` : ''];
        })));
    }
    const media = new Map<string, string>();
    for (const m of [...kids(root, 'HardDisk'), ...kids(root, 'Image')]) {
        const uuid = (m.getAttribute('uuid') ?? '').replace(/[{}]/g, '');
        if (uuid && m.getAttribute('location')) media.set(uuid, m.getAttribute('location') ?? '');
    }
    const storage = kids(machine, 'StorageController');
    if (storage.length) {
        const rows: string[][] = [];
        for (const sc of storage) {
            for (const ad of kids(sc, 'AttachedDevice')) {
                const img = kids(ad, 'Image')[0];
                const uuid = (img?.getAttribute('uuid') ?? '').replace(/[{}]/g, '');
                rows.push([sc.getAttribute('name') ?? '', sc.getAttribute('type') ?? '', `${ad.getAttribute('port') ?? ''}:${ad.getAttribute('device') ?? ''}`, ad.getAttribute('type') ?? '', media.get(uuid) ?? uuid]);
            }
        }
        sections.push(table('storage', ['controller', 'type', 'port:device', 'kind', 'medium'], rows));
    }
    const hardDisks = kids(root, 'HardDisk').filter((d) => d.getAttribute('location'));
    if (hardDisks.length) sections.push(table('hard disks', ['location', 'format', 'type'], hardDisks.map((d) => [d.getAttribute('location') ?? '', d.getAttribute('format') ?? '', d.getAttribute('type') ?? 'Normal'])));
    return { summary: `VirtualBox / ${machine.getAttribute('name') ?? ''}`, sections, source: text };
}

// ───────────────────────── VHDX ─────────────────────────

/** A GUID as text: the first three fields are little endian. */
const guid = (b: Uint8Array, o: number): string => {
    const v = view(b);
    const h = (n: number, w: number) => n.toString(16).padStart(w, '0');
    return `${h(v.getUint32(o, true), 8)}-${h(v.getUint16(o + 4, true), 4)}-${h(v.getUint16(o + 6, true), 4)}-${hex(b[o + 8], 2)}${hex(b[o + 9], 2)}-${Array.from(b.subarray(o + 10, o + 16), (x) => hex(x, 2)).join('')}`.toLowerCase();
};

const GUID_METADATA = '8b7ca206-4790-4b9a-b8fe-575f050f886e';
const META: Record<string, string> = {
    'caf08a8b-6ee2-4d23-96ef-d63c7c3b8ba5': 'params', '2fa54224-cd1b-4876-b211-5dbed83bf4b8': 'size', '8141bf1d-a96f-4709-ba47-f233a8faab5f': 'logical',
    'cda348c7-445d-4471-9cc9-e9885251c556': 'physical', 'beca12ab-b2e6-4523-93ef-c309e000c746': 'id',
};

export async function describeVhdx(io: Io): Promise<Report> {
    const head = await io.read(0, 256 * 1024);
    if (head.length < 192 * 1024 + 64 || cstr(head, 0, 8) !== 'vhdxfile') fail('not a VHDX (no "vhdxfile" signature)');
    const v = view(head);
    const creator = new TextDecoder('utf-16le').decode(head.subarray(8, 8 + 512)).replace(/\0.*$/s, '');
    const headers = [64 * 1024, 128 * 1024].map((o) => ({ ok: cstr(head, o, 4) === 'head', seq: cstr(head, o, 4) === 'head' ? Number(v.getBigUint64(o + 8, true)) : -1, version: v.getUint16(o + 66, true) }));
    const rt = 192 * 1024;
    if (cstr(head, rt, 4) !== 'regi') fail('no region table');
    const count = Math.min(v.getUint32(rt + 8, true), 2047);
    let metaAt = 0, metaLen = 0;
    for (let i = 0; i < count; i++) {
        const e = rt + 16 + i * 32;
        if (e + 32 > head.length) break;
        if (guid(head, e) === GUID_METADATA) { metaAt = Number(v.getBigUint64(e + 16, true)); metaLen = v.getUint32(e + 24, true); }
    }
    const info: Record<string, string> = {};
    if (metaAt && metaLen) {
        const meta = await io.read(metaAt, metaAt + Math.min(metaLen, 1 << 20));
        const mv = view(meta);
        if (cstr(meta, 0, 8) === 'metadata') {
            const n = Math.min(mv.getUint16(10, true), 2047);
            for (let i = 0; i < n; i++) {
                const e = 32 + i * 32;
                if (e + 32 > meta.length) break;
                const key = META[guid(meta, e)];
                const off = mv.getUint32(e + 16, true), len = mv.getUint32(e + 20, true);
                if (!key || off + len > meta.length) continue;
                if (key === 'params') {
                    const flags = mv.getUint32(off + 4, true);
                    info.blockSize = sizeText(mv.getUint32(off, true));
                    info.dynamic = flags & 1 ? 'fixed (blocks allocated)' : 'dynamic';
                    info.parent = flags & 2 ? 'differencing disk (has a parent)' : 'no';
                } else if (key === 'size') info.virtualSize = sizeText(Number(mv.getBigUint64(off, true)));
                else if (key === 'logical') info.logical = `${mv.getUint32(off, true)} bytes`;
                else if (key === 'physical') info.physical = `${mv.getUint32(off, true)} bytes`;
                else if (key === 'id') info.id = guid(meta, off);
            }
        }
    }
    return {
        summary: `VHDX / ${info.virtualSize ?? '?'}`,
        sections: [kv(undefined, [
            ['creator', creator], ['virtual size', info.virtualSize], ['block size', info.blockSize], ['type', info.dynamic], ['parent', info.parent],
            ['logical sector', info.logical], ['physical sector', info.physical], ['disk id', info.id], ['file size', sizeText(io.size)],
            ['header 1', headers[0].ok ? `sequence ${headers[0].seq}` : 'invalid'], ['header 2', headers[1].ok ? `sequence ${headers[1].seq}` : 'invalid'], ['VHDX version', String(Math.max(headers[0].version, headers[1].version))],
        ])],
    };
}
