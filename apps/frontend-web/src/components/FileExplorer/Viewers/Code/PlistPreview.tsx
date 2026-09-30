import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronRight, ListTree } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';
import { parseBinaryPlist, type PlistValue } from './binaryPlist';

// Viewer for Apple property lists (.plist), both XML and binary (bplist00).
// The binary parser lives in binaryPlist.ts, where it can be tested against
// crafted files.

interface PlistPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
}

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
            <div className="vw-code vw-scroll" style={{ flex: 1, overflowY: 'auto', padding: 'var(--space-6)' }}>
                <PlistNode data={data} label="root" isRoot />
            </div>
        </div>
    );
};

export default PlistPreview;
