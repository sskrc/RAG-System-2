import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Binary, ChevronDown, ChevronRight } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import ViewModeTabs from '../Common/ViewModeTabs';
import { useContentUrl } from '../Common/ShareContext';
import { formatSize } from '../../../../utils/fileUtils';
import { useParsedHead } from '../Common/useFileLoad';
import { parseWire, toText, type WireNode } from './protoWire/parse';
import styles from './ProtoWirePreview.module.css';

// Protocol Buffers binary (.binpb) without a schema: field number, wire type and value as a tree
// (nested messages guessed), or as protoscope-style text.

interface ProtoWirePreviewProps {
    fileUuid: string;
    filename: string;
    fileSizeBytes?: number;
    shareToken?: string;
}

const MAX_BYTES = 64 * 1024 * 1024;
const STEP = 300;
const TEXT_LIMIT = 2_000_000;

type Mode = 'tree' | 'text';

const WIRE_NAME: Record<number, string> = { 0: 'varint', 1: 'i64', 2: 'len', 3: 'group', 5: 'i32' };

const Field: React.FC<{ node: WireNode; depth: number }> = ({ node, depth }) => {
    const { t } = useTranslation();
    const [open, setOpen] = useState(depth < 2);
    const [shown, setShown] = useState(STEP);
    const head = (
        <>
            <span className="vw-syn-key">{node.number}</span>
            <span className={`vw-syn-comment ${styles.wire}`}>{WIRE_NAME[node.wire]}</span>
        </>
    );
    if (!node.children) {
        return (
            <div className={styles.leaf}>
                {head}
                <span className={node.kind === 'string' ? 'vw-syn-string' : node.kind === 'bytes' ? 'vw-syn-type' : 'vw-syn-number'}>{node.value}</span>
                {node.alt && <span className="vw-syn-comment">{node.alt}</span>}
            </div>
        );
    }
    return (
        <div>
            <button type="button" className={`ui-plain-button vw-syn-keyword ${styles.branchHeader}`} aria-expanded={open} onClick={() => setOpen(o => !o)}>
                {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                {head}
                <span className={`vw-syn-comment ${styles.wire}`}>{node.kind === 'group' ? 'group' : 'message'} ({node.children.length})</span>
            </button>
            {open && (
                <div className="vw-tree-children">
                    {node.children.slice(0, shown).map((c, i) => <Field key={i} node={c} depth={depth + 1} />)}
                    {node.children.length > shown && (
                        <button type="button" className={`ui-plain-button vw-syn-comment ${styles.more}`} onClick={() => setShown(s => s + STEP * 5)}>
                            {t('preview.smallFormats.more', { n: (node.children.length - shown).toLocaleString() })}
                        </button>
                    )}
                </div>
            )}
        </div>
    );
};

const parse = (bytes: Uint8Array) => parseWire(bytes);

const ProtoWirePreview: React.FC<ProtoWirePreviewProps> = ({ fileUuid, filename, fileSizeBytes, shareToken }) => {
    const { t } = useTranslation();
    const url = useContentUrl(fileUuid, { shareToken });
    const state = useParsedHead(url, MAX_BYTES, parse);
    const [mode, setMode] = useState<Mode>('tree');
    const doc = state.status === 'ready' ? state.value : null;
    const text = useMemo(() => {
        if (!doc || mode !== 'text') return '';
        const s = toText(doc.fields);
        return s.length > TEXT_LIMIT ? `${s.slice(0, TEXT_LIMIT)}\n…` : s;
    }, [doc, mode]);

    if (state.status === 'loading') return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    if (state.status === 'error') return <StatusPane tone="error">{t(`preview.smallFormats.wire.err.${state.code}`, { defaultValue: state.detail ?? state.code })}</StatusPane>;
    if (!doc) return null;
    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <Binary size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{t('preview.smallFormats.wire.summary', { n: doc.count.toLocaleString() })}{fileSizeBytes ? ` · ${formatSize(fileSizeBytes)}` : ''}</span>
                <div className="vw-bar-actions">
                    <ViewModeTabs
                        active={mode}
                        onChange={setMode}
                        items={[
                            { key: 'tree', label: t('preview.smallFormats.wire.tabs.tree') },
                            { key: 'text', label: t('preview.smallFormats.wire.tabs.text') },
                        ]}
                    />
                </div>
            </div>
            <div className="vw-note vw-note--ruled">{t('preview.smallFormats.wire.guess')}</div>
            {state.truncated && <div className="vw-note vw-note--ruled">{t('preview.smallFormats.truncated')}</div>}
            <div className={`vw-code ${styles.pane}`}>
                {mode === 'tree'
                    ? doc.fields.map((f, i) => <Field key={i} node={f} depth={0} />)
                    : <pre className={styles.text}>{text}</pre>}
            </div>
        </div>
    );
};

export default ProtoWirePreview;
