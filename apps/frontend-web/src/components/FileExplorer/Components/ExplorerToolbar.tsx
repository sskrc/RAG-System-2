import React from 'react';
import { ArrowLeft, FolderPlus, UploadCloud, Search, List, LayoutGrid, Plus, FileText } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import Breadcrumbs from './Breadcrumbs';
import styles from './ExplorerToolbar.module.css';
import type { CrumbId } from './Breadcrumbs';
import DrawerMenuButton from '../../common/DrawerMenuButton';

interface ExplorerToolbarProps<Id extends CrumbId> {
    onMenuClick?: () => void;
    onBack: () => void;
    canBack: boolean;
    pathStack: { id: Id; name: string }[];
    onNavigate: (id: Id, name: string) => void;
    onDropToFolder?: (inos: number[], targetIno: Id) => void;
    touchDropTargetIno?: number | null;
    /** OS files dropped on a crumb: upload into that folder (Breadcrumbs). */
    onUploadToFolder?: (entries: FileSystemEntry[], folder: { id: Id; name: string }) => void;
    onUploadTargetChange?: (folder: { id: Id; name: string } | null) => void;
    onCreateFile?: () => void;
    onCreateFolder?: () => void;
    search: string;
    onSearchChange: (value: string) => void;
    /** Lets Ctrl+F move focus into the search box from anywhere in the explorer. */
    searchInputRef?: React.RefObject<HTMLInputElement | null>;
    viewMode: 'list' | 'grid';
    onViewModeChange: (mode: 'list' | 'grid') => void;
    fileInputRef?: React.RefObject<HTMLInputElement | null>;
    folderInputRef?: React.RefObject<HTMLInputElement | null>;
    onUpload?: (e: React.ChangeEvent<HTMLInputElement>) => void;
    /**
     * Picks a folder to upload. Given, it replaces the `webkitdirectory` input
     * for the folder entry (the input cannot see empty directories); the
     * handler falls back to that input itself where the picker is unavailable.
     */
    onUploadFolder?: () => void | Promise<void>;
    toolbarActions?: React.ReactNode;
    isMobile: boolean;
    /** The page's name under the trail; the explorer's when not given (the conversation files' page names its own). */
    title?: string;
}

const ExplorerToolbar = <Id extends CrumbId>(props: ExplorerToolbarProps<Id>) => {
    const { t } = useTranslation();
    const {
        onMenuClick, onBack, canBack, pathStack, onNavigate,
        onDropToFolder, touchDropTargetIno, onUploadToFolder, onUploadTargetChange,
        onCreateFile, onCreateFolder,
        search, onSearchChange, searchInputRef,
        viewMode, onViewModeChange, fileInputRef, folderInputRef, onUpload, onUploadFolder,
        toolbarActions,
        isMobile,
        title,
    } = props;

    const [createMenuOpen, setCreateMenuOpen] = React.useState(false);
    const [uploadMenuOpen, setUploadMenuOpen] = React.useState(false);
    const createMenuRef = React.useRef<HTMLDivElement>(null);
    const uploadMenuRef = React.useRef<HTMLDivElement>(null);

    const openFilePicker = (inputRef: React.RefObject<HTMLInputElement | null> | null | undefined) => {
        const input = inputRef?.current;
        if (!input) return;

        input.value = '';
        const showPicker = (input as HTMLInputElement & { showPicker?: () => void }).showPicker;
        if (typeof showPicker === 'function') {
            try {
                showPicker.call(input);
                return;
            } catch {
                // Fall back to the legacy click path.
            }
        }

        input.click();
    };

    React.useEffect(() => {
        const handlePointerDownOutside = (event: PointerEvent | MouseEvent | TouchEvent) => {
            if (createMenuRef.current && !createMenuRef.current.contains(event.target as Node)) {
                setCreateMenuOpen(false);
            }
            if (uploadMenuRef.current && !uploadMenuRef.current.contains(event.target as Node)) {
                setUploadMenuOpen(false);
            }
        };

        document.addEventListener('pointerdown', handlePointerDownOutside);
        document.addEventListener('mousedown', handlePointerDownOutside);
        document.addEventListener('touchstart', handlePointerDownOutside, { passive: true });

        return () => {
            document.removeEventListener('pointerdown', handlePointerDownOutside);
            document.removeEventListener('mousedown', handlePointerDownOutside);
            document.removeEventListener('touchstart', handlePointerDownOutside);
        };
    }, []);

    return (
        <header className="explorer-header">
            <div className="explorer-toolbar-left">
                {onMenuClick && (
                    <DrawerMenuButton onClick={onMenuClick} className={styles.menuButton} />
                )}
                <button
                    type="button"
                    onClick={onBack}
                    disabled={!canBack}
                    aria-label={t('common.back')}
                    title={t('common.back')}
                    className={`${styles.backButton} ${!canBack ? styles.backButtonDisabled : styles.backButtonEnabled}`}
                >
                    <ArrowLeft size={16} />
                </button>
                <div className="explorer-heading">
                    {/* `flex: 1` is `1 1 0%`; the two branches this used to switch between were the same value. */}
                    <div className={styles.headingText}>
                        <Breadcrumbs pathStack={pathStack} onNavigate={onNavigate} onDropToFolder={onDropToFolder} touchDropTargetIno={touchDropTargetIno} onUploadToFolder={onUploadToFolder} onUploadTargetChange={onUploadTargetChange} />
                        <h2 className="explorer-title ui-text-ellipsis">{title ?? t('explorer.title')}</h2>
                    </div>
                    {isMobile && (
                        <div className={styles.mobileActions}>
                            {toolbarActions}
                            {(onCreateFile || onCreateFolder) && (
                                <div className={styles.createMenuAnchor} ref={isMobile ? createMenuRef : null}>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setCreateMenuOpen(!createMenuOpen);
                                            setUploadMenuOpen(false);
                                        }}
                                        className={`glass ${styles.createButton}`}
                                        title={t('explorer.newItem')}
                                    >
                                        <Plus size={18} />
                                    </button>
                                    {createMenuOpen && (
                                        <div className={styles.createMenu}>
                                            {onCreateFile && (
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        onCreateFile();
                                                        setCreateMenuOpen(false);
                                                    }}
                                                    className="file-context-menu-item"
                                                >
                                                    <FileText size={14} />
                                                    {t('explorer.file')}
                                                </button>
                                            )}
                                            {onCreateFolder && (
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        onCreateFolder();
                                                        setCreateMenuOpen(false);
                                                    }}
                                                    className="file-context-menu-item"
                                                >
                                                    <FolderPlus size={14} />
                                                    {t('explorer.folder')}
                                                </button>
                                            )}
                                        </div>
                                    )}
                                </div>
                            )}
                            {onUpload && (
                                <div className={styles.uploadMenuAnchor} ref={isMobile ? uploadMenuRef : null}>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setUploadMenuOpen(!uploadMenuOpen);
                                            setCreateMenuOpen(false);
                                        }}
                                        className={`glass ${styles.uploadButton}`}
                                        title={t('explorer.upload')}
                                    >
                                        <UploadCloud size={18} />
                                    </button>
                                    {uploadMenuOpen && (
                                        <div className={styles.uploadMenu}>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    openFilePicker(fileInputRef ?? null);
                                                    setUploadMenuOpen(false);
                                                }}
                                                className="file-context-menu-item"
                                            >
                                                <UploadCloud size={14} />
                                                {t('explorer.file')}
                                            </button>
                                            {folderInputRef && (
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        if (onUploadFolder) void onUploadFolder();
                                                        else openFilePicker(folderInputRef);
                                                        setUploadMenuOpen(false);
                                                    }}
                                                    className="file-context-menu-item"
                                                >
                                                    <FolderPlus size={14} />
                                                    {t('explorer.folder')}
                                                </button>
                                            )}
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    )}
                </div>
            </div>

            {!isMobile && (
                <div className={styles.desktopActions}>
                    {toolbarActions}
                    {(onCreateFile || onCreateFolder) && (
                        <div className={styles.createMenuAnchor} ref={!isMobile ? createMenuRef : null}>
                            <button
                                type="button"
                                onClick={() => {
                                    setCreateMenuOpen(!createMenuOpen);
                                    setUploadMenuOpen(false);
                                }}
                                className={`glass ${styles.createButton}`}
                                title={t('explorer.newItem')}
                            >
                                <Plus size={16} />
                            </button>
                            {createMenuOpen && (
                                <div className={styles.createMenu}>
                                    {onCreateFile && (
                                        <button
                                            type="button"
                                            onClick={() => {
                                                onCreateFile();
                                                setCreateMenuOpen(false);
                                            }}
                                            className="file-context-menu-item"
                                        >
                                            <FileText size={14} />
                                            {t('explorer.file')}
                                        </button>
                                    )}
                                    {onCreateFolder && (
                                        <button
                                            type="button"
                                            onClick={() => {
                                                onCreateFolder();
                                                setCreateMenuOpen(false);
                                            }}
                                            className="file-context-menu-item"
                                        >
                                            <FolderPlus size={14} />
                                            {t('explorer.folder')}
                                        </button>
                                    )}
                                </div>
                            )}
                        </div>
                    )}
                    {onUpload && (
                        <div className={styles.uploadMenuAnchor} ref={!isMobile ? uploadMenuRef : null}>
                            <button
                                type="button"
                                onClick={() => {
                                    setUploadMenuOpen(!uploadMenuOpen);
                                    setCreateMenuOpen(false);
                                }}
                                className={`glass ${styles.uploadButton}`}
                                title={t('explorer.upload')}
                            >
                                <UploadCloud size={16} />
                            </button>
                            {uploadMenuOpen && (
                                <div className={styles.uploadMenu}>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            openFilePicker(fileInputRef ?? null);
                                            setUploadMenuOpen(false);
                                        }}
                                        className="file-context-menu-item"
                                    >
                                        <UploadCloud size={14} />
                                        {t('explorer.file')}
                                    </button>
                                    {folderInputRef && (
                                        <button
                                            type="button"
                                            onClick={() => {
                                                if (onUploadFolder) void onUploadFolder();
                                                else openFilePicker(folderInputRef);
                                                setUploadMenuOpen(false);
                                            }}
                                            className="file-context-menu-item"
                                        >
                                            <FolderPlus size={14} />
                                            {t('explorer.folder')}
                                        </button>
                                    )}
                                </div>
                            )}
                        </div>
                    )}
                    <div className={styles.searchField}>
                        <Search size={14} className={styles.searchIcon} />
                        <input
                            ref={searchInputRef}
                            type="text"
                            placeholder={t('explorer.searchPlaceholder')}
                            value={search}
                            onChange={(e) => onSearchChange(e.target.value)}
                            className={`glass-input ${styles.searchInput}`}
                        />
                    </div>
                    {/* Each button picks its own view. The wrapper used to take
                        the click and flip the view, so pressing the view that
                        was already showing switched away from it. */}
                    <div role="group" aria-label={t('explorer.viewMode')} className={`glass ${styles.viewModeToggle}`}>
                        <button
                            type="button"
                            onClick={() => onViewModeChange('list')}
                            aria-pressed={viewMode === 'list'}
                            aria-label={t('explorer.listView')}
                            title={t('explorer.listView')}
                            className={`${styles.viewModeButton} ${(viewMode === 'list') ? styles.viewModeButtonActive : styles.viewModeButtonIdle}`}
                        >
                            <List size={18} />
                        </button>
                        <button
                            type="button"
                            onClick={() => onViewModeChange('grid')}
                            aria-pressed={viewMode === 'grid'}
                            aria-label={t('explorer.gridView')}
                            title={t('explorer.gridView')}
                            className={`${styles.viewModeButton} ${(viewMode === 'grid') ? styles.viewModeButtonActive : styles.viewModeButtonIdle}`}
                        >
                            <LayoutGrid size={18} />
                        </button>
                    </div>
                </div>
            )}

            {onUpload && (
                <>
                    <input
                        type="file"
                        ref={fileInputRef}
                        className={styles.uploadFileInput}
                        onChange={onUpload}
                        onClick={(event) => {
                            event.currentTarget.value = '';
                        }}
                        multiple
                    />
                    <input
                        type="file"
                        ref={folderInputRef}
                        className={styles.uploadFolderInput}
                        onChange={onUpload}
                        onClick={(event) => {
                            event.currentTarget.value = '';
                        }}
                        {...{ webkitdirectory: '', directory: '' }}
                    />
                </>
            )}
        </header >
    );
};

export default ExplorerToolbar;
