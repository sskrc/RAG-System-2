import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronRight, ListTree } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';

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

/**
 * One row of the tree.
 *
 * A plist is the file speaking, so the spans below name a SYNTAX ROLE and
 * never a color: the key is an attribute, a string value is a string, and
 * everything else printed through `String()` (numbers, booleans, null, the
 * `<data …>` and `<uid …>` placeholders the parsers synthesise) is a
 * literal. That is the same split the hand-written VS Code Dark+ literals
 * made, only now it has a light half as well.
 */
const PlistNode: React.FC<{ data: PlistValue; label: string; isRoot?: boolean }> = ({ data, label, isRoot }) => {
    const [expanded, setExpanded] = useState(isRoot || false);
    const isObject = data !== null && typeof data === 'object';

    if (!isObject) {
        return (
            <div style={{ display: 'flex', gap: 'var(--space-4)', paddingLeft: 'var(--space-6)', margin: 'var(--space-1) 0' }}>
                <span className="vw-syn-key">{label}:</span>
                <span className={typeof data === 'string' ? 'vw-syn-string' : 'vw-syn-number'} style={{ wordBreak: 'break-all' }}>
                    {typeof data === 'string' ? `"${data}"` : String(data)}
                </span>
            </div>
        );
    }

    const isArray = Array.isArray(data);
    return (
        <div style={{ margin: 'var(--space-1) 0' }}>
            <div
                onClick={() => setExpanded(!expanded)}
                className="vw-syn-keyword"
                style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', cursor: 'pointer' }}
            >
                {/* The role here is the chevron's: both spans set their own, so
                    the only thing the row's color reaches is the disclosure
                    triangle, which stood at the tag/keyword color before. */}
                {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                <span className="vw-syn-key">{label}:</span>
                {/* "Array(3)" / "Dict" is the viewer annotating the tree rather
                    than anything the plist contains, which is why it takes the
                    comment role instead of one of the value roles. A later
                    reader could just as well argue for `--text-muted`; the two
                    sit within a shade of each other in both themes. */}
                <span className="vw-syn-comment" style={{ fontSize: 'var(--text-2)' }}>
                    {isArray ? `Array(${(data as PlistValue[]).length})` : 'Dict'}
                </span>
            </div>
            {expanded && (
                <div className="vw-tree-children">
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
                const res = await apiFetch(buildContentUrl(fileUuid, shareToken));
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
            <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>
        );
    }

    if (error || data === undefined) {
        return (
            <StatusPane tone="error">{error || t('preview.plist.parseError', 'plist を解析できませんでした')}</StatusPane>
        );
    }

    return (
        <div className="vw-shell">
            <div className="vw-bar">
                <ListTree size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">
                    {format === 'binary'
                        ? t('preview.plist.binaryFormat', 'バイナリ形式')
                        : t('preview.plist.xmlFormat', 'XML 形式')}
                </span>
            </div>
            {/* `.vw-code` supplies the mono face and the plain ink the syntax
                roles sit in; the size stays at the reading step this viewer
                chose rather than the denser one the class defaults to, because
                the tree is the whole content here and not a listing beside it. */}
            <div className="vw-code vw-scroll" style={{ flex: 1, overflowY: 'auto', padding: 'var(--space-6)', fontSize: 'var(--text-3)' }}>
                <PlistNode data={data} label="root" isRoot />
            </div>
        </div>
    );
};

export default PlistPreview;
