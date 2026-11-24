/**
 * What an answer rests on (`Message.sources`), under it
 * (chat-answer-sources-2026-11-24.md): the files, each with the hits the
 * answer drew on. Folded, it is a line of the files' names; open, each file
 * says the part of it each hit is, where in it (`at`) and a short passage.
 *
 * A name opens the file in the app's viewer (`FilePreview`) when the app gives
 * one, and the app's list shows it where it is (`showInApp`); without them a
 * name is only said. The viewer is handed the hit's row as it came: a hit
 * opens the file where it is, by the app's own fields of the row, and a name
 * where its first hit is. The chat does not know what the place is.
 */

import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronRight, ExternalLink, FileText } from 'lucide-react';
import { useChatHost } from './chatHost';
import type { AppFile, SourceHit } from './chatTypes';
import { sourceFiles } from './chatMessages';
import { hostWord } from './hostWords';
import { controls } from './chatControls';
import { chatHover } from './chatHover';
import styles from './AnswerSources.module.css';

interface AnswerSourcesProps {
    items: SourceHit[];
    /** Open `file` in the app's viewer, paging through `siblings`. */
    onOpenPreview: (file: AppFile, siblings: AppFile[]) => void;
}

const AnswerSources: React.FC<AnswerSourcesProps> = ({ items, onOpenPreview }) => {
    const { t, i18n } = useTranslation();
    const host = useChatHost();
    const [open, setOpen] = useState(false);
    if (items.length === 0) return null;
    const files = sourceFiles(items);
    const siblings = files.map((entry) => entry.file);
    const opens = (file: AppFile) => Boolean(host.FilePreview) && file.kind !== 'folder';
    const showLabel = hostWord(host, i18n.language, 'showInApp') ?? t('chat.presentedFiles.openInApp');
    const name = (file: AppFile, className: string) => (
        opens(file) ? (
            <button type="button" onClick={() => onOpenPreview(file, siblings)} title={file.place ?? file.name} className={`${className} ${styles.opens}`}>
                {file.name}
            </button>
        ) : (
            <span title={file.place ?? file.name} className={className}>{file.name}</span>
        )
    );
    const toggleLabel = open ? t('chat.sources.hide') : t('chat.sources.show');
    const said = (hit: SourceHit) => Boolean(hit.label || hit.at || hit.excerpt);
    return (
        <div className={styles.panel}>
            <div className={styles.header}>
                <button
                    type="button"
                    className={`${controls.quietAction} ${styles.toggle}`}
                    onClick={() => setOpen((was) => !was)}
                    aria-expanded={open}
                    aria-label={`${t('chat.sources.titleWithCount', { count: files.length })}: ${toggleLabel}`}
                    title={toggleLabel}
                >
                    {open ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
                    <span className={styles.title}>{t('chat.sources.titleWithCount', { count: files.length })}</span>
                </button>
                {!open && (
                    <span className={styles.chips}>
                        {files.map(({ file }) => (
                            <React.Fragment key={file.id}>{name(file, `${controls.ellipsis} ${styles.chip}`)}</React.Fragment>
                        ))}
                    </span>
                )}
            </div>
            {open && (
                <ol className={styles.list}>
                    {files.map(({ file, hits }) => (
                        <li key={file.id} className={styles.file}>
                            <div className={styles.fileLine}>
                                <FileText size={14} aria-hidden className={styles.fileIcon} />
                                {name(file, `${controls.ellipsis} ${styles.fileName}`)}
                                {file.place && <span className={`${controls.ellipsis} ${styles.place}`} title={file.place}>{file.place}</span>}
                                {host.showInApp && (
                                    <button
                                        type="button"
                                        onClick={() => host.showInApp?.(file)}
                                        aria-label={showLabel}
                                        title={showLabel}
                                        className={styles.showButton}
                                    >
                                        <ExternalLink size={13} />
                                    </button>
                                )}
                            </div>
                            {hits.some(said) && (
                                <ul className={styles.hits}>
                                    {hits.filter(said).map((hit) => {
                                        const words = (
                                            <>
                                                {hit.label && <span className={styles.label}>{hit.label}</span>}
                                                {hit.at && <span className={styles.at}>{hit.at}</span>}
                                                {hit.excerpt && <span className={styles.excerpt}>{hit.excerpt}</span>}
                                            </>
                                        );
                                        return (
                                            <li key={hit.key}>
                                                {opens(hit) ? (
                                                    <button type="button" onClick={() => onOpenPreview(hit, siblings)} title={hit.at ?? hit.name} className={`${styles.hit} ${styles.hitButton} ${styles.opens} ${chatHover.sourceHit}`}>
                                                        {words}
                                                    </button>
                                                ) : (
                                                    <div className={styles.hit}>{words}</div>
                                                )}
                                            </li>
                                        );
                                    })}
                                </ul>
                            )}
                        </li>
                    ))}
                </ol>
            )}
        </div>
    );
};

export default AnswerSources;
