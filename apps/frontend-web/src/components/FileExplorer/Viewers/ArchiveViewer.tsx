import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { Folder, File as FileIconLucide, ChevronRight, CornerLeftUp, Lock } from 'lucide-react';
import { formatSize } from '../../../utils/fileUtils';
import { apiFetch, apiFetchOptional, isApiError, errorMessage } from '../../../lib/api';
import StatusPane from '../../common/StatusPane';
import { useFileUrls } from './Common/ShareContext';
import { packageInfoEntry, parsePackageInfo, type PackageInfo } from './archivePackageInfo';
import { isMobilePackage, readMobilePackage } from './Specialized/devForensic/mobilePackage';
import styles from './ArchiveViewer.module.css';
import LazyPreviewOverlay from '../LazyPreviewOverlay';
import type { ArchiveEntry } from '../../../types/api.generated';

interface ArchiveViewerProps {
    entries: ArchiveEntry[];
    /** The server stopped the listing at its limit (`ArchiveContents.truncated`): what is shown is not all there is. */
    truncated?: boolean;
    /** The archive itself: when it is a package that names itself (a jar, a wheel...), its name and version are shown above the listing. */
    source?: { filename: string; fileUuid?: string; shareToken?: string };
}

/** A row of the listing: `path` is the entry's name as the archive spells it, which the server is asked for. */
type ListedEntry = ArchiveEntry & { path?: string };

interface OpenedEntry {
    id: string;
    name: string;
    url: string;
    size: number;
    mime?: string;
}

export const ArchiveViewer: React.FC<ArchiveViewerProps> = ({ entries, truncated = false, source }) => {
    const { t } = useTranslation();
    const [currentPath, setCurrentPath] = useState<string>('');
    const [opened, setOpened] = useState<OpenedEntry | null>(null);
    const [extracting, setExtracting] = useState<{ name: string } | { name: string; error: string } | null>(null);
    const extractRef = useRef<AbortController | null>(null);
    const openedCount = useRef(0);
    const filename = source?.filename;
    const fileUuid = source?.fileUuid;
    const { archiveExtractUrl } = useFileUrls({ shareToken: source?.shareToken });
    const infoEntry = useMemo(() => (filename ? packageInfoEntry(filename, entries) : null), [filename, entries]);
    // An APK, AAB or IPA names itself in a binary manifest, read as bytes (with its icon).
    const mobile = filename ? isMobilePackage(filename) : false;
    const infoKey: string | null = fileUuid ? (mobile ? `${fileUuid}\nmobile` : infoEntry ? `${fileUuid}\n${infoEntry}` : null) : null;
    const [loadedInfo, setLoadedInfo] = useState<{ key: string; info: PackageInfo | null; iconUrl?: string } | null>(null);
    useEffect(() => {
        if (!infoKey || !filename || (!infoEntry && !mobile)) return;
        const controller = new AbortController();
        const { signal } = controller;
        let iconUrl: string | undefined;
        void (async () => {
            let info: PackageInfo | null = null;
            try {
                if (mobile) {
                    info = await readMobilePackage(filename, entries, async (name) => {
                        const res = await apiFetchOptional(archiveExtractUrl(fileUuid, name), { signal });
                        return res ? new Uint8Array(await res.arrayBuffer()) : null;
                    });
                    if (info?.icon && !signal.aborted) iconUrl = URL.createObjectURL(new Blob([info.icon.bytes as BlobPart], { type: info.icon.mime }));
                } else if (infoEntry) {
                    const res = await apiFetchOptional(archiveExtractUrl(fileUuid, infoEntry), { signal });
                    info = parsePackageInfo(filename, res ? await res.text() : '');
                }
            } catch {
                // The listing is what was asked for; a package that does not name itself is shown without.
            }
            if (!signal.aborted) setLoadedInfo({ key: infoKey, info, iconUrl });
        })();
        return () => {
            controller.abort();
            if (iconUrl) URL.revokeObjectURL(iconUrl);
        };
    }, [infoKey, infoEntry, mobile, entries, filename, fileUuid, archiveExtractUrl]);
    const packageInfo = loadedInfo?.key === infoKey ? loadedInfo.info : null;

    // The entry's bytes are asked for once and held as a blob the preview reads:
    // the server says at once whether it is within its limit (413) and cuts
    // nothing short, and the entry is decoded one time.
    const openedUrlRef = useRef<string | null>(null);
    const releaseOpened = useCallback(() => {
        if (openedUrlRef.current) URL.revokeObjectURL(openedUrlRef.current);
        openedUrlRef.current = null;
    }, []);
    const closeOpened = useCallback(() => {
        releaseOpened();
        setOpened(null);
    }, [releaseOpened]);
    useEffect(() => () => extractRef.current?.abort(), []);
    // The viewer goes away with its entry still open. A state updater does not
    // run once the component is gone, so the URL is held in a ref.
    useEffect(() => releaseOpened, [releaseOpened]);
    const openEntry = (entry: ListedEntry) => {
        if (!fileUuid || entry.is_dir || entry.encrypted) return;
        extractRef.current?.abort();
        const controller = new AbortController();
        extractRef.current = controller;
        setExtracting({ name: entry.name });
        void (async () => {
            try {
                const res = await apiFetch(archiveExtractUrl(fileUuid, entry.path ?? entry.name), { signal: controller.signal });
                const blob = await res.blob();
                if (controller.signal.aborted) return;
                openedCount.current += 1;
                setExtracting(null);
                releaseOpened();
                const url = URL.createObjectURL(blob);
                openedUrlRef.current = url;
                setOpened({
                    id: `archive-${fileUuid}-${openedCount.current}`,
                    name: entry.name,
                    url,
                    size: blob.size,
                    mime: blob.type || undefined,
                });
            } catch (error) {
                if (controller.signal.aborted) return;
                const tooLarge = isApiError(error) && error.status === 413;
                setExtracting({
                    name: entry.name,
                    error: tooLarge ? t('preview.archive.entryTooLarge') : errorMessage(error, t('preview.archive.entryFailed')),
                });
            }
        })();
    };

    // Compute the current directory's contents
    const currentEntries = useMemo(() => {
        const result = new Map<string, ListedEntry>();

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
                        name: childName, // Show only the basename
                        path: entry.name,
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

    const canOpenFiles = (entry: ArchiveEntry) => Boolean(fileUuid) && !entry.encrypted;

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
                        {loadedInfo?.iconUrl && <img className={styles.packageIcon} src={loadedInfo.iconUrl} alt="" />}
                        <span className={styles.packageName}>{packageInfo.name}</span>
                        {packageInfo.version && <span className={styles.packageVersion}>{packageInfo.version}</span>}
                        {packageInfo.description && <p className={styles.packageDescription}>{packageInfo.description}</p>}
                        {packageInfo.identifier && <span className={styles.packageMeta}>{t('preview.devForensic.pkg.identifier')}: {packageInfo.identifier}</span>}
                        {packageInfo.sdk && <span className={styles.packageMeta}>{t('preview.devForensic.pkg.sdk')}: {packageInfo.sdk}</span>}
                        {packageInfo.permissions && packageInfo.permissions.length > 0 && (
                            <details className={styles.packagePermissions}>
                                <summary>{t('preview.devForensic.pkg.permissions', { count: packageInfo.permissions.length })}</summary>
                                <ul className={styles.packagePermissionList}>{packageInfo.permissions.map((p) => <li key={p}>{p}</li>)}</ul>
                            </details>
                        )}
                    </div>
                )}

                {extracting && (
                    'error' in extracting ? (
                        <div className={styles.entryStatus} role="alert">{extracting.name}: {extracting.error}</div>
                    ) : (
                        <div className={styles.entryStatus} role="status">{t('preview.archive.extracting', { name: extracting.name })}</div>
                    )
                )}

                {truncated && (
                    <div className={styles.entryStatus} role="note">{t('preview.archive.truncated', { shown: entries.length.toLocaleString() })}</div>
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
                                    // pointer-only: the whole row opens a folder, or a file where
                                    // the archive's own file is known; its name is the button, and
                                    // that click is this one.
                                    <tr
                                        key={idx}
                                        className={`ui-state-row${entry.is_dir || canOpenFiles(entry) ? '' : ' is-inert'} ${styles.entryRow} ${entry.is_dir ? styles.entryRowFolder : styles.entryRowFile}`}
                                        onClick={() => (entry.is_dir ? handleNavigate(entry.name) : openEntry(entry))}
                                    >
                                        <td className={styles.nameCell}>
                                            {entry.is_dir ? (
                                                <button type="button" className={`ui-plain-button ${styles.nameButton}`}>
                                                    <Folder size={16} />
                                                    {entry.name}
                                                </button>
                                            ) : canOpenFiles(entry) ? (
                                                <button type="button" className={`ui-plain-button ${styles.nameButton}`}>
                                                    <FileIconLucide size={16} />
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
            {/* One file of the archive opens as the explorer opens a file of its own: the preview
                in bytes-only form (`DetachedFile`), as a conversation's attachment is. */}
            {opened && (
                <LazyPreviewOverlay
                    filename={opened.name}
                    shareToken={source?.shareToken}
                    detachedFile={{ id: opened.id, url: opened.url, size: opened.size, mime: opened.mime }}
                    onClose={closeOpened}
                />
            )}
        </div>
    );
};
