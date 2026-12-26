import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Folder, Loader2, Paperclip } from 'lucide-react';
import { apiClient, errorMessage } from '../../../../lib/api';
import { formatSize } from '../../../../utils/fileUtils';
import { useFileUrls } from '../Common/ShareContext';
import styles from './MailArchivePreview.module.css';

/** What the server reads of a mail archive (`common::mail_archive`). */
interface MailArchive {
    kind: 'pst' | 'olm';
    folders: { id: number; parent: number | null; name: string; messages: number }[];
    messages: {
        folder: number;
        subject: string;
        from: string;
        to: string;
        date: string | null;
        preview: string;
        attachments: { name: string; size: number | null }[];
    }[];
    total_messages: number;
    truncated?: boolean;
}

interface MailArchivePreviewProps {
    fileUuid: string;
    shareToken?: string;
}

const ALL_FOLDERS = -1;

/** The folders in tree order, each with its depth; a parent that is missing, or a loop, makes a root. */
const folderRows = (folders: MailArchive['folders']) => {
    const ids = new Set(folders.map((folder) => folder.id));
    const children = new Map<number | null, MailArchive['folders']>();
    for (const folder of folders) {
        const parent = folder.parent !== null && ids.has(folder.parent) && folder.parent !== folder.id ? folder.parent : null;
        children.set(parent, [...(children.get(parent) ?? []), folder]);
    }
    const rows: { folder: MailArchive['folders'][number]; depth: number }[] = [];
    const seen = new Set<number>();
    const visit = (parent: number | null, depth: number) => {
        for (const folder of children.get(parent) ?? []) {
            if (seen.has(folder.id)) continue;
            seen.add(folder.id);
            rows.push({ folder, depth });
            visit(folder.id, depth + 1);
        }
    };
    visit(null, 0);
    // Folders caught in a loop are not reached from a root: they are listed last, flat.
    for (const folder of folders) if (!seen.has(folder.id)) rows.push({ folder, depth: 0 });
    return rows;
};

const MailArchivePreview: React.FC<MailArchivePreviewProps> = ({ fileUuid, shareToken }) => {
    const { t } = useTranslation();
    const { mailArchiveUrl } = useFileUrls({ shareToken });
    const [loaded, setLoaded] = useState<{ key: string; archive?: MailArchive; error?: string } | null>(null);
    const [folder, setFolder] = useState(ALL_FOLDERS);
    const [selected, setSelected] = useState<number | null>(null);
    const key = `${fileUuid}\n${shareToken ?? ''}`;

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        void (async () => {
            try {
                const res = await apiClient.get<MailArchive>(mailArchiveUrl(fileUuid), { signal });
                if (!signal.aborted) setLoaded({ key, archive: res.data });
            } catch (e) {
                if (!signal.aborted) setLoaded({ key, error: errorMessage(e, t('preview.mailArchive.error')) });
            }
        })();
        return () => {
            controller.abort();
        };
    }, [fileUuid, key, mailArchiveUrl, t]);

    const current = loaded?.key === key ? loaded : null;
    const archive = current?.archive;
    const rows = useMemo(() => folderRows(archive?.folders ?? []), [archive]);
    const shown = useMemo(
        () => (archive?.messages ?? []).map((message, index) => ({ message, index })).filter(({ message }) => folder === ALL_FOLDERS || message.folder === folder),
        [archive, folder],
    );
    const message = selected !== null ? archive?.messages[selected] : undefined;

    if (!current) {
        return (
            <div className="status-pane status-pane--stacked">
                <Loader2 className="animate-spin" size={32} />
                <span>{t('preview.mailArchive.reading')}</span>
            </div>
        );
    }
    if (!archive) {
        return (
            <div className="status-pane status-pane--stacked status-pane--padded status-pane--error">
                <AlertCircle size={32} />
                <span>{current.error}</span>
            </div>
        );
    }

    return (
        <div className="vw-shell vw-shell--row">
            <div className={`vw-panel vw-panel--left vw-panel--stack ${styles.foldersPanel}`}>
                <div className="vw-section">
                    <Folder size={14} />
                    {t('preview.mailArchive.folders', { count: archive.folders.length })}
                </div>
                <div className={`vw-scroll ${styles.folderList}`}>
                    <button
                        type="button"
                        onClick={() => setFolder(ALL_FOLDERS)}
                        aria-pressed={folder === ALL_FOLDERS}
                        className={`vw-row${folder === ALL_FOLDERS ? ' is-active' : ''}`}
                    >
                        <span className="vw-row-name">{t('preview.mailArchive.allFolders')}</span>
                        <span className={styles.count}>{archive.total_messages}</span>
                    </button>
                    {rows.map(({ folder: entry, depth }) => (
                        <button
                            key={entry.id}
                            type="button"
                            onClick={() => setFolder(entry.id)}
                            aria-pressed={folder === entry.id}
                            className={`vw-row${folder === entry.id ? ' is-active' : ''}`}
                            style={{ paddingInlineStart: `calc(var(--space-4) + ${depth} * var(--space-6))` }}
                        >
                            <span className="vw-row-name">{entry.name}</span>
                            <span className={styles.count}>{entry.messages}</span>
                        </button>
                    ))}
                </div>
            </div>

            <div className={styles.content}>
                <div className={`vw-note ${styles.summary}`}>
                    {t('preview.mailArchive.summary', { total: archive.total_messages, shown: archive.messages.length })}
                    {archive.truncated ? ` ${t('preview.mailArchive.truncated')}` : ''}
                </div>
                <div className={`vw-scroll ${styles.tableScroll}`}>
                    <table className="vw-table vw-table--grid">
                        <thead>
                            <tr>
                                <th>{t('preview.mailArchive.date')}</th>
                                <th>{t('preview.mailArchive.from')}</th>
                                <th>{t('preview.mailArchive.subject')}</th>
                                <th>{t('preview.mailArchive.attachments')}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {shown.map(({ message: row, index }) => (
                                <tr
                                    key={index}
                                    className={`ui-state-row${selected === index ? ' is-active' : ''}`}
                                    role="row"
                                    tabIndex={0}
                                    aria-selected={selected === index}
                                    onClick={() => setSelected(index)}
                                    onKeyDown={(event) => {
                                        if (event.key === 'Enter' || event.key === ' ') {
                                            event.preventDefault();
                                            setSelected(index);
                                        }
                                    }}
                                >
                                    <td className={styles.cell}>{row.date ?? ''}</td>
                                    <td className={styles.cell}>{row.from}</td>
                                    <td className={styles.subject}>{row.subject || t('preview.mailArchive.noSubject')}</td>
                                    <td className={styles.cell}>
                                        {row.attachments.length > 0 && (
                                            <span className={styles.clip}>
                                                <Paperclip size={12} />
                                                {row.attachments.length}
                                            </span>
                                        )}
                                    </td>
                                </tr>
                            ))}
                            {shown.length === 0 && (
                                <tr>
                                    <td colSpan={4} className={styles.emptyCell}>{t('preview.mailArchive.noMessages')}</td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                </div>
                {message && (
                    <div className={styles.detail}>
                        <div className={styles.detailHead}>{message.subject || t('preview.mailArchive.noSubject')}</div>
                        <div className={styles.detailMeta}>
                            {t('preview.mailArchive.from')}: {message.from}
                            {message.to ? ` · ${t('preview.mailArchive.to')}: ${message.to}` : ''}
                            {message.date ? ` · ${message.date}` : ''}
                        </div>
                        {/* The body is the server's text: shown as text, never as markup. */}
                        <pre className={styles.body}>{message.preview}</pre>
                        {message.attachments.length > 0 && (
                            <ul className={styles.attachments}>
                                {message.attachments.map((attachment, index) => (
                                    <li key={index} className={styles.attachment}>
                                        <Paperclip size={12} /> {attachment.name}
                                        {attachment.size !== null ? ` (${formatSize(attachment.size)})` : ''}
                                    </li>
                                ))}
                            </ul>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
};

export default MailArchivePreview;
