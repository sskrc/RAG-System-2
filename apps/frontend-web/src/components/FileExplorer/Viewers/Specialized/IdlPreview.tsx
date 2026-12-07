import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FileCode } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import ViewModeTabs from '../Common/ViewModeTabs';
import { useContentUrl } from '../Common/ShareContext';
import { useArtifact } from './devArtifact/useArtifact';
import { parseIdl, type IdlNode } from './idl/parse';
import styles from './IdlPreview.module.css';

// Interface definitions (.proto .thrift .fbs .avsc): the messages, structs, tables, records, enums and
// services as a tree; picking one lists its fields (number, name, type, label); the original text is
// one tab away.

interface IdlPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const MAX_BYTES = 16 * 1024 * 1024;
const RAW_LIMIT = 2_000_000;

type Mode = 'structure' | 'source';

interface Flat { key: string; depth: number; node: IdlNode }

function flatten(nodes: IdlNode[], depth = 0, prefix = ''): Flat[] {
    return nodes.flatMap((node, i) => {
        const key = `${prefix}${i}`;
        return [{ key, depth, node }, ...flatten(node.children, depth + 1, `${key}.`)];
    });
}

const IdlPreview: React.FC<IdlPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const url = useContentUrl(fileUuid, { shareToken });
    const state = useArtifact(url, MAX_BYTES, React.useCallback((bytes: Uint8Array) => parseIdl(bytes, filename), [filename]));
    const [mode, setMode] = useState<Mode>('structure');
    const [selected, setSelected] = useState<string>('0');

    const doc = state.status === 'ready' ? state.value : null;
    const flat = useMemo(() => (doc ? flatten(doc.nodes) : []), [doc]);

    if (state.status === 'loading') return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    if (state.status === 'error') return <StatusPane tone="error">{t(`preview.smallFormats.idl.err.${state.code}`, { defaultValue: state.detail ?? state.code })}</StatusPane>;
    if (!doc) return null;

    const current = flat.find(f => f.key === selected)?.node ?? flat[0]?.node ?? null;
    const hasNumber = current?.fields.some(f => f.number !== undefined) ?? false;
    const hasLabel = current?.fields.some(f => f.label) ?? false;
    const hasType = current?.fields.some(f => f.type) ?? false;
    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <FileCode size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{t(`preview.smallFormats.idl.language.${doc.language}`)} · {t('preview.smallFormats.idl.summary', { n: flat.length })}</span>
                <div className="vw-bar-actions">
                    <ViewModeTabs
                        active={mode}
                        onChange={setMode}
                        items={[
                            { key: 'structure', label: t('preview.smallFormats.idl.tabs.structure') },
                            { key: 'source', label: t('preview.smallFormats.source') },
                        ]}
                    />
                </div>
            </div>
            {state.truncated && <div className="vw-note vw-note--ruled">{t('preview.smallFormats.truncated')}</div>}
            {mode === 'structure' && (
                <div className={styles.split}>
                    <div className={styles.tree}>
                        {doc.meta.length > 0 && (
                            <div className={`vw-kv ${styles.meta}`}>
                                {doc.meta.slice(0, 40).map(([k, v], i) => (
                                    <React.Fragment key={i}>
                                        <span className="vw-kv-key">{k}</span>
                                        <span className="vw-kv-value">{v}</span>
                                    </React.Fragment>
                                ))}
                            </div>
                        )}
                        {flat.map(f => (
                            <button
                                key={f.key}
                                type="button"
                                className={`vw-row${f.key === selected ? ' is-active' : ''}`}
                                style={{ paddingLeft: `calc(var(--space-4) + ${f.depth} * var(--space-6))` }}
                                aria-pressed={f.key === selected}
                                onClick={() => setSelected(f.key)}
                            >
                                <span className={styles.kind}>{f.node.kind}</span>
                                <span className="vw-row-name">{f.node.name || '—'}</span>
                                <span className="vw-row-count">{f.node.fields.length}</span>
                            </button>
                        ))}
                    </div>
                    <div className={styles.detail}>
                        {current ? (
                            <>
                                <div className={styles.detailTitle}>
                                    <span className={styles.kind}>{current.kind}</span>{current.name}
                                </div>
                                {current.extra && <div className="vw-note vw-note--ruled">{current.extra}</div>}
                                <div className="vw-scroll">
                                    <table className="vw-table">
                                        <thead><tr>
                                            {hasNumber && <th>#</th>}
                                            <th>{t('preview.smallFormats.idl.col.name')}</th>
                                            {hasType && <th>{t('preview.smallFormats.idl.col.type')}</th>}
                                            {hasLabel && <th>{t('preview.smallFormats.idl.col.label')}</th>}
                                            <th>{t('preview.smallFormats.idl.col.extra')}</th>
                                        </tr></thead>
                                        <tbody>
                                            {current.fields.map((f, i) => (
                                                <tr key={i}>
                                                    {hasNumber && <td className={styles.mono}>{f.number ?? ''}</td>}
                                                    <td className={styles.mono}>{f.name}</td>
                                                    {hasType && <td className={styles.mono}>{f.type}</td>}
                                                    {hasLabel && <td>{f.label ?? ''}</td>}
                                                    <td className={styles.extra}>{f.extra ?? ''}</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            </>
                        ) : <StatusPane tone="info">{t('preview.smallFormats.idl.empty')}</StatusPane>}
                    </div>
                </div>
            )}
            {mode === 'source' && <pre className={`vw-code ${styles.source}`}>{doc.raw.length > RAW_LIMIT ? `${doc.raw.slice(0, RAW_LIMIT)}\n…` : doc.raw}</pre>}
        </div>
    );
};

export default IdlPreview;
