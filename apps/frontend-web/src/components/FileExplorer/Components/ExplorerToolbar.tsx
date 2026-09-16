import React from 'react';
import { Menu, ArrowLeft, FolderPlus, UploadCloud, Search, List, LayoutGrid, Plus, FileText } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import Breadcrumbs from './Breadcrumbs';

interface ExplorerToolbarProps {
    onMenuClick?: () => void;
    onBack: () => void;
    canBack: boolean;
    pathStack: { id: number | string, name: string }[];
    onNavigate: (id: any, name: string) => void;
    onDropToFolder?: (inos: any[], targetIno: any) => void;
    touchDropTargetIno?: number | null;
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
}

const ExplorerToolbar: React.FC<ExplorerToolbarProps> = (props) => {
    const { t } = useTranslation();
    const {
        onMenuClick, onBack, canBack, pathStack, onNavigate,
        onDropToFolder, touchDropTargetIno,
        onCreateFile, onCreateFolder,
        search, onSearchChange, searchInputRef,
        viewMode, onViewModeChange, fileInputRef, folderInputRef, onUpload, onUploadFolder,
        toolbarActions,
        isMobile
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
        <header className="explorer-header" style={{ display: 'flex', gap: 'var(--space-7)', alignItems: 'center', marginBottom: isMobile ? '0' : 'var(--space-8)' }}>
            <div className="explorer-toolbar-left" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-5)', flex: 1, minWidth: 0 }}>
                {onMenuClick && (
                    <button
                        type="button"
                        onClick={onMenuClick}
                        className="mobile-only-flex glass"
                        style={{
                            padding: 'var(--space-4)',
                            border: 'none',
                            color: 'var(--text-primary)',
                            borderRadius: 'var(--radius-3)',
                            cursor: 'pointer',
                            alignItems: 'center',
                            justifyContent: 'center',
                            flexShrink: 0
                        }}
                    >
                        <Menu size={20} />
                    </button>
                )}
                <button
                    type="button"
                    onClick={onBack}
                    disabled={!canBack}
                    style={{
                        background: 'var(--surface-color)',
                        border: '1px solid var(--border-color)',
                        borderRadius: 'var(--radius-2)',
                        padding: 'var(--space-4)',
                        color: !canBack ? 'var(--text-muted)' : 'var(--text-primary)',
                        cursor: !canBack ? 'not-allowed' : 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        flexShrink: 0
                    }}
                >
                    <ArrowLeft size={16} />
                </button>
                <div style={{ minWidth: 0, overflow: 'visible', display: 'flex', flexDirection: isMobile ? 'row' : 'column', flex: 1, alignItems: isMobile ? 'center' : 'stretch', gap: isMobile ? 'var(--space-5)' : '0' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', flex: isMobile ? '1 1 0%' : 1, minWidth: 0, overflow: 'hidden' }}>
                        <Breadcrumbs pathStack={pathStack} onNavigate={onNavigate} onDropToFolder={onDropToFolder} touchDropTargetIno={touchDropTargetIno} isMobile={isMobile} />
                        <h2 className="explorer-title ui-text-ellipsis" style={{ fontSize: 'var(--text-5)', fontWeight: 'var(--weight-semibold)', userSelect: 'none', margin: 0 }}>{t('explorer.title')}</h2>
                    </div>
                    {isMobile && (
                        <div style={{ display: 'flex', gap: 'var(--space-4)', flex: '0 0 auto', justifyContent: 'flex-end', alignItems: 'center', position: 'relative', zIndex: 1 }}>
                            {toolbarActions}
                            {(onCreateFile || onCreateFolder) && (
                                <div style={{ position: 'relative' }} ref={isMobile ? createMenuRef : null}>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setCreateMenuOpen(!createMenuOpen);
                                            setUploadMenuOpen(false);
                                        }}
                                        className="glass"
                                        title={t('explorer.newItem')}
                                        style={{
                                            padding: 'var(--space-4)',
                                            border: '1px solid var(--border-color)',
                                            borderRadius: 'var(--radius-2)',
                                            color: 'var(--text-primary)',
                                            cursor: 'pointer',
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            background: 'var(--surface-hover)'
                                        }}
                                    >
                                        <Plus size={18} />
                                    </button>
                                    {createMenuOpen && (
                                        <div style={{
                                            position: 'absolute',
                                            top: '100%',
                                            right: 0,
                                            marginTop: 'var(--space-4)',
                                            background: 'var(--bg-elevated)',
                                            border: '1px solid var(--border-color)',
                                            borderRadius: 'var(--radius-2)',
                                            boxShadow: 'var(--shadow-md)',
                                            zIndex: 1000,
                                            minWidth: '132px',
                                            overflow: 'hidden'
                                        }}>
                                            {onCreateFile && (
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        onCreateFile();
                                                        setCreateMenuOpen(false);
                                                    }}
                                                    className="menu-item-hover"
                                                    style={{
                                                        width: '100%', padding: 'var(--space-4) var(--space-6)', border: 'none', color: 'var(--text-primary)',
                                                        textAlign: 'left', cursor: 'pointer', fontSize: 'var(--text-3)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)'
                                                    }}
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
                                                    className="menu-item-hover"
                                                    style={{
                                                        width: '100%', padding: 'var(--space-4) var(--space-6)', border: 'none', color: 'var(--text-primary)',
                                                        textAlign: 'left', cursor: 'pointer', fontSize: 'var(--text-3)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)'
                                                    }}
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
                                <div style={{ position: 'relative' }} ref={isMobile ? uploadMenuRef : null}>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setUploadMenuOpen(!uploadMenuOpen);
                                            setCreateMenuOpen(false);
                                        }}
                                        className="glass"
                                        title={t('explorer.upload')}
                                        style={{
                                            padding: 'var(--space-4)',
                                            border: '1px solid var(--border-color)',
                                            borderRadius: 'var(--radius-2)',
                                            color: 'var(--text-primary)',
                                            cursor: 'pointer',
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            background: 'var(--surface-hover)'
                                        }}
                                    >
                                        <UploadCloud size={18} />
                                    </button>
                                    {uploadMenuOpen && (
                                        <div style={{
                                            position: 'absolute',
                                            top: '100%',
                                            right: 0,
                                            marginTop: 'var(--space-4)',
                                            background: 'var(--bg-elevated)',
                                            border: '1px solid var(--border-color)',
                                            borderRadius: 'var(--radius-2)',
                                            boxShadow: 'var(--shadow-md)',
                                            zIndex: 1000,
                                            minWidth: '132px',
                                            overflow: 'hidden'
                                        }}>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    openFilePicker(fileInputRef ?? null);
                                                    setUploadMenuOpen(false);
                                                }}
                                                className="menu-item-hover"
                                                style={{
                                                    width: '100%', padding: 'var(--space-4) var(--space-6)', border: 'none', color: 'var(--text-primary)',
                                                    textAlign: 'left', cursor: 'pointer', fontSize: 'var(--text-3)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)'
                                                }}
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
                                                    className="menu-item-hover"
                                                    style={{
                                                        width: '100%', padding: 'var(--space-4) var(--space-6)', border: 'none', color: 'var(--text-primary)',
                                                        textAlign: 'left', cursor: 'pointer', fontSize: 'var(--text-3)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)'
                                                    }}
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
                <div className="explorer-toolbar-right" style={{ display: 'flex', gap: 'var(--space-4)', alignItems: 'center', flexShrink: 0 }}>
                    {toolbarActions}
                    {(onCreateFile || onCreateFolder) && (
                        <div style={{ position: 'relative' }} ref={!isMobile ? createMenuRef : null}>
                            <button
                                type="button"
                                onClick={() => {
                                    setCreateMenuOpen(!createMenuOpen);
                                    setUploadMenuOpen(false);
                                }}
                                className="glass"
                                title={t('explorer.newItem')}
                                style={{
                                    padding: 'var(--space-4)',
                                    border: '1px solid var(--border-color)',
                                    borderRadius: 'var(--radius-2)',
                                    color: 'var(--text-primary)',
                                    cursor: 'pointer',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    background: 'var(--surface-hover)'
                                }}
                            >
                                <Plus size={16} />
                            </button>
                            {createMenuOpen && (
                                <div style={{
                                    position: 'absolute',
                                    top: '100%',
                                    right: 0,
                                    marginTop: 'var(--space-4)',
                                    background: 'var(--bg-elevated)',
                                    border: '1px solid var(--border-color)',
                                    borderRadius: 'var(--radius-2)',
                                    boxShadow: 'var(--shadow-md)',
                                    zIndex: 1000,
                                    minWidth: '132px',
                                    overflow: 'hidden'
                                }}>
                                    {onCreateFile && (
                                        <button
                                            type="button"
                                            onClick={() => {
                                                onCreateFile();
                                                setCreateMenuOpen(false);
                                            }}
                                            className="menu-item-hover"
                                            style={{
                                                width: '100%', padding: 'var(--space-4) var(--space-6)', border: 'none', color: 'var(--text-primary)',
                                                textAlign: 'left', cursor: 'pointer', fontSize: 'var(--text-3)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)'
                                            }}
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
                                            className="menu-item-hover"
                                            style={{
                                                width: '100%', padding: 'var(--space-4) var(--space-6)', border: 'none', color: 'var(--text-primary)',
                                                textAlign: 'left', cursor: 'pointer', fontSize: 'var(--text-3)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)'
                                            }}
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
                        <div style={{ position: 'relative' }} ref={!isMobile ? uploadMenuRef : null}>
                            <button
                                type="button"
                                onClick={() => {
                                    setUploadMenuOpen(!uploadMenuOpen);
                                    setCreateMenuOpen(false);
                                }}
                                className="glass"
                                title={t('explorer.upload')}
                                style={{
                                    padding: 'var(--space-4)',
                                    border: '1px solid var(--border-color)',
                                    borderRadius: 'var(--radius-2)',
                                    color: 'var(--text-primary)',
                                    cursor: 'pointer',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    background: 'var(--surface-hover)'
                                }}
                            >
                                <UploadCloud size={16} />
                            </button>
                            {uploadMenuOpen && (
                                <div style={{
                                    position: 'absolute',
                                    top: '100%',
                                    right: 0,
                                    marginTop: 'var(--space-4)',
                                    background: 'var(--bg-elevated)',
                                    border: '1px solid var(--border-color)',
                                    borderRadius: 'var(--radius-2)',
                                    boxShadow: 'var(--shadow-md)',
                                    zIndex: 1000,
                                    minWidth: '132px',
                                    overflow: 'hidden'
                                }}>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            openFilePicker(fileInputRef ?? null);
                                            setUploadMenuOpen(false);
                                        }}
                                        className="menu-item-hover"
                                        style={{
                                            width: '100%', padding: 'var(--space-4) var(--space-6)', border: 'none', color: 'var(--text-primary)',
                                            textAlign: 'left', cursor: 'pointer', fontSize: 'var(--text-3)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)'
                                        }}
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
                                            className="menu-item-hover"
                                            style={{
                                                width: '100%', padding: 'var(--space-4) var(--space-6)', border: 'none', color: 'var(--text-primary)',
                                                textAlign: 'left', cursor: 'pointer', fontSize: 'var(--text-3)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)'
                                            }}
                                        >
                                            <FolderPlus size={14} />
                                            {t('explorer.folder')}
                                        </button>
                                    )}
                                </div>
                            )}
                        </div>
                    )}
                    <div className="explorer-search-container" style={{ position: 'relative' }}>
                        <Search size={14} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                        <input
                            ref={searchInputRef}
                            type="text"
                            placeholder={t('explorer.searchPlaceholder')}
                            value={search}
                            onChange={(e) => onSearchChange(e.target.value)}
                            className="explorer-search-input glass-input"
                            style={{
                                borderRadius: 'var(--radius-2)',
                                padding: 'var(--space-4) var(--space-5)',
                                paddingLeft: 'var(--space-9)',
                                fontSize: 'var(--text-3)',
                                width: '200px'
                            }}
                        />
                    </div>
                    <div
                        className="glass view-mode-toggle"
                        style={{ display: 'flex', gap: 'var(--space-2)', padding: 'var(--space-2)', borderRadius: 'var(--radius-2)', cursor: 'pointer' }}
                        onClick={() => onViewModeChange(viewMode === 'list' ? 'grid' : 'list')}
                    >
                        <button
                            type="button"
                            style={{
                                background: viewMode === 'list' ? 'var(--surface-active)' : 'transparent',
                                border: 'none', color: viewMode === 'list' ? 'var(--accent-primary)' : 'var(--text-muted)',
                                padding: 'var(--space-3)', borderRadius: 'var(--radius-1)', cursor: 'pointer', pointerEvents: 'none'
                            }}
                        >
                            <List size={18} />
                        </button>
                        <button
                            type="button"
                            style={{
                                background: viewMode === 'grid' ? 'var(--surface-active)' : 'transparent',
                                border: 'none', color: viewMode === 'grid' ? 'var(--accent-primary)' : 'var(--text-muted)',
                                padding: 'var(--space-3)', borderRadius: 'var(--radius-1)', cursor: 'pointer', pointerEvents: 'none'
                            }}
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
                        style={{ display: 'none' }}
                        onChange={onUpload}
                        onClick={(event) => {
                            event.currentTarget.value = '';
                        }}
                        multiple
                    />
                    <input
                        type="file"
                        ref={folderInputRef}
                        style={{ display: 'none' }}
                        onChange={onUpload}
                        onClick={(event) => {
                            event.currentTarget.value = '';
                        }}
                        {...({ webkitdirectory: "", directory: "" } as any)}
                    />
                </>
            )}
        </header >
    );
};

export default ExplorerToolbar;
