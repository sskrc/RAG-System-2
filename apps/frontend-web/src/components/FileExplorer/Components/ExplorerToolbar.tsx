import React from 'react';
import { ArrowLeft, Folder, FolderPlus, UploadCloud, Search, List, LayoutGrid, Plus, FileText } from 'lucide-react';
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

    // The two menus are the same on both widths; a phone shows the icons only.
    const createMenu = (onCreateFile || onCreateFolder) && (
        <div className={styles.menuAnchor} ref={createMenuRef}>
            <button
                type="button"
                onClick={() => {
                    setCreateMenuOpen(!createMenuOpen);
                    setUploadMenuOpen(false);
                }}
                aria-haspopup="menu"
                aria-expanded={createMenuOpen}
                aria-label={t('explorer.newItem')}
                title={t('explorer.newItem')}
                className={`ui-secondary-action ${styles.menuTrigger}`}
            >
                <Plus size={16} />
                {!isMobile && t('explorer.newItem')}
            </button>
            {createMenuOpen && (
                <div className={`ui-popup ${styles.menu}`}>
                    {onCreateFile && (
                        <button
                            type="button"
                            onClick={() => {
                                onCreateFile();
                                setCreateMenuOpen(false);
                            }}
                            className="file-context-menu-item"
                        >
                            <FileText size={16} />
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
                            <FolderPlus size={16} />
                            {t('explorer.folder')}
                        </button>
                    )}
                </div>
            )}
        </div>
    );
    const uploadMenu = onUpload && (
        <div className={styles.menuAnchor} ref={uploadMenuRef}>
            <button
                type="button"
                onClick={() => {
                    setUploadMenuOpen(!uploadMenuOpen);
                    setCreateMenuOpen(false);
                }}
                aria-haspopup="menu"
                aria-expanded={uploadMenuOpen}
                aria-label={t('explorer.upload')}
                title={t('explorer.upload')}
                className={`ui-primary-action ${styles.menuTrigger}`}
            >
                <UploadCloud size={16} />
                {!isMobile && t('explorer.upload')}
            </button>
            {uploadMenuOpen && (
                <div className={`ui-popup ${styles.menu}`}>
                    <button
                        type="button"
                        onClick={() => {
                            openFilePicker(fileInputRef ?? null);
                            setUploadMenuOpen(false);
                        }}
                        className="file-context-menu-item"
                    >
                        <FileText size={16} />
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
                            <Folder size={16} />
                            {t('explorer.folder')}
                        </button>
                    )}
                </div>
            )}
        </div>
    );
    const here = pathStack[pathStack.length - 1]?.name;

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
                    className={`ui-icon-button ${styles.backButton}`}
                >
                    <ArrowLeft size={18} />
                </button>
                <div className="explorer-heading">
                    <Breadcrumbs pathStack={pathStack} onNavigate={onNavigate} onDropToFolder={onDropToFolder} touchDropTargetIno={touchDropTargetIno} onUploadToFolder={onUploadToFolder} onUploadTargetChange={onUploadTargetChange} />
                    <h2 className="explorer-title ui-text-ellipsis">{title ?? (canBack && here ? here : t('explorer.title'))}</h2>
                </div>
                {isMobile && (
                    <div className={styles.mobileActions}>
                        {toolbarActions}
                        {createMenu}
                        {uploadMenu}
                    </div>
                )}
            </div>

            {!isMobile && (
                <div className={styles.desktopActions}>
                    <div className={styles.searchField}>
                        <Search size={16} className={styles.searchIcon} />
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
                    <div role="group" aria-label={t('explorer.viewMode')} className={styles.viewModeToggle}>
                        {([
                            { mode: 'list', label: t('explorer.listView'), icon: <List size={16} /> },
                            { mode: 'grid', label: t('explorer.gridView'), icon: <LayoutGrid size={16} /> },
                        ] as const).map(({ mode, label, icon }) => (
                            <button
                                key={mode}
                                type="button"
                                onClick={() => onViewModeChange(mode)}
                                aria-pressed={viewMode === mode}
                                aria-label={label}
                                title={label}
                                className={`${styles.viewModeButton} ${viewMode === mode ? styles.viewModeButtonActive : styles.viewModeButtonIdle}`}
                            >
                                {icon}
                            </button>
                        ))}
                    </div>
                    {toolbarActions}
                    {createMenu}
                    {uploadMenu}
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
