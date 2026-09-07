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
        viewMode, onViewModeChange, fileInputRef, folderInputRef, onUpload,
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
        <header className="explorer-header" style={{ display: 'flex', gap: '20px', alignItems: 'center', marginBottom: isMobile ? '0' : '24px' }}>
            <div className="explorer-toolbar-left" style={{ display: 'flex', alignItems: 'center', gap: '12px', flex: 1, minWidth: 0 }}>
                {onMenuClick && (
                    <button
                        type="button"
                        onClick={onMenuClick}
                        className="mobile-only-flex glass"
                        style={{
                            padding: '10px',
                            border: 'none',
                            color: 'var(--text-primary)',
                            borderRadius: '12px',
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
                        borderRadius: '8px',
                        padding: '8px',
                        color: !canBack ? 'var(--text-muted)' : 'white',
                        cursor: !canBack ? 'not-allowed' : 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        flexShrink: 0
                    }}
                >
                    <ArrowLeft size={16} />
                </button>
                <div className="explorer-title-container" style={{ minWidth: 0, overflow: 'visible', display: 'flex', flexDirection: isMobile ? 'row' : 'column', flex: 1, alignItems: isMobile ? 'center' : 'stretch', gap: isMobile ? '12px' : '0' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', flex: isMobile ? '1 1 0%' : 1, minWidth: 0, overflow: 'hidden' }}>
                        <Breadcrumbs pathStack={pathStack} onNavigate={onNavigate} onDropToFolder={onDropToFolder} touchDropTargetIno={touchDropTargetIno} isMobile={isMobile} />
                        <h2 className="explorer-title" style={{ fontSize: '18px', fontWeight: 600, userSelect: 'none', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', margin: 0 }}>{t('explorer.title')}</h2>
                    </div>
                    {isMobile && (
                        <div style={{ display: 'flex', gap: '8px', flex: '0 0 auto', justifyContent: 'flex-end', alignItems: 'center', position: 'relative', zIndex: 1 }}>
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
                                            padding: '8px',
                                            border: '1px solid rgba(255,255,255,0.1)',
                                            borderRadius: '8px',
                                            color: 'var(--text-primary)',
                                            cursor: 'pointer',
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            background: 'rgba(255,255,255,0.05)'
                                        }}
                                    >
                                        <Plus size={18} />
                                    </button>
                                    {createMenuOpen && (
                                        <div style={{
                                            position: 'absolute',
                                            top: '100%',
                                            right: 0,
                                            marginTop: '8px',
                                            background: '#1e1e2e',
                                            border: '1px solid rgba(255,255,255,0.1)',
                                            borderRadius: '10px',
                                            boxShadow: '0 10px 25px rgba(0,0,0,0.5)',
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
                                                        width: '100%', padding: '10px 16px', background: 'none', border: 'none', color: 'white',
                                                        textAlign: 'left', cursor: 'pointer', fontSize: '13px', display: 'flex', alignItems: 'center', gap: '8px'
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
                                                        width: '100%', padding: '10px 16px', background: 'none', border: 'none', color: 'white',
                                                        textAlign: 'left', cursor: 'pointer', fontSize: '13px', display: 'flex', alignItems: 'center', gap: '8px'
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
                                            padding: '8px',
                                            border: '1px solid rgba(255,255,255,0.1)',
                                            borderRadius: '8px',
                                            color: 'var(--text-primary)',
                                            cursor: 'pointer',
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            background: 'rgba(255,255,255,0.05)'
                                        }}
                                    >
                                        <UploadCloud size={18} />
                                    </button>
                                    {uploadMenuOpen && (
                                        <div style={{
                                            position: 'absolute',
                                            top: '100%',
                                            right: 0,
                                            marginTop: '8px',
                                            background: '#1e1e2e',
                                            border: '1px solid rgba(255,255,255,0.1)',
                                            borderRadius: '10px',
                                            boxShadow: '0 10px 25px rgba(0,0,0,0.5)',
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
                                                    width: '100%', padding: '10px 16px', background: 'none', border: 'none', color: 'white',
                                                    textAlign: 'left', cursor: 'pointer', fontSize: '13px', display: 'flex', alignItems: 'center', gap: '8px'
                                                }}
                                            >
                                                <UploadCloud size={14} />
                                                {t('explorer.file')}
                                            </button>
                                            {folderInputRef && (
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        openFilePicker(folderInputRef);
                                                        setUploadMenuOpen(false);
                                                    }}
                                                    className="menu-item-hover"
                                                    style={{
                                                        width: '100%', padding: '10px 16px', background: 'none', border: 'none', color: 'white',
                                                        textAlign: 'left', cursor: 'pointer', fontSize: '13px', display: 'flex', alignItems: 'center', gap: '8px'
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
                <div className="explorer-toolbar-right" style={{ display: 'flex', gap: '8px', alignItems: 'center', flexShrink: 0 }}>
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
                                    padding: '8px',
                                    border: '1px solid rgba(255,255,255,0.1)',
                                    borderRadius: '8px',
                                    color: 'var(--text-primary)',
                                    cursor: 'pointer',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    background: 'rgba(255,255,255,0.05)'
                                }}
                            >
                                <Plus size={16} />
                            </button>
                            {createMenuOpen && (
                                <div style={{
                                    position: 'absolute',
                                    top: '100%',
                                    right: 0,
                                    marginTop: '8px',
                                    background: '#1e1e2e',
                                    border: '1px solid rgba(255,255,255,0.1)',
                                    borderRadius: '10px',
                                    boxShadow: '0 10px 25px rgba(0,0,0,0.5)',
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
                                                width: '100%', padding: '10px 16px', background: 'none', border: 'none', color: 'white',
                                                textAlign: 'left', cursor: 'pointer', fontSize: '13px', display: 'flex', alignItems: 'center', gap: '8px'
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
                                                width: '100%', padding: '10px 16px', background: 'none', border: 'none', color: 'white',
                                                textAlign: 'left', cursor: 'pointer', fontSize: '13px', display: 'flex', alignItems: 'center', gap: '8px'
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
                                    padding: '8px',
                                    border: '1px solid rgba(255,255,255,0.1)',
                                    borderRadius: '8px',
                                    color: 'var(--text-primary)',
                                    cursor: 'pointer',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    background: 'rgba(255,255,255,0.05)'
                                }}
                            >
                                <UploadCloud size={16} />
                            </button>
                            {uploadMenuOpen && (
                                <div style={{
                                    position: 'absolute',
                                    top: '100%',
                                    right: 0,
                                    marginTop: '8px',
                                    background: '#1e1e2e',
                                    border: '1px solid rgba(255,255,255,0.1)',
                                    borderRadius: '10px',
                                    boxShadow: '0 10px 25px rgba(0,0,0,0.5)',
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
                                            width: '100%', padding: '10px 16px', background: 'none', border: 'none', color: 'white',
                                            textAlign: 'left', cursor: 'pointer', fontSize: '13px', display: 'flex', alignItems: 'center', gap: '8px'
                                        }}
                                    >
                                        <UploadCloud size={14} />
                                        {t('explorer.file')}
                                    </button>
                                    {folderInputRef && (
                                        <button
                                            type="button"
                                            onClick={() => {
                                                openFilePicker(folderInputRef);
                                                setUploadMenuOpen(false);
                                            }}
                                            className="menu-item-hover"
                                            style={{
                                                width: '100%', padding: '10px 16px', background: 'none', border: 'none', color: 'white',
                                                textAlign: 'left', cursor: 'pointer', fontSize: '13px', display: 'flex', alignItems: 'center', gap: '8px'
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
                                borderRadius: '8px',
                                padding: '8px 12px',
                                paddingLeft: '34px',
                                fontSize: '13px',
                                width: '200px'
                            }}
                        />
                    </div>
                    <div
                        className="glass view-mode-toggle"
                        style={{ display: 'flex', gap: '4px', padding: '4px', borderRadius: '10px', cursor: 'pointer' }}
                        onClick={() => onViewModeChange(viewMode === 'list' ? 'grid' : 'list')}
                    >
                        <button
                            type="button"
                            style={{
                                background: viewMode === 'list' ? 'rgba(255,255,255,0.1)' : 'transparent',
                                border: 'none', color: viewMode === 'list' ? 'var(--accent-primary)' : 'var(--text-muted)',
                                padding: '6px', borderRadius: '6px', cursor: 'pointer', pointerEvents: 'none'
                            }}
                        >
                            <List size={18} />
                        </button>
                        <button
                            type="button"
                            style={{
                                background: viewMode === 'grid' ? 'rgba(255,255,255,0.1)' : 'transparent',
                                border: 'none', color: viewMode === 'grid' ? 'var(--accent-primary)' : 'var(--text-muted)',
                                padding: '6px', borderRadius: '6px', cursor: 'pointer', pointerEvents: 'none'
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
