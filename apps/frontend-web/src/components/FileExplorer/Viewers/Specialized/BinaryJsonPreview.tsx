import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Braces, ChevronDown, ChevronRight } from 'lucide-react';
import { apiFetch } from '../../../../lib/api';
import { formatSize } from '../../../../utils/fileUtils';
import StatusPane from '../../../common/StatusPane';
import ViewModeTabs from '../Common/ViewModeTabs';
import { useContentUrl } from '../Common/ShareContext';
import { Special, Tagged } from './binaryJson/common';
import styles from './BinaryJsonPreview.module.css';

// MessagePack / CBOR / BSON / UBJSON as a collapsible tree of the decoded value
// (or as JSON text). The decoders are in binaryJson/; what JSON has no word for
// (bytes, dates, big integers, tagged values) is shown as what it is.

interface BinaryJsonPreviewProps {
    fileUuid: string;
    filename: string;
    fileSizeBytes?: number;
    shareToken?: string;
}

const MAX_FILE_BYTES = 128 * 1024 * 1024;
const CHILD_STEP = 200;
const TEXT_LIMIT = 4_000_000;

const hexPreview = (b: Uint8Array, max = 32): string => {
    let s = '';
    for (let i = 0; i < Math.min(b.length, max); i++) s += b[i].toString(16).padStart(2, '0');
    return b.length > max ? `${s}…` : s;
};

type Kind = 'array' | 'object' | 'tagged' | null;

const kindOf = (v: unknown): Kind => {
    if (Array.isArray(v)) return 'array';
    if (v instanceof Tagged) return 'tagged';
    if (v && typeof v === 'object' && !(v instanceof Date) && !(v instanceof Uint8Array) && !(v instanceof Special)) return 'object';
    return null;
};

function leafText(v: unknown): { text: string; cls: string } {
    if (v === null) return { text: 'null', cls: 'vw-syn-keyword' };
    if (v === undefined) return { text: 'undefined', cls: 'vw-syn-keyword' };
    if (typeof v === 'string') return { text: JSON.stringify(v.length > 2000 ? `${v.slice(0, 2000)}…` : v), cls: 'vw-syn-string' };
    if (typeof v === 'number') return { text: String(v), cls: 'vw-syn-number' };
    if (typeof v === 'bigint') return { text: `${v}n`, cls: 'vw-syn-number' };
    if (typeof v === 'boolean') return { text: String(v), cls: 'vw-syn-keyword' };
    if (v instanceof Date) return { text: Number.isNaN(v.getTime()) ? 'Invalid Date' : v.toISOString(), cls: 'vw-syn-type' };
    if (v instanceof Uint8Array) return { text: `<${v.length} bytes> ${hexPreview(v)}`, cls: 'vw-syn-type' };
    if (v instanceof Special) return { text: v.text ? `${v.kind}(${v.text})` : v.kind, cls: 'vw-syn-type' };
    return { text: String(v), cls: '' };
}

const Node: React.FC<{ label: string; value: unknown; open?: boolean; depth: number }> = ({ label, value, open = false, depth }) => {
    const { t } = useTranslation();
    const [expanded, setExpanded] = useState(open);
    const [shown, setShown] = useState(CHILD_STEP);
    const kind = kindOf(value);
    if (!kind) {
        const leaf = leafText(value);
        return (
            <div className={styles.leaf}>
                <span className="vw-syn-key">{label}:</span>
                <span className={leaf.cls}>{leaf.text}</span>
            </div>
        );
    }
    let entries: Array<[string, unknown]> = [];
    let summary: string;
    if (kind === 'array') {
        const list = value as unknown[];
        summary = `Array(${list.length})`;
        if (expanded) entries = list.slice(0, shown).map((v, i) => [String(i), v]);
    } else if (kind === 'tagged') {
        const tv = value as Tagged;
        summary = `${t('preview.dataTable.binaryJson.tag')} ${tv.tag}`;
        if (expanded) entries = [['value', tv.value]];
    } else {
        const keys = Object.keys(value as object);
        summary = `Object(${keys.length})`;
        if (expanded) entries = keys.slice(0, shown).map(k => [k, (value as Record<string, unknown>)[k]]);
    }
    const total = kind === 'array' ? (value as unknown[]).length : kind === 'object' ? Object.keys(value as object).length : 1;
    return (
        <div className={styles.branch}>
            <button
                type="button"
                className={`ui-plain-button vw-syn-keyword ${styles.branchHeader}`}
                aria-expanded={expanded}
                onClick={() => setExpanded(e => !e)}
            >
                {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                <span className="vw-syn-key">{label}:</span>
                <span className={`vw-syn-comment ${styles.kind}`}>{summary}</span>
            </button>
            {expanded && (
                <div className="vw-tree-children">
                    {entries.map(([k, v]) => <Node key={k} label={k} value={v} depth={depth + 1} />)}
                    {total > shown && (
                        <button type="button" className={`ui-plain-button vw-syn-comment ${styles.more}`} onClick={() => setShown(s => s + CHILD_STEP * 5)}>
                            {t('preview.dataTable.binaryJson.more', { n: (total - shown).toLocaleString() })}
                        </button>
                    )}
                </div>
            )}
        </div>
    );
};

function toJsonText(value: unknown): string {
    const seen = new WeakSet<object>();
    const text = JSON.stringify(value, (_k, v) => {
        if (typeof v === 'bigint') return `${v}n`;
        if (v instanceof Uint8Array) return `<${v.length} bytes> ${hexPreview(v, 64)}`;
        if (v instanceof Date) return Number.isNaN(v.getTime()) ? 'Invalid Date' : v.toISOString();
        if (v instanceof Special) return v.text ? `${v.kind}(${v.text})` : v.kind;
        if (v instanceof Tagged) return { $tag: v.tag, value: v.value };
        if (v === undefined) return '<undefined>';
        if (typeof v === 'number' && !Number.isFinite(v)) return String(v);
        if (v && typeof v === 'object') {
            if (seen.has(v)) return '<cycle>';
            seen.add(v);
        }
        return v;
    }, 2);
    return text.length > TEXT_LIMIT ? `${text.slice(0, TEXT_LIMIT)}\n…` : text;
}

const BinaryJsonPreview: React.FC<BinaryJsonPreviewProps> = ({ fileUuid, filename, fileSizeBytes, shareToken }) => {
    const { t } = useTranslation();
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const [result, setResult] = useState<{ value: unknown; count: number; damaged: boolean } | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [mode, setMode] = useState<'tree' | 'json'>('tree');

    useEffect(() => {
        const controller = new AbortController();
        setResult(null);
        setError(null);
        (async () => {
            try {
                const mod = await import('./binaryJson');
                const format = mod.binaryJsonFormatOf(filename);
                if (!format) throw new Error(t('preview.dataTable.binaryJson.errors.unsupported'));
                if (fileSizeBytes && fileSizeBytes > MAX_FILE_BYTES) throw new Error(t('preview.dataTable.binaryJson.errors.tooLarge', { size: formatSize(fileSizeBytes) }));
                const res = await apiFetch(contentUrl, { signal: controller.signal });
                const bytes = new Uint8Array(await res.arrayBuffer());
                if (bytes.length > MAX_FILE_BYTES) throw new Error(t('preview.dataTable.binaryJson.errors.tooLarge', { size: formatSize(bytes.length) }));
                const decoded = mod.decodeBinaryJson(format, bytes);
                if (!controller.signal.aborted) setResult(decoded);
            } catch (e) {
                if (controller.signal.aborted) return;
                const code = (e as { code?: string })?.code;
                setError(code && (e as Error).name === 'BinaryJsonError'
                    ? t(`preview.dataTable.binaryJson.errors.${code}`, { defaultValue: t('preview.dataTable.binaryJson.errors.generic', { code }) })
                    : e instanceof Error ? e.message : String(e));
            }
        })();
        return () => controller.abort();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [contentUrl, filename]);

    const text = useMemo(() => (result && mode === 'json' ? toJsonText(result.value) : ''), [result, mode]);

    if (error) return <StatusPane tone="error">{error}</StatusPane>;
    if (!result) return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;

    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <Braces size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">
                    {result.count > 1 ? `${t('preview.dataTable.binaryJson.values', { n: result.count.toLocaleString() })} · ` : ''}
                    {fileSizeBytes ? formatSize(fileSizeBytes) : ''}
                </span>
                <div className="vw-bar-actions">
                    <ViewModeTabs
                        active={mode}
                        onChange={setMode}
                        items={[
                            { key: 'tree', label: t('preview.dataTable.binaryJson.tree') },
                            { key: 'json', label: t('preview.dataTable.binaryJson.json') },
                        ]}
                    />
                </div>
            </div>
            {result.damaged && <div className="vw-note">{t('preview.dataTable.binaryJson.damaged')}</div>}
            <div className={`vw-code ${styles.pane}`}>
                {mode === 'tree'
                    ? <Node label="root" value={result.value} open depth={0} />
                    : <pre className={styles.text}>{text}</pre>}
            </div>
        </div>
    );
};

export default BinaryJsonPreview;
