import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, Stethoscope } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { useContentUrl } from '../Common/ShareContext';
import { fetchHead } from '../../../../lib/rangeBuffer';
import { formatSize } from '../../../../utils/fileUtils';
import { utf8 } from './secureData/doc';
import type { Hl7Message, TreeNode } from './message/hl7';
import type { CdaDocument } from './message/cda';
import type { TnefFile } from './message/tnef';
import styles from './MessagePreview.module.css';

// Messages: HL7 v2 as a tree, a CDA clinical document as its header and
// sections, and a TNEF envelope (winmail.dat) as its body and attachments. All
// of it is shown as text; an attachment is only offered as a download.

interface MessagePreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const MAX_BYTES = 64 * 1024 * 1024;
const OPEN_ALL_BELOW = 60;

type Loaded =
    | { kind: 'hl7'; messages: Hl7Message[] }
    | { kind: 'cda'; doc: CdaDocument }
    | { kind: 'tnef'; file: TnefFile };

const load = async (filename: string, bytes: Uint8Array): Promise<Loaded> => {
    const lower = filename.toLowerCase();
    if (lower.endsWith('.hl7')) return { kind: 'hl7', messages: (await import('./message/hl7')).parseHl7(bytes) };
    if (lower.endsWith('.cda')) return { kind: 'cda', doc: (await import('./message/cda')).parseCda(utf8(bytes)) };
    return { kind: 'tnef', file: (await import('./message/tnef')).parseTnef(bytes) };
};

const save = (name: string, data: Uint8Array): void => {
    const url = URL.createObjectURL(new Blob([data as BlobPart], { type: 'application/octet-stream' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = Array.from(name, (ch) => (ch.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(ch) ? '_' : ch)).join('');
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
};

const Node: React.FC<{ node: TreeNode; open: boolean }> = ({ node, open }) => {
    const head = (
        <>
            <span className={styles.nodeLabel}>{node.label}</span>
            {node.hint && <span className={styles.nodeHint}>{node.hint}</span>}
            {node.value !== undefined && <span className={styles.nodeValue}>{node.value}</span>}
        </>
    );
    if (!node.children?.length) return <div className={styles.leaf}>{head}</div>;
    return (
        <details className={styles.node} open={open}>
            <summary className={styles.summary}>{head}</summary>
            <div className={styles.children}>
                {node.children.map((c, i) => <Node key={i} node={c} open={false} />)}
            </div>
        </details>
    );
};

const Summary: React.FC<{ rows: [string, string][] }> = ({ rows }) => {
    const { t } = useTranslation();
    return (
        <div className={`vw-kv ${styles.kv}`}>
            {rows.map(([k, v], i) => (
                <React.Fragment key={i}>
                    <span className="vw-kv-key">{t(`preview.secureData.l.${k}`)}</span>
                    <span className="vw-kv-value">{v}</span>
                </React.Fragment>
            ))}
        </div>
    );
};

const MessagePreview: React.FC<MessagePreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        (async () => {
            try {
                const head = await fetchHead(contentUrl, MAX_BYTES, { signal });
                if (signal.aborted) return;
                const result = await load(filename, head.bytes);
                if (!signal.aborted) setLoaded(result);
            } catch (e) {
                if (!signal.aborted) setError(e instanceof Error ? e.message : String(e));
            }
        })();
        return () => controller.abort();
    }, [contentUrl, filename]);

    if (error) return <StatusPane tone="error">{t('preview.secureData.parseError', { reason: error })}</StatusPane>;
    if (!loaded) return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;

    const title = loaded.kind === 'hl7' ? 'HL7 v2' : loaded.kind === 'cda' ? 'CDA' : 'TNEF';
    return (
        <div className="vw-shell">
            <div className="vw-bar">
                <Stethoscope size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{title}</span>
            </div>
            <div className={`vw-scroll ${styles.body}`}>
                {loaded.kind === 'hl7' && loaded.messages.map((m, i) => (
                    <section key={i} className="vw-card">
                        <div className="vw-card-label">{loaded.messages.length > 1 ? `#${i + 1}` : t('preview.secureData.l.message')}</div>
                        <Summary rows={m.summary} />
                        <div className={`vw-code ${styles.tree}`}>
                            {m.segments.map((s, j) => <Node key={j} node={s} open={m.segments.length <= OPEN_ALL_BELOW} />)}
                        </div>
                    </section>
                ))}
                {loaded.kind === 'cda' && (
                    <>
                        <section className="vw-card">
                            <div className="vw-card-label">{t('preview.secureData.l.overview')}</div>
                            <Summary rows={loaded.doc.summary} />
                        </section>
                        {loaded.doc.sections.map((s, i) => (
                            <section key={i} className="vw-card">
                                <div className="vw-card-label">{s.title || `#${i + 1}`}</div>
                                <pre className={`vw-code ${styles.text}`}>{s.text}</pre>
                            </section>
                        ))}
                    </>
                )}
                {loaded.kind === 'tnef' && (
                    <>
                        <section className="vw-card">
                            <div className="vw-card-label">{t('preview.secureData.l.overview')}</div>
                            <Summary rows={[['subject', loaded.file.subject], ['attachments', String(loaded.file.attachments.length)]].filter(([, v]) => v !== '') as [string, string][]} />
                        </section>
                        {loaded.file.body && (
                            <section className="vw-card">
                                <div className="vw-card-label">{t('preview.secureData.l.body')} ({loaded.file.body.format})</div>
                                <pre className={`vw-code ${styles.text}`}>{loaded.file.body.text.slice(0, 400_000)}</pre>
                            </section>
                        )}
                        {loaded.file.attachments.length > 0 && (
                            <section className="vw-card">
                                <div className="vw-card-label">{t('preview.secureData.l.attachments')}</div>
                                <table className="vw-table">
                                    <thead>
                                        <tr>
                                            <th>{t('preview.secureData.l.name')}</th>
                                            <th>{t('preview.secureData.l.mime')}</th>
                                            <th>{t('preview.secureData.l.size')}</th>
                                            <th />
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {loaded.file.attachments.map((a, i) => (
                                            <tr key={i}>
                                                <td className={styles.cell}>{a.name}</td>
                                                <td>{a.mime || '-'}</td>
                                                <td>{formatSize(a.data.length)}</td>
                                                <td>
                                                    <button
                                                        type="button"
                                                        className="ui-icon-button"
                                                        aria-label={t('preview.secureData.saveAttachment', { name: a.name })}
                                                        title={t('preview.secureData.saveAttachment', { name: a.name })}
                                                        onClick={() => save(a.name, a.data)}
                                                    >
                                                        <Download size={14} />
                                                    </button>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </section>
                        )}
                    </>
                )}
            </div>
        </div>
    );
};

export default MessagePreview;
