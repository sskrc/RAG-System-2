import React, { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Car } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { useFileUrls } from '../Common/ShareContext';
import { fetchHead } from '../../../../lib/rangeBuffer';
import BitLayout from './embedded/BitLayout';
import TreeView from './embedded/TreeView';
import { maxBytesFor, openAutomotive, type AutoDoc, type Section, type TableRow } from './embedded/automotive';
import { signalBits, type DbcMessage } from './embedded/dbc';
import { num } from './embedded/format';
import { useParsedHead } from '../Common/useFileLoad';
import styles from './AutomotivePreview.module.css';

// Automotive and simulation files: a DBC (messages, signals, nodes, and the bit
// layout of a message), AUTOSAR ARXML (tree, PDUs, signals), an A2L calibration
// description, CAN logs (BLF, ASC, TRC; decoded with a .dbc next to them), and
// the variables of an FMU.

interface AutomotivePreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

/** Rows drawn at once; the filter searches the rows the reader kept. */
const RENDER_CAP = 2000;
const SIBLING_BYTES = 16 * 1024 * 1024;

const MessageLayout: React.FC<{ message: DbcMessage }> = ({ message }) => {
    const { t } = useTranslation();
    const bytes = Math.min(64, Math.max(1, message.dlc));
    const owners = useMemo(() => {
        const o = new Array<number | null>(bytes * 8).fill(null);
        message.signals.forEach((s, i) => { for (const b of signalBits(s)) if (b < o.length) o[b] = i; });
        return o;
    }, [message, bytes]);
    return (
        <div className={styles.detail}>
            <div className="vw-section">{message.name}</div>
            <BitLayout
                rows={bytes}
                cols={8}
                names={message.signals.map(s => s.name)}
                ownerAt={(r, c) => owners[r * 8 + (7 - c)] ?? null}
                rowLabel={r => `${t('preview.embedded.byte')} ${r}`}
                colLabel={c => String(7 - c)}
            />
            <table className="vw-table vw-table--numeric">
                <thead>
                    <tr>
                        {['name', 'startBit', 'length', 'factor', 'offset', 'min', 'max', 'unit'].map(k => <th key={k}>{t(`preview.embedded.col.${k}`)}</th>)}
                    </tr>
                </thead>
                <tbody>
                    {message.signals.map(s => (
                        <tr key={s.name} title={s.comment}>
                            <td>{s.name}</td><td>{s.start}</td><td>{s.length}</td><td>{num(s.factor)}</td><td>{num(s.offset)}</td><td>{num(s.min)}</td><td>{num(s.max)}</td><td>{s.unit}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
};

const TablePane: React.FC<{ section: Extract<Section, { kind: 'table' }>; doc: AutoDoc }> = ({ section, doc }) => {
    const { t } = useTranslation();
    const [query, setQuery] = useState('');
    const [message, setMessage] = useState<number | null>(null);
    const needle = query.trim().toLowerCase();
    const rows: TableRow[] = useMemo(
        () => (needle ? section.rows.filter(r => r.cells.some(c => c.toLowerCase().includes(needle))) : section.rows),
        [section, needle],
    );
    const shown = rows.slice(0, RENDER_CAP);
    const selected = message !== null ? doc.dbc?.messages[message] : undefined;
    return (
        <>
            <div className={styles.toolbar}>
                <input
                    type="search" value={query} onChange={e => setQuery(e.target.value)}
                    placeholder={t('preview.embedded.filterRows')} aria-label={t('preview.embedded.filterRows')}
                    className={`vw-field ${styles.search}`}
                />
                <span className="vw-bar-note">{t('preview.embedded.rowCount', { count: rows.length, total: section.total })}</span>
            </div>
            <div className={`vw-scroll ${styles.tableScroll}`}>
                <table className="vw-table vw-table--numeric">
                    <thead>
                        <tr>{section.columns.map(c => <th key={c.key}>{t(`preview.embedded.col.${c.key}`)}</th>)}</tr>
                    </thead>
                    <tbody>
                        {shown.map((row, i) => (
                            <tr key={i} className="ui-state-row">
                                {row.cells.map((cell, k) => {
                                    const col = section.columns[k];
                                    const cls = col?.mono ? styles.mono : col?.num ? styles.num : styles.text;
                                    return (
                                        <td key={k} className={cls}>
                                            {k === 1 && row.message !== undefined ? (
                                                <button type="button" className="ui-plain-button" aria-pressed={message === row.message} onClick={() => setMessage(message === row.message ? null : row.message ?? null)} title={t('preview.embedded.showLayout')}>{cell}</button>
                                            ) : cell}
                                        </td>
                                    );
                                })}
                            </tr>
                        ))}
                    </tbody>
                </table>
                {rows.length > shown.length && <div className="vw-note">{t('preview.embedded.rowsShown', { shown: shown.length, total: rows.length })}</div>}
                {section.total > section.rows.length && !needle && <div className="vw-note">{t('preview.embedded.rowsKept', { kept: section.rows.length, total: section.total })}</div>}
                {selected && <MessageLayout message={selected} />}
            </div>
        </>
    );
};

const AutomotivePreview: React.FC<AutomotivePreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken });
    const url = urls.contentUrl(fileUuid);
    const parse = useCallback((bytes: Uint8Array, truncated: boolean, signal: AbortSignal) => openAutomotive(bytes, filename, truncated, async name => {
        try {
            return (await fetchHead(urls.relativeAssetUrl(fileUuid, name), SIBLING_BYTES, { signal })).bytes;
        } catch {
            return null;
        }
    }), [filename, fileUuid, urls]);
    const state = useParsedHead<AutoDoc>(url, maxBytesFor(filename), parse);
    const [tab, setTab] = useState<string | null>(null);

    if (state.status === 'loading') return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    if (state.status === 'error') return <StatusPane tone="error">{t(`preview.embedded.err.${state.code}`, { defaultValue: state.detail ?? state.code })}</StatusPane>;
    const doc = state.value;
    const active = doc.sections.find(s => s.id === tab) ?? doc.sections[0];
    const notes = state.truncated && !doc.notes.includes('headOnly') ? [...doc.notes, 'headOnly'] : doc.notes;

    return (
        <div className="vw-shell">
            <div className="vw-bar">
                <Car size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{t(`preview.embedded.format.${doc.format}`)}</span>
            </div>
            <div className={`vw-kv ${styles.summary}`}>
                {doc.info.map(([k, v], i) => (
                    <React.Fragment key={i}>
                        <span className="vw-kv-key">{t(`preview.embedded.k.${k}`, { defaultValue: k })}</span>
                        <span className="vw-kv-value">{v}</span>
                    </React.Fragment>
                ))}
            </div>
            {notes.map(n => <div key={n} className="vw-note vw-note--ruled">{t(`preview.embedded.note.${n}`)}</div>)}
            {doc.sections.length > 1 && (
                <div className={styles.toolbar}>
                    <ViewModeTabs<string>
                        active={active?.id ?? ''}
                        items={doc.sections.map(s => ({ key: s.id, label: `${t(`preview.embedded.sec.${s.id}`)} (${s.total})` }))}
                        onChange={setTab}
                    />
                </div>
            )}
            {active?.kind === 'tree' && <TreeView key={active.id} roots={active.nodes} openDepth={1} />}
            {active?.kind === 'table' && <TablePane key={active.id} section={active} doc={doc} />}
            {!active && <StatusPane tone="info">{t('preview.embedded.empty')}</StatusPane>}
        </div>
    );
};

export default AutomotivePreview;
