import React, { useState, useMemo, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Folder, File as FileIconLucide, ChevronRight, CornerLeftUp, Lock } from 'lucide-react';
import { formatSize } from '../../../utils/fileUtils';
import { apiFetchOptional } from '../../../lib/api';
import StatusPane from '../../common/StatusPane';
import { useFileUrls } from './Common/ShareContext';
import { packageInfoEntry, parsePackageInfo, type PackageInfo } from './archivePackageInfo';
import styles from './ArchiveViewer.module.css';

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
    /** The archive itself: when it is a package that names itself (a jar, a wheel...), its name and version are shown above the listing. */
    source?: { filename: string; fileUuid?: string; shareToken?: string };
}

export const ArchiveViewer: React.FC<ArchiveViewerProps> = ({ entries, source }) => {
    const { t } = useTranslation();
    const [currentPath, setCurrentPath] = useState<string>('');
    const filename = source?.filename;
    const fileUuid = source?.fileUuid;
    const { archiveExtractUrl } = useFileUrls({ shareToken: source?.shareToken });
    const infoEntry = useMemo(() => (filename ? packageInfoEntry(filename, entries) : null), [filename, entries]);
    const infoKey = infoEntry && fileUuid ? `${fileUuid}\n${infoEntry}` : null;
    const [loadedInfo, setLoadedInfo] = useState<{ key: string; info: PackageInfo | null } | null>(null);
    useEffect(() => {
        if (!infoKey || !infoEntry || !filename) return;
        let cancelled = false;
        void (async () => {
            let text = '';
            try {
                const res = await apiFetchOptional(archiveExtractUrl(fileUuid, infoEntry));
                text = res ? await res.text() : '';
            } catch {
                // The listing is what was asked for; a package that does not name itself is shown without.
            }
            if (!cancelled) setLoadedInfo({ key: infoKey, info: parsePackageInfo(filename, text) });
        })();
        return () => {
            cancelled = true;
        };
    }, [infoKey, infoEntry, filename, fileUuid, archiveExtractUrl]);
    const packageInfo = loadedInfo?.key === infoKey ? loadedInfo.info : null;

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
        <div className={`vw-ground vw-scroll ${styles.viewer}`}>
            <div className={styles.listingColumn}>
                <div className={styles.header}>
                    <h2 className={styles.title}>{t('preview.archive.title')}</h2>
                    <span className={styles.titleDivider}>|</span>
                    
                    {/* Breadcrumbs */}
                    <div className={styles.breadcrumbs}>
                        <button 
                            onClick={() => handleNavigateToBreadcrumb(-1)}
                            className={`ui-state-row${breadcrumbs.length === 0 ? ' is-inert' : ''} ${styles.crumbButton} ${(breadcrumbs.length === 0) ? styles.crumbButtonCurrent : styles.crumbButtonNavigable}`}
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
                                        className={`ui-state-row${isLast ? ' is-inert' : ''} ${styles.crumbButton} ${isLast ? styles.crumbButtonCurrent : styles.crumbButtonNavigable}`}
                                    >
                                        {crumb}
                                    </button>
                                </React.Fragment>
                            );
                        })}
                    </div>
                </div>

                {packageInfo && (
                    <div className={styles.packageInfo} role="group" aria-label={t('preview.archive.package')}>
                        <span className={styles.packageName}>{packageInfo.name}</span>
                        {packageInfo.version && <span className={styles.packageVersion}>{packageInfo.version}</span>}
                        {packageInfo.description && <p className={styles.packageDescription}>{packageInfo.description}</p>}
                    </div>
                )}

                <div className={styles.listingCard}>
                    {entries.length === 0 ? (
                        <StatusPane tone="info" filled={false} padded>{t('preview.archive.emptyArchive')}</StatusPane>
                    ) : (
                        <table className={styles.entryTable}>
                            <thead>
                                <tr className={styles.headRow}>
                                    <th className={styles.nameHeader}>{t('preview.archive.name')}</th>
                                    <th className={styles.numericHeader}>{t('preview.archive.size')}</th>
                                    <th className={styles.numericHeader}>{t('preview.archive.modified')}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {currentPath !== '' && (
                                    // pointer-only: the whole row goes up; the button in its
                                    // first cell is the same click (it has none of its own).
                                    <tr
                                        className={`ui-hover-soft ${styles.upRow}`}
                                        onClick={handleNavigateUp}
                                    >
                                        <td className={styles.nameCell}>
                                            <button type="button" className={`ui-plain-button ${styles.nameButton}`} aria-label={t('preview.archive.up')}>
                                                <CornerLeftUp size={16} />
                                                ..
                                            </button>
                                        </td>
                                        <td className={styles.sizeCell}>--</td>
                                        <td className={styles.modifiedCell}>--</td>
                                    </tr>
                                )}

                                {currentEntries.length === 0 && currentPath !== '' && (
                                    <tr>
                                        <td colSpan={3} className={styles.emptyFolderCell}>{t('preview.archive.emptyFolder')}</td>
                                    </tr>
                                )}

                                {currentEntries.map((entry, idx) => (
                                    // pointer-only: a folder's whole row opens it; its name is the
                                    // button, and that click is this one. A file opens nothing.
                                    <tr
                                        key={idx}
                                        className={`ui-state-row${entry.is_dir ? '' : ' is-inert'} ${styles.entryRow} ${entry.is_dir ? styles.entryRowFolder : styles.entryRowFile}`}
                                        onClick={() => entry.is_dir && handleNavigate(entry.name)}
                                    >
                                        <td className={styles.nameCell}>
                                            {entry.is_dir ? (
                                                <button type="button" className={`ui-plain-button ${styles.nameButton}`}>
                                                    <Folder size={16} />
                                                    {entry.name}
                                                </button>
                                            ) : (
                                                <>
                                                    <FileIconLucide size={16} />
                                                    {entry.name}
                                                </>
                                            )}
                                            {entry.encrypted && (
                                                <Lock size={14} aria-label={t('preview.archive.encrypted')} className={styles.encryptedIcon}>
                                                    <title>{t('preview.archive.encrypted')}</title>
                                                </Lock>
                                            )}
                                        </td>
                                        <td className={styles.sizeCell}>{entry.is_dir ? '--' : formatSize(entry.size)}</td>
                                        <td className={styles.modifiedCell}>{entry.last_modified}</td>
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
