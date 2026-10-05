import React, { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Folder, File as FileIconLucide, ChevronRight, CornerLeftUp, Lock } from 'lucide-react';
import { formatSize } from '../../../utils/fileUtils';
import StatusPane from '../../common/StatusPane';

export interface ArchiveEntry {
    name: string;
    is_dir: boolean;
    size: number;
    last_modified: string;
    /** Only ZIP sets it: listed from the central directory, but opening it needs a password. */
    encrypted?: boolean;
}

interface ArchiveViewerProps {
    entries: ArchiveEntry[];
}

export const ArchiveViewer: React.FC<ArchiveViewerProps> = ({ entries }) => {
    const { t } = useTranslation();
    const [currentPath, setCurrentPath] = useState<string>('');

    // Compute the current directory's contents
    const currentEntries = useMemo(() => {
        const result = new Map<string, ArchiveEntry>();

        entries.forEach(entry => {
            // Normalize path (ensure no leading slash for consistency)
            const normalizedName = entry.name.replace(/^\/+/, '');
            
            // If the entry is within the current directory
            if (normalizedName.startsWith(currentPath)) {
                const relativePath = normalizedName.substring(currentPath.length);
                if (relativePath === '') return; // The directory itself

                const parts = relativePath.split('/');
                const validParts = parts.filter(p => p !== '');
                
                if (validParts.length === 0) return;

                const isChildDir = validParts.length > 1;
                const childName = validParts[0];
                const isImmediateDir = validParts.length === 1 && entry.is_dir;
                const isImmediateFile = validParts.length === 1 && !entry.is_dir;

                if (isImmediateFile || isImmediateDir) {
                    result.set(childName, {
                        ...entry,
                        name: childName // Show only the basename
                    });
                } else if (isChildDir) {
                    // It's a file/dir inside a subdirectory. 
                    // Make sure the subdirectory exists in our result map.
                    if (!result.has(childName)) {
                        result.set(childName, {
                            name: childName,
                            is_dir: true,
                            size: 0,
                            last_modified: '--'
                        });
                    }
                }
            }
        });

        // Convert map to array and sort (dirs first, then alphabetically)
        return Array.from(result.values()).sort((a, b) => {
            if (a.is_dir && !b.is_dir) return -1;
            if (!a.is_dir && b.is_dir) return 1;
            return a.name.localeCompare(b.name);
        });
    }, [entries, currentPath]);

    const handleNavigate = (dirName: string) => {
        setCurrentPath(prev => {
            const next = prev ? `${prev}${dirName}/` : `${dirName}/`;
            return next;
        });
    };

    const handleNavigateUp = () => {
        setCurrentPath(prev => {
            if (!prev) return '';
            const parts = prev.replace(/\/$/, '').split('/');
            parts.pop();
            return parts.length > 0 ? parts.join('/') + '/' : '';
        });
    };

    const handleNavigateToBreadcrumb = (index: number) => {
        if (index === -1) {
            setCurrentPath('');
            return;
        }
        const parts = currentPath.replace(/\/$/, '').split('/');
        setCurrentPath(parts.slice(0, index + 1).join('/') + '/');
    };

    const breadcrumbs = currentPath.replace(/\/$/, '').split('/').filter(Boolean);

    return (
        /* An archive listing is chrome all the way down - a directory table the
           app draws about the file, with none of the file's own pixels in it -
           so every colour below is an ordinary semantic token.

           The root takes `.vw-ground` rather than `.vw-shell`: the shell is a
           flex column, and the 1000px column inside centres itself with
           `margin: 0 auto`, which in a flex container stops it stretching and
           leaves the table hugging its widest filename. */
        <div className="vw-ground vw-scroll" style={{ width: '100%', height: '100%', overflowY: 'auto', padding: 'var(--space-9)', borderRadius: 'var(--radius-3)' }}>
            <div style={{ paddingBottom: 'var(--space-10)', maxWidth: '1000px', margin: '0 auto' }}>
                <div style={{ display: 'flex', alignItems: 'center', marginBottom: 'var(--space-8)', gap: 'var(--space-4)' }}>
                    <h2 style={{ fontSize: 'var(--text-5)', fontWeight: 'var(--weight-semibold)', margin: 0 }}>{t('preview.archive.title')}</h2>
                    <span style={{ color: 'var(--text-muted)' }}>|</span>
                    
                    {/* Breadcrumbs */}
                    <div style={{ display: 'flex', alignItems: 'center', fontSize: 'var(--text-3)', flexWrap: 'wrap', gap: 'var(--space-2)' }}>
                        <button 
                            onClick={() => handleNavigateToBreadcrumb(-1)}
                            className={`ui-state-row${breadcrumbs.length === 0 ? ' is-inert' : ''}`}
                            style={{ 
                                border: 'none', color: breadcrumbs.length === 0 ? 'var(--text-primary)' : 'var(--accent-primary)', 
                                cursor: breadcrumbs.length === 0 ? 'default' : 'pointer', padding: 'var(--space-2) var(--space-4)', borderRadius: 'var(--radius-1)',
                                fontWeight: breadcrumbs.length === 0 ? 'var(--weight-semibold)' : 'var(--weight-normal)',
                            }}
                        >
                            {t('preview.archive.root')}
                        </button>
                        
                        {breadcrumbs.map((crumb, idx) => {
                            const isLast = idx === breadcrumbs.length - 1;
                            return (
                                <React.Fragment key={idx}>
                                    <ChevronRight size={16} color="var(--text-muted)" />
                                    <button 
                                        onClick={() => !isLast && handleNavigateToBreadcrumb(idx)}
                                        className={`ui-state-row${isLast ? ' is-inert' : ''}`}
                                        style={{ 
                                            border: 'none', color: isLast ? 'var(--text-primary)' : 'var(--accent-primary)', 
                                            cursor: isLast ? 'default' : 'pointer', padding: 'var(--space-2) var(--space-4)', borderRadius: 'var(--radius-1)',
                                            fontWeight: isLast ? 'var(--weight-semibold)' : 'var(--weight-normal)',
                                        }}
                                    >
                                        {crumb}
                                    </button>
                                </React.Fragment>
                            );
                        })}
                    </div>
                </div>

                <div style={{ background: 'var(--surface-color)', borderRadius: 'var(--radius-3)', overflow: 'hidden', border: '1px solid var(--border-color)' }}>
                    {entries.length === 0 ? (
                        <StatusPane tone="info" filled={false} padded>{t('preview.archive.emptyArchive')}</StatusPane>
                    ) : (
                        <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 'var(--text-3)' }}>
                            <thead>
                                <tr style={{ background: 'var(--bar-sunken)', color: 'var(--text-muted)' }}>
                                    <th style={{ padding: 'var(--space-5) var(--space-6)', fontWeight: 'var(--weight-medium)' }}>{t('preview.archive.name')}</th>
                                    <th style={{ padding: 'var(--space-5) var(--space-6)', fontWeight: 'var(--weight-medium)', textAlign: 'right' }}>{t('preview.archive.size')}</th>
                                    <th style={{ padding: 'var(--space-5) var(--space-6)', fontWeight: 'var(--weight-medium)', textAlign: 'right' }}>{t('preview.archive.modified')}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {currentPath !== '' && (
                                    <tr
                                        className="ui-hover-soft" 
                                        onClick={handleNavigateUp}
                                        style={{ borderTop: '1px solid var(--border-hairline)', color: 'var(--accent-primary)', cursor: 'pointer' }}
                                    >
                                        <td style={{ padding: 'var(--space-5) var(--space-6)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                                            <CornerLeftUp size={16} />
                                            ..
                                        </td>
                                        <td style={{ padding: 'var(--space-5) var(--space-6)', textAlign: 'right' }}>--</td>
                                        <td style={{ padding: 'var(--space-5) var(--space-6)', textAlign: 'right', color: 'var(--text-muted)' }}>--</td>
                                    </tr>
                                )}

                                {currentEntries.length === 0 && currentPath !== '' && (
                                    <tr>
                                        <td colSpan={3} style={{ padding: 'var(--space-9)', textAlign: 'center', color: 'var(--text-muted)' }}>{t('preview.archive.emptyFolder')}</td>
                                    </tr>
                                )}

                                {currentEntries.map((entry, idx) => (
                                    <tr 
                                        key={idx} 
                                        className={`ui-state-row${entry.is_dir ? '' : ' is-inert'}`}
                                        onClick={() => entry.is_dir && handleNavigate(entry.name)}
                                        style={{ 
                                            borderTop: '1px solid var(--border-hairline)', 
                                            color: entry.is_dir ? 'var(--accent-primary)' : 'var(--text-primary)',
                                            cursor: entry.is_dir ? 'pointer' : 'default',
                                            '--row-hover': 'var(--surface-hover)',
                                        }}
                                    >
                                        <td style={{ padding: 'var(--space-5) var(--space-6)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                                            {entry.is_dir ? <Folder size={16} /> : <FileIconLucide size={16} />}
                                            {entry.name}
                                            {entry.encrypted && (
                                                <Lock size={14} aria-label={t('preview.archive.encrypted')} style={{ color: 'var(--text-muted)' }}>
                                                    <title>{t('preview.archive.encrypted')}</title>
                                                </Lock>
                                            )}
                                        </td>
                                        <td style={{ padding: 'var(--space-5) var(--space-6)', textAlign: 'right' }}>{entry.is_dir ? '--' : formatSize(entry.size)}</td>
                                        <td style={{ padding: 'var(--space-5) var(--space-6)', textAlign: 'right', color: 'var(--text-muted)' }}>{entry.last_modified}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                </div>
            </div>
        </div>
    );
};
