/**
 * The files an answer pointed at (`present_files`), under its bubble.
 *
 * Split out of `AIChat.tsx` (4,092 lines) as rendering only. Opening a file
 * belongs to the chat, which owns the preview overlay, so both ways of
 * opening one come in as props.
 */

import React from 'react';
import { useTranslation } from 'react-i18next';
import { ExternalLink } from 'lucide-react';
import { Thumbnail } from '../FileExplorer/Components/Thumbnail';
import type { PresentedFileItem } from './chatTypes';
import { presentedFileFolder, presentedFileLayout, presentedFileToInode } from './chatMessages';
import styles from './PresentedFiles.module.css';

interface PresentedFilesProps {
    items: PresentedFileItem[];
    /** Open `file` in the preview overlay, paging through `siblings`. */
    onOpenPreview: (file: PresentedFileItem, siblings: PresentedFileItem[]) => void;
    onOpenInExplorer: (file: PresentedFileItem) => void;
}

// One line per fact: the note once per call, the folder once when shared,
// pictures as thumbnails (ai-chat-presented-files-layout-2026-09-28.md).
const PresentedFiles: React.FC<PresentedFilesProps> = ({ items, onOpenPreview, onOpenInExplorer }) => {
    const { t } = useTranslation();
    if (items.length === 0) return null;
    const layout = presentedFileLayout(items);
    const oneLine: React.CSSProperties = { minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' };
    const renderExplorerButton = (file: PresentedFileItem) => {
        const canOpen = Boolean(file.uuid?.trim());
        return (
            <button
                type="button"
                onClick={() => onOpenInExplorer(file)}
                disabled={!canOpen}
                aria-label={t('chat.presentedFiles.openInExplorer')}
                title={t('chat.presentedFiles.openInExplorer')}
                className={styles.rowExplorerButton}
                style={{
                    color: canOpen ? 'var(--accent-primary)' : 'var(--text-muted)',
                    cursor: canOpen ? 'pointer' : 'not-allowed',
                }}
            >
                <ExternalLink size={13} />
            </button>
        );
    };
    // The explorer button sits on the thumbnail's corner, so the name
    // under it gets the tile's whole width.
    const renderTile = (file: PresentedFileItem) => (
        <div key={file.path || file.uuid || file.filename} className={styles.tile}>
            <div className={styles.tileFrame}>
                <button
                    type="button"
                    onClick={() => onOpenPreview(file, layout.ordered)}
                    title={file.path}
                    aria-label={file.filename || file.path}
                    className={styles.tilePreviewButton}
                >
                    <Thumbnail file={presentedFileToInode(file)} size={96} />
                </button>
                <button
                    type="button"
                    onClick={() => onOpenInExplorer(file)}
                    aria-label={t('chat.presentedFiles.openInExplorer')}
                    title={t('chat.presentedFiles.openInExplorer')}
                    className={styles.tileExplorerButton}
                >
                    <ExternalLink size={11} />
                </button>
            </div>
            <span title={file.path} style={{ ...oneLine, fontSize: 'var(--text-2)', color: 'var(--text-primary)' }}>
                {file.filename || file.path}
            </span>
        </div>
    );
    const renderRow = (file: PresentedFileItem) => {
        const canPreview = Boolean(file.uuid?.trim()) && !file.is_dir;
        const folder = layout.folder === null ? presentedFileFolder(file.path) : '';
        return (
            <div
                key={file.path || file.uuid || file.filename}
                className={styles.fileRow}
            >
                <button
                    type="button"
                    onClick={() => onOpenPreview(file, layout.ordered)}
                    disabled={!canPreview}
                    title={file.path}
                    className={styles.rowPreviewButton}
                    style={{
                        cursor: canPreview ? 'pointer' : 'default',
                    }}
                >
                    <span
                        className={styles.rowThumbnail}
                    >
                        <Thumbnail file={presentedFileToInode(file)} size={28} fallbackIconSize={20} />
                    </span>
                    <span className={styles.rowText}>
                        <span style={{ ...oneLine, fontSize: 'var(--text-3)' }}>{file.filename || file.path}</span>
                        {folder && (
                            <span style={{ ...oneLine, fontSize: 'var(--text-2)', color: 'var(--text-muted)' }}>{folder}</span>
                        )}
                    </span>
                </button>
                {renderExplorerButton(file)}
            </div>
        );
    };
    return (
        <div className={styles.filesPanel}>
            <div className={styles.header}>
                <span className={styles.title}>
                    {t('chat.presentedFiles.titleWithCount', { count: items.length })}
                </span>
                {layout.folder && (
                    <span title={layout.folder} style={oneLine}>{layout.folder}</span>
                )}
            </div>
            {layout.groups.map((group, groupIndex) => (
                <div key={groupIndex} className={styles.fileGroup}>
                    {group.note && (
                        <div className={styles.groupNote}>
                            {group.note}
                        </div>
                    )}
                    {/* Wrapping fixed-width tiles, not an auto-fill grid: the
                        bubble sizes to its content, and auto-fill inside a
                        content-sized box collapses to one column. */}
                    {group.tiles.length > 0 && (
                        <div className={styles.tileList}>
                            {group.tiles.map(renderTile)}
                        </div>
                    )}
                    {group.rows.length > 0 && (
                        <div className={styles.rowList}>
                            {group.rows.map(renderRow)}
                        </div>
                    )}
                </div>
            ))}
        </div>
    );
};

export default PresentedFiles;
