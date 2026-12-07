import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, FolderOpen, HardDrive } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { formatSize } from '../../../../utils/fileUtils';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { useFolderReader, type FolderReader } from '../Common/useFolderReader';
import type { Cell, Doc } from './devForensic/model';
import { ForensicError } from './devForensic/model';
import { openDsym } from './folderFormat/dsym';
import { openLogarchive } from './folderFormat/logarchive';
import { openSparsebundle } from './folderFormat/sparsebundle';
import styles from './FolderDocPreview.module.css';

// Folders that are one thing to a program and only the container to us: a
// sparse bundle (the bands of a disk image), a unified log archive (tracev3
// files) and a dSYM bundle (Mach-O DWARF). Each is read through the folder's
// own routes and shown as a summary and tables, as the developer and forensic
// files are (`Doc`). "Open as folder" goes inside when the name lies.

interface FolderDocPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    folderIno?: number;
    onOpenAsFolder?: () => void;
}

/** Summary values that are byte counts, and table columns that are. */
const BYTE_SUMMARY = new Set(['diskSize', 'bandSize', 'bandsBytes', 'tracev3Bytes']);

const cellText = (c: Cell): string => (c === null ? '' : String(c));

const open = (filename: string, reader: FolderReader, signal: AbortSignal): Promise<Doc> => {
    const lower = filename.toLowerCase();
    if (lower.endsWith('.sparsebundle')) return openSparsebundle(reader, signal);
    if (lower.endsWith('.logarchive')) return openLogarchive(reader, signal);
    return openDsym(reader, signal);
};

const FolderDocPreview: React.FC<FolderDocPreviewProps> = ({ fileUuid, filename, shareToken, folderIno, onOpenAsFolder }) => {
    const { t } = useTranslation();
    const reader = useFolderReader({ fileUuid, shareToken, listIno: folderIno, isFolder: true });
    const [state, setState] = useState<{ key: string; doc?: Doc; error?: string } | null>(null);
    const [tab, setTab] = useState<string | null>(null);
    const [query, setQuery] = useState('');
    const key = `${fileUuid}\n${shareToken ?? ''}`;

    useEffect(() => {
        const controller = new AbortController();
        void (async () => {
            try {
                const doc = await open(filename, reader, controller.signal);
                if (!controller.signal.aborted) setState({ key, doc });
            } catch (e) {
                if (controller.signal.aborted) return;
                setState({ key, error: e instanceof ForensicError ? e.code : (e instanceof Error ? e.message : String(e)) });
            }
        })();
        return () => controller.abort();
    }, [filename, key, reader]);

    const current = state?.key === key ? state : null;
    const doc = current?.doc;
    const sections = useMemo(() => (doc ? doc.sections.filter((s) => s.total > 0) : []), [doc]);
    const active = sections.find((s) => s.id === tab) ?? sections[0] ?? null;
    const needle = query.trim().toLowerCase();
    const rows = useMemo(
        () => (active ? (needle ? active.rows.filter((r) => r.cells.some((c) => cellText(c).toLowerCase().includes(needle))) : active.rows) : []),
        [active, needle],
    );

    if (!current) return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    if (!doc) {
        return (
            <div className="status-pane status-pane--stacked status-pane--padded status-pane--error">
                <AlertCircle size={32} />
                <span>{t(`preview.folderFormat.err.${current.error}`, { defaultValue: current.error ?? '' })}</span>
                {onOpenAsFolder && (
                    <button type="button" className="ui-secondary-action" onClick={onOpenAsFolder}>
                        <FolderOpen size={14} />
                        {t('preview.folderFormat.openAsFolder')}
                    </button>
                )}
            </div>
        );
    }

    const items = sections.map((s) => ({ key: s.id, label: `${t(`preview.folderFormat.sec.${s.id}`)} (${s.total.toLocaleString('en-US')})` }));
    return (
        <div className="vw-shell">
            <div className="vw-bar">
                <HardDrive size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{t(`preview.folderFormat.format.${doc.format}`)}</span>
                {onOpenAsFolder && (
                    <div className="vw-bar-actions">
                        <button type="button" className="ui-secondary-action" onClick={onOpenAsFolder}>
                            <FolderOpen size={14} />
                            {t('preview.folderFormat.openAsFolder')}
                        </button>
                    </div>
                )}
            </div>
            {doc.summary.length > 0 && (
                <div className={`vw-kv ${styles.summary}`}>
                    {doc.summary.map(([k, v], i) => (
                        <React.Fragment key={`${k}${i}`}>
                            <span className="vw-kv-key">{t(`preview.folderFormat.sum.${k}`)}</span>
                            <span className="vw-kv-value">{BYTE_SUMMARY.has(k) ? formatSize(Number(v)) : v}</span>
                        </React.Fragment>
                    ))}
                </div>
            )}
            {doc.notes.map((n) => <div key={n} className="vw-note vw-note--ruled">{t(`preview.folderFormat.note.${n}`)}</div>)}
            {items.length > 1 && (
                <div className={styles.toolbar}>
                    <ViewModeTabs<string> active={active?.id ?? ''} items={items} onChange={(k) => { setTab(k); setQuery(''); }} />
                </div>
            )}
            {active ? (
                <>
                    <div className={styles.toolbar}>
                        <input
                            type="search" value={query} onChange={(e) => setQuery(e.target.value)}
                            placeholder={t('preview.folderFormat.filterRows')} className={`vw-field ${styles.search}`}
                            aria-label={t('preview.folderFormat.filterRows')}
                        />
                        <span className="vw-bar-note">{t('preview.folderFormat.rowCount', { count: rows.length, total: active.total })}</span>
                    </div>
                    <div className={`vw-scroll ${styles.tableScroll}`}>
                        <table className="vw-table">
                            <thead>
                                <tr>{active.columns.map((c) => <th key={c.key}>{t(`preview.folderFormat.col.${c.key}`)}</th>)}</tr>
                            </thead>
                            <tbody>
                                {rows.map((row, i) => (
                                    <tr key={i} className="ui-state-row">
                                        {row.cells.map((cell, k) => {
                                            const c = active.columns[k];
                                            return <td key={k} className={c?.num ? styles.num : c?.mono ? styles.mono : undefined}>{cellText(cell)}</td>;
                                        })}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </>
            ) : (
                <StatusPane tone="info">{t('preview.folderFormat.empty')}</StatusPane>
            )}
        </div>
    );
};

export default FolderDocPreview;
