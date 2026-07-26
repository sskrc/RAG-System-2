import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, ChevronDown, ChevronRight, ListTree, Loader2 } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';

// Viewer for Apple property lists (.plist), both XML and binary (bplist00).
// The binary parser is self-contained: bplist-parser on npm requires Node's
// fs at module load and cannot run in the browser.

interface PlistPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
}

type PlistValue = null | boolean | number | string | PlistValue[] | { [key: string]: PlistValue };

// ── Binary plist (bplist00) ─────────────────────────────────────────────────

const parseBinaryPlist = (buffer: ArrayBuffer): PlistValue => {
    const bytes = new Uint8Array(buffer);
    const view = new DataView(buffer);
    const magic = new TextDecoder('ascii').decode(bytes.subarray(0, 8));
    if (!magic.startsWith('bplist0')) throw new Error('Not a binary plist');

    // Trailer: last 32 bytes
    const trailerOffset = buffer.byteLength - 32;
    const offsetSize = view.getUint8(trailerOffset + 6);
    const objectRefSize = view.getUint8(trailerOffset + 7);
    const numObjects = Number(view.getBigUint64(trailerOffset + 8));
    const topObject = Number(view.getBigUint64(trailerOffset + 16));
    const offsetTableOffset = Number(view.getBigUint64(trailerOffset + 24));

    const readUIntAt = (offset: number, size: number): number => {
        let value = 0;
        for (let i = 0; i < size; i++) {
            value = value * 256 + bytes[offset + i];
        }
        return value;
    };

    const offsetTable: number[] = [];
    for (let i = 0; i < numObjects; i++) {
        offsetTable.push(readUIntAt(offsetTableOffset + i * offsetSize, offsetSize));
    }

    const parseObject = (index: number, depth: number): PlistValue => {
        if (depth > 64) return '(too deep)';
        const offset = offsetTable[index];
        const marker = bytes[offset];
        const type = marker >> 4;
        const info = marker & 0x0f;

        const readLength = (): { length: number; start: number } => {
            if (info !== 0x0f) return { length: info, start: offset + 1 };
            // Length follows as an int object
            const intMarker = bytes[offset + 1];
            const intSize = 1 << (intMarker & 0x0f);
            return { length: readUIntAt(offset + 2, intSize), start: offset + 2 + intSize };
        };

        switch (type) {
            case 0x0: // null / bool / fill
                if (info === 0x08) return false;
                if (info === 0x09) return true;
                return null;
            case 0x1: { // int
                const size = 1 << info;
                if (size === 8) {
                    return Number(view.getBigInt64(offset + 1));
                }
                let value = 0;
                for (let i = 0; i < size; i++) value = value * 256 + bytes[offset + 1 + i];
                return value;
            }
            case 0x2: { // real
                const size = 1 << info;
                if (size === 4) return view.getFloat32(offset + 1);
                if (size === 8) return view.getFloat64(offset + 1);
                return null;
            }
            case 0x3: { // date: seconds since 2001-01-01
                const seconds = view.getFloat64(offset + 1);
                return new Date((seconds + 978307200) * 1000).toISOString();
            }
            case 0x4: { // data
                const { length, start } = readLength();
                const hex = Array.from(bytes.subarray(start, start + Math.min(length, 64)))
                    .map(b => b.toString(16).padStart(2, '0')).join(' ');
                return `<data ${length} bytes${length > 64 ? '' : ''}: ${hex}${length > 64 ? '…' : ''}>`;
            }
            case 0x5: { // ASCII string
                const { length, start } = readLength();
                return new TextDecoder('ascii').decode(bytes.subarray(start, start + length));
            }
            case 0x6: { // UTF-16BE string
                const { length, start } = readLength();
                let out = '';
                for (let i = 0; i < length; i++) {
                    out += String.fromCharCode(view.getUint16(start + i * 2));
                }
                return out;
            }
            case 0x8: { // UID
                const size = info + 1;
                return `<uid ${readUIntAt(offset + 1, size)}>`;
            }
            case 0xa: { // array
                const { length, start } = readLength();
                const items: PlistValue[] = [];
                for (let i = 0; i < length; i++) {
                    items.push(parseObject(readUIntAt(start + i * objectRefSize, objectRefSize), depth + 1));
                }
                return items;
            }
            case 0xc: { // set
                const { length, start } = readLength();
                const items: PlistValue[] = [];
                for (let i = 0; i < length; i++) {
                    items.push(parseObject(readUIntAt(start + i * objectRefSize, objectRefSize), depth + 1));
                }
                return items;
            }
            case 0xd: { // dict
                const { length, start } = readLength();
                const result: Record<string, PlistValue> = {};
                for (let i = 0; i < length; i++) {
                    const keyRef = readUIntAt(start + i * objectRefSize, objectRefSize);
                    const valueRef = readUIntAt(start + (length + i) * objectRefSize, objectRefSize);
                    const key = parseObject(keyRef, depth + 1);
                    result[typeof key === 'string' ? key : String(key)] = parseObject(valueRef, depth + 1);
                }
                return result;
            }
            default:
                return `<unknown type 0x${type.toString(16)}>`;
        }
    };

    return parseObject(topObject, 0);
};

// ── XML plist ───────────────────────────────────────────────────────────────

const parseXmlPlistNode = (el: Element): PlistValue => {
    switch (el.tagName.toLowerCase()) {
        case 'dict': {
            const result: Record<string, PlistValue> = {};
            const children = Array.from(el.children);
            for (let i = 0; i < children.length - 1; i += 2) {
                if (children[i].tagName.toLowerCase() !== 'key') continue;
                result[children[i].textContent || ''] = parseXmlPlistNode(children[i + 1]);
            }
            return result;
        }
        case 'array':
            return Array.from(el.children).map(parseXmlPlistNode);
        case 'string':
            return el.textContent || '';
        case 'integer':
        case 'real':
            return Number(el.textContent || '0');
        case 'true':
            return true;
        case 'false':
            return false;
        case 'date':
            return el.textContent || '';
        case 'data':
            return `<data: ${(el.textContent || '').trim().slice(0, 80)}>`;
        default:
            return el.textContent || null;
    }
};

const parseXmlPlist = (text: string): PlistValue => {
    const doc = new DOMParser().parseFromString(text, 'text/xml');
    if (doc.getElementsByTagName('parsererror').length > 0) throw new Error('Invalid XML plist');
    const root = doc.documentElement;
    if (root.tagName.toLowerCase() !== 'plist' || !root.firstElementChild) throw new Error('Not a plist document');
    return parseXmlPlistNode(root.firstElementChild);
};

// ── Tree rendering ──────────────────────────────────────────────────────────

const PlistNode: React.FC<{ data: PlistValue; label: string; isRoot?: boolean }> = ({ data, label, isRoot }) => {
    const [expanded, setExpanded] = useState(isRoot || false);
    const isObject = data !== null && typeof data === 'object';

    if (!isObject) {
        return (
            <div style={{ display: 'flex', gap: '8px', paddingLeft: '16px', margin: '2px 0' }}>
                <span style={{ color: '#9cdcfe' }}>{label}:</span>
                <span style={{ color: typeof data === 'string' ? '#ce9178' : '#b5cea8', wordBreak: 'break-all' }}>
                    {typeof data === 'string' ? `"${data}"` : String(data)}
                </span>
            </div>
        );
    }

    const isArray = Array.isArray(data);
    return (
        <div style={{ margin: '2px 0' }}>
            <div
                onClick={() => setExpanded(!expanded)}
                style={{ display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer', color: '#569cd6' }}
            >
                {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                <span style={{ color: '#9cdcfe' }}>{label}:</span>
                <span style={{ color: '#888', fontSize: '11px' }}>
                    {isArray ? `Array(${(data as PlistValue[]).length})` : 'Dict'}
                </span>
            </div>
            {expanded && (
                <div style={{ borderLeft: '1px solid #444', marginLeft: '7px', paddingLeft: '8px' }}>
                    {Object.entries(data as Record<string, PlistValue>).map(([key, value]) => (
                        <PlistNode key={key} label={key} data={value} />
                    ))}
                </div>
            )}
        </div>
    );
};

const PlistPreview: React.FC<PlistPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [data, setData] = useState<PlistValue | undefined>(undefined);
    const [format, setFormat] = useState<'binary' | 'xml'>('xml');

    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setError(null);
        setData(undefined);

        (async () => {
            try {
                const res = await fetch(buildContentUrl(fileUuid, shareToken));
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const buffer = await res.arrayBuffer();
                if (cancelled) return;

                const head = new TextDecoder('ascii').decode(new Uint8Array(buffer, 0, Math.min(8, buffer.byteLength)));
                if (head.startsWith('bplist0')) {
                    setFormat('binary');
                    setData(parseBinaryPlist(buffer));
                } else {
                    setFormat('xml');
                    setData(parseXmlPlist(new TextDecoder('utf-8').decode(buffer)));
                }
            } catch (e) {
                if (!cancelled) setError(e instanceof Error ? e.message : String(e));
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();

        return () => { cancelled = true; };
    }, [fileUuid, shareToken]);

    if (loading) {
        return (
            <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '12px', color: 'var(--text-muted)', background: '#1e1e2e' }}>
                <Loader2 size={24} className="animate-spin" />
                <span>{t('preview.loadingPreview')}</span>
            </div>
        );
    }

    if (error || data === undefined) {
        return (
            <div style={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '12px', color: 'var(--text-muted)', background: '#1e1e2e', padding: '24px', textAlign: 'center' }}>
                <AlertCircle size={32} />
                <span>{error || t('preview.plist.parseError', 'plist を解析できませんでした')}</span>
            </div>
        );
    }

    return (
        <div style={{ height: '100%', display: 'flex', flexDirection: 'column', background: '#252526' }}>
            <div style={{ flexShrink: 0, display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 16px', borderBottom: '1px solid rgba(255,255,255,0.1)', background: '#1e1e2e', color: '#fff' }}>
                <ListTree size={16} />
                <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{filename}</span>
                <span style={{ color: 'var(--text-muted)', fontSize: '12px', flexShrink: 0 }}>
                    {format === 'binary'
                        ? t('preview.plist.binaryFormat', 'バイナリ形式')
                        : t('preview.plist.xmlFormat', 'XML 形式')}
                </span>
            </div>
            <div style={{ flex: 1, overflowY: 'auto', padding: '16px', fontFamily: 'var(--font-mono)', fontSize: '13px', color: '#ccc' }}>
                <PlistNode data={data} label="root" isRoot />
            </div>
        </div>
    );
};

export default PlistPreview;
