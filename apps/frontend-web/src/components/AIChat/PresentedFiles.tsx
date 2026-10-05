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
                style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                    border: 'none',
                    background: 'transparent',
                    color: canOpen ? 'var(--accent-primary)' : 'var(--text-muted)',
                    padding: 'var(--space-1)',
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
        <div key={file.path || file.uuid || file.filename} style={{ width: '96px', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
            <div style={{ position: 'relative' }}>
                <button
                    type="button"
                    onClick={() => onOpenPreview(file, layout.ordered)}
                    title={file.path}
                    aria-label={file.filename || file.path}
                    style={{
                        width: '100%',
                        aspectRatio: '1 / 1',
                        padding: 0,
                        border: '1px solid var(--border-color)',
                        borderRadius: 'var(--radius-2)',
                        overflow: 'hidden',
                        background: 'var(--surface-hover)',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                    }}
                >
                    <Thumbnail file={presentedFileToInode(file)} size={96} />
                </button>
                <button
                    type="button"
                    onClick={() => onOpenInExplorer(file)}
                    aria-label={t('chat.presentedFiles.openInExplorer')}
                    title={t('chat.presentedFiles.openInExplorer')}
                    style={{
                        position: 'absolute',
                        right: '4px',
                        top: '4px',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        border: 'none',
                        borderRadius: 'var(--radius-pill)',
                        padding: 'var(--space-2)',
                        // On the thumbnail's own pixels, so it is pinned across
                        // themes: the picture behind it does not lighten.
                        background: 'var(--on-media-plate)',
                        color: 'var(--on-media-text)',
                        cursor: 'pointer',
                    }}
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
                style={{
                    minWidth: 0,
                    border: '1px solid var(--border-color)',
                    borderRadius: 'var(--radius-2)',
                    background: 'var(--surface-color)',
                    padding: 'var(--space-3) var(--space-4)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 'var(--space-3)',
                }}
            >
                <button
                    type="button"
                    onClick={() => onOpenPreview(file, layout.ordered)}
                    disabled={!canPreview}
                    title={file.path}
                    style={{
                        minWidth: 0,
                        flex: 1,
                        border: 'none',
                        background: 'transparent',
                        color: 'var(--text-primary)',
                        padding: 0,
                        textAlign: 'left',
                        cursor: canPreview ? 'pointer' : 'default',
                        display: 'flex',
                        gap: 'var(--space-4)',
                        alignItems: 'center',
                    }}
                >
                    <span
                        style={{
                            width: '28px',
                            height: '28px',
                            flexShrink: 0,
                            borderRadius: 'var(--radius-1)',
                            overflow: 'hidden',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                        }}
                    >
                        <Thumbnail file={presentedFileToInode(file)} size={28} fallbackIconSize={20} />
                    </span>
                    <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column' }}>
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
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)', marginTop: 'var(--space-4)', minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 'var(--space-4)', minWidth: 0, fontSize: 'var(--text-2)', color: 'var(--text-muted)' }}>
                <span style={{ fontWeight: 'var(--weight-bold)', whiteSpace: 'nowrap' }}>
                    {t('chat.presentedFiles.titleWithCount', { count: items.length })}
                </span>
                {layout.folder && (
                    <span title={layout.folder} style={oneLine}>{layout.folder}</span>
                )}
            </div>
            {layout.groups.map((group, groupIndex) => (
                <div key={groupIndex} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', minWidth: 0 }}>
                    {group.note && (
                        <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-secondary)', overflowWrap: 'anywhere' }}>
                            {group.note}
                        </div>
                    )}
                    {/* Wrapping fixed-width tiles, not an auto-fill grid: the
                        bubble sizes to its content, and auto-fill inside a
                        content-sized box collapses to one column. */}
                    {group.tiles.length > 0 && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-4)' }}>
                            {group.tiles.map(renderTile)}
                        </div>
                    )}
                    {group.rows.length > 0 && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
                            {group.rows.map(renderRow)}
                        </div>
                    )}
                </div>
            ))}
        </div>
    );
};

export default PresentedFiles;
