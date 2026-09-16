import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertTriangle, Loader2, Play, Sparkles, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Thumbnail } from '../Components/Thumbnail';
import { formatSize, isUpscaleableImageFile } from '../../../utils/fileUtils';
import { useIsMobile } from '../../../hooks/useIsMobile';
import { useImageUpscale } from '../../../contexts/ImageUpscaleContext';
import { getCapabilities, type ImageUpscaleCapabilities, type ImageUpscaleModelSpec } from '../../../services/ImageUpscaleService';
import type { Inode } from '../../../types';

interface ImageUpscaleModalProps {
    isOpen: boolean;
    onClose: () => void;
    file: Inode | null;
}

const ImageUpscaleModal: React.FC<ImageUpscaleModalProps> = ({ isOpen, onClose, file }) => {
    const { t } = useTranslation();
    const { addJob } = useImageUpscale();
    const isCompact = useIsMobile();
    const [capabilities, setCapabilities] = useState<ImageUpscaleCapabilities | null>(null);
    const [selectedModelId, setSelectedModelId] = useState('');
    const [loadingCapabilities, setLoadingCapabilities] = useState(false);
    const [startingMode, setStartingMode] = useState<'save' | 'download' | null>(null);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (!isOpen) {
            setCapabilities(null);
            setSelectedModelId('');
            setLoadingCapabilities(false);
            setStartingMode(null);
            setError(null);
            return;
        }

        let mounted = true;
        const load = async () => {
            setLoadingCapabilities(true);
            setError(null);
            try {
                const caps = await getCapabilities();
                if (!mounted) return;
                setCapabilities(caps);
                setSelectedModelId((current) => {
                    if (current && caps.models.some(model => model.id === current)) return current;
                    return caps.default_model_id || caps.models[0]?.id || '';
                });
            } catch (err) {
                console.error('Failed to load image upscale capabilities', err);
                if (mounted) {
                    setCapabilities(null);
                    setError(t('upscale.errors.fetchFailed'));
                }
            } finally {
                if (mounted) {
                    setLoadingCapabilities(false);
                }
            }
        };

        void load();
        return () => {
            mounted = false;
        };
    }, [isOpen, t]);

    useEffect(() => {
        if (!capabilities) return;
        if (selectedModelId && capabilities.models.some(model => model.id === selectedModelId)) return;
        setSelectedModelId(capabilities.default_model_id || capabilities.models[0]?.id || '');
    }, [capabilities, selectedModelId]);

    const selectedFileSupported = Boolean(file && isUpscaleableImageFile(file.name));
    const fileError = !file
        ? t('upscale.errors.noFile')
        : !file.file_uuid
            ? t('upscale.errors.noFileUuid')
            : !selectedFileSupported
                ? t('upscale.errors.unsupported')
                : null;

    const combinedError = error || fileError;
    const canStart = Boolean(file && file.file_uuid && selectedFileSupported && selectedModelId && !loadingCapabilities && !startingMode && !fileError);

    const handleStart = async (saveToStorage: boolean) => {
        if (!file || !file.file_uuid) {
            setError(t('upscale.errors.noFileUuid'));
            return;
        }
        if (!isUpscaleableImageFile(file.name)) {
            setError(t('upscale.errors.unsupported'));
            return;
        }
        if (!selectedModelId) {
            setError(t('upscale.errors.modelMissing'));
            return;
        }

        setStartingMode(saveToStorage ? 'save' : 'download');
        setError(null);
        try {
            await addJob(`uuid:${file.file_uuid}`, selectedModelId, saveToStorage);
            onClose();
        } catch (err: any) {
            console.error('Failed to start image upscale job', err);
            const detail = err?.response?.data?.detail || err?.response?.data?.error || err?.message || '';
            setError(detail ? `${t('upscale.errors.startFailed')}: ${detail}` : t('upscale.errors.startFailed'));
        } finally {
            setStartingMode(null);
        }
    };

    if (!isOpen) return null;

    const models = capabilities?.models || [];
    const outputFormat = (capabilities?.output_format || 'png').toUpperCase();

    return createPortal(
        <AnimatePresence>
            {isOpen && (
                <div
                    className="modal-backdrop modal-backdrop--center"
                    style={{ zIndex: 'var(--z-overlay)', padding: isCompact ? 'var(--space-4)' : 'var(--space-8)', '--backdrop-blur': '10px' }}
                    onClick={onClose}
                >
                    <motion.div
                        initial={{ opacity: 0, scale: 0.96, y: 18 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.96, y: 18 }}
                        transition={{ duration: 0.18 }}
                        style={{
                            width: isCompact ? '100%' : 'min(920px, 100%)',
                            maxHeight: isCompact ? 'calc(100dvh - 16px)' : 'min(92vh, 940px)',
                            background: 'linear-gradient(180deg, var(--sheet-top), var(--sheet-bottom))',
                            borderRadius: 'var(--radius-4)',
                            border: '1px solid var(--border-color)',
                            boxShadow: 'var(--shadow-lg)',
                            overflow: 'hidden',
                            display: 'flex',
                            flexDirection: 'column',
                            pointerEvents: 'auto',
                        }}
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div style={{
                            padding: isCompact ? 'var(--space-6)' : 'var(--space-7) var(--space-8)',
                            borderBottom: '1px solid var(--border-color)',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'flex-start',
                            gap: 'var(--space-6)',
                            background: 'linear-gradient(90deg, var(--accent-soft), var(--info-soft))',
                        }}>
                            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--space-5)' }}>
                                <div style={{
                                    width: isCompact ? '38px' : '42px',
                                    height: isCompact ? '38px' : '42px',
                                    borderRadius: 'var(--radius-3)',
                                    background: 'var(--surface-active)',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    flexShrink: 0,
                                }}>
                                    <Sparkles size={isCompact ? 18 : 20} />
                                </div>
                                <div>
                                    <h3 style={{ margin: 0, color: 'var(--text-primary)', fontSize: isCompact ? 'var(--text-4)' : 'var(--text-5)', fontWeight: 'var(--weight-bold)' }}>
                                        {t('upscale.title')}
                                    </h3>
                                    <p style={{ margin: 'var(--space-3) 0 0', color: 'var(--text-secondary)', fontSize: isCompact ? 'var(--text-2)' : 'var(--text-3)', lineHeight: 'var(--leading-normal)' }}>
                                        {t('upscale.subtitle')}
                                    </p>
                                </div>
                            </div>
                            <button
                                onClick={onClose}
                                style={{
                                    background: 'transparent',
                                    border: 'none',
                                    color: 'var(--text-secondary)',
                                    cursor: 'pointer',
                                    padding: 'var(--space-2)',
                                }}
                            >
                                <X size={20} />
                            </button>
                        </div>

                        <div style={{
                            display: 'grid',
                            gridTemplateColumns: isCompact ? '1fr' : 'minmax(280px, 0.92fr) minmax(0, 1.08fr)',
                            gap: isCompact ? 'var(--space-6)' : 'var(--space-7)',
                            padding: isCompact ? 'var(--space-6)' : 'var(--space-8)',
                            overflow: 'auto',
                        }}>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>
                                <div style={{
                                    padding: isCompact ? 'var(--space-5)' : 'var(--space-6)',
                                    borderRadius: 'var(--radius-4)',
                                    border: '1px solid var(--border-color)',
                                    background: 'var(--surface-color)',
                                }}>
                                    <div style={{
                                        display: 'flex',
                                        alignItems: isCompact ? 'flex-start' : 'center',
                                        gap: 'var(--space-5)',
                                    }}>
                                        <div style={{
                                            width: '72px',
                                            height: '72px',
                                            borderRadius: isCompact ? 'var(--radius-3)' : 'var(--radius-4)',
                                            overflow: 'hidden',
                                            border: '1px solid var(--border-color)',
                                            // What sits on this square is the user's own picture, so the
                                            // floor behind it stays fixed instead of following the theme.
                                            background: 'var(--media-ground)',
                                            flexShrink: 0,
                                        }}>
                                            {file ? <Thumbnail file={file} size={72} /> : null}
                                        </div>
                                        <div style={{ minWidth: 0 }}>
                                            <div style={{ color: 'var(--text-primary)', fontSize: 'var(--text-4)', fontWeight: 'var(--weight-semibold)', wordBreak: 'break-all' }}>
                                                {file?.name || '-'}
                                            </div>
                                            <div style={{ color: 'var(--text-secondary)', fontSize: 'var(--text-2)', marginTop: 'var(--space-2)' }}>
                                                {file ? `${formatSize(file.size)}` : ''}
                                            </div>
                                        </div>
                                    </div>

                                    <div style={{
                                        marginTop: 'var(--space-6)',
                                        display: 'flex',
                                        justifyContent: 'space-between',
                                        gap: 'var(--space-5)',
                                        alignItems: isCompact ? 'flex-start' : 'center',
                                        flexDirection: isCompact ? 'column' : 'row',
                                        flexWrap: 'wrap',
                                        padding: 'var(--space-5)',
                                        borderRadius: 'var(--radius-3)',
                                        background: 'var(--bar-sunken)',
                                        color: 'var(--text-secondary)',
                                        fontSize: 'var(--text-3)',
                                        lineHeight: 'var(--leading-normal)',
                                    }}>
                                        <span>{t('upscale.outputFormat', { format: outputFormat })}</span>
                                        <span style={{ color: 'var(--text-primary)', fontWeight: 'var(--weight-semibold)' }}>{t('upscale.outputFormatShort', { format: outputFormat })}</span>
                                    </div>
                                </div>

                                {combinedError && (
                                    <div style={{
                                        padding: 'var(--space-5) var(--space-6)',
                                        borderRadius: 'var(--radius-3)',
                                        background: 'var(--danger-soft)',
                                        border: '1px solid var(--danger-border)',
                                        color: 'var(--danger)',
                                        display: 'flex',
                                        gap: 'var(--space-4)',
                                        alignItems: 'flex-start',
                                        fontSize: 'var(--text-3)',
                                        lineHeight: 'var(--leading-normal)',
                                    }}>
                                        <AlertTriangle size={16} style={{ marginTop: 'var(--space-1)', flexShrink: 0 }} />
                                        <div>{combinedError}</div>
                                    </div>
                                )}
                            </div>

                            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)', minWidth: 0 }}>
                                <div style={{
                                    display: 'flex',
                                    justifyContent: 'space-between',
                                    alignItems: isCompact ? 'flex-start' : 'baseline',
                                    gap: 'var(--space-5)',
                                    flexDirection: isCompact ? 'column' : 'row',
                                }}>
                                    <div>
                                        <h4 style={{ margin: 0, color: 'var(--text-primary)', fontSize: 'var(--text-4)', fontWeight: 'var(--weight-semibold)' }}>
                                            {t('upscale.modelsTitle')}
                                        </h4>
                                    </div>
                                </div>

                                {loadingCapabilities ? (
                                    <div style={{
                                        minHeight: isCompact ? '220px' : '320px',
                                        borderRadius: 'var(--radius-4)',
                                        border: '1px solid var(--border-color)',
                                        background: 'var(--surface-color)',
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        color: 'var(--text-secondary)',
                                        gap: 'var(--space-4)',
                                    }}>
                                        <Loader2 size={18} className="animate-spin" />
                                        <span>{t('upscale.loading')}</span>
                                    </div>
                                ) : (
                                    <div style={{
                                        display: 'grid',
                                        gap: 'var(--space-4)',
                                    }}>
                                        {models.map((model: ImageUpscaleModelSpec) => {
                                            const selected = model.id === selectedModelId;
                                            return (
                                                <button
                                                    className={`ui-selectable-row ui-selectable-row--card${selected ? ' is-selected' : ''}`}
                                                    key={model.id}
                                                    type="button"
                                                    onClick={() => {
                                                        setSelectedModelId(model.id);
                                                        setError(null);
                                                    }}
                                                    style={{
                                                        textAlign: 'left',
                                                        width: '100%',
                                                        padding: isCompact ? 'var(--space-5)' : 'var(--space-5) var(--space-6)',
                                                        color: 'var(--text-primary)',
                                                        cursor: 'pointer',
                                                        display: 'flex',
                                                        alignItems: 'center',
                                                        justifyContent: 'space-between',
                                                        gap: 'var(--space-5)',
                                                    }}
                                                    aria-pressed={selected}
                                                >
                                                    <div style={{ minWidth: 0, display: 'flex', alignItems: 'center', gap: 'var(--space-4)', flexWrap: 'wrap' }}>
                                                        <span style={{ fontSize: isCompact ? 'var(--text-3)' : 'var(--text-4)', fontWeight: 'var(--weight-bold)', lineHeight: 'var(--leading-tight)' }}>
                                                            {model.label}
                                                        </span>
                                                        {model.id === capabilities?.default_model_id && (
                                                            <span style={{
                                                                padding: 'var(--space-1) var(--space-4)',
                                                                borderRadius: 'var(--radius-pill)',
                                                                background: 'var(--surface-active)',
                                                                color: 'var(--text-primary)',
                                                                fontSize: 'var(--text-2)',
                                                                lineHeight: 'var(--leading-tight)',
                                                            }}>
                                                                {t('upscale.defaultModel')}
                                                            </span>
                                                        )}
                                                    </div>
                                                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', flexShrink: 0 }}>
                                                        <div style={{
                                                            width: '40px',
                                                            height: '40px',
                                                            borderRadius: 'var(--radius-3)',
                                                            background: selected ? 'var(--surface-active)' : 'var(--surface-hover)',
                                                            display: 'flex',
                                                            alignItems: 'center',
                                                            justifyContent: 'center',
                                                            color: 'var(--text-primary)',
                                                            fontSize: 'var(--text-2)',
                                                            fontWeight: 'var(--weight-bold)',
                                                        }}>
                                                            {t('upscale.scaleChip', { scale: model.scale })}
                                                        </div>
                                                        <div style={{
                                                            width: '16px',
                                                            height: '16px',
                                                            borderRadius: 'var(--radius-pill)',
                                                            border: `2px solid ${selected ? 'var(--accent-primary)' : 'var(--border-strong)'}`,
                                                            boxShadow: selected ? 'inset 0 0 0 3px var(--accent-primary)' : 'none',
                                                        }} />
                                                    </div>
                                                </button>
                                            );
                                        })}
                                    </div>
                                )}

                                {!loadingCapabilities && models.length === 0 && !combinedError && (
                                    <div style={{
                                        padding: 'var(--space-6)',
                                        borderRadius: 'var(--radius-4)',
                                        border: '1px solid var(--border-color)',
                                        background: 'var(--surface-color)',
                                        color: 'var(--text-secondary)',
                                        fontSize: 'var(--text-3)',
                                    }}>
                                        {t('upscale.errors.fetchFailed')}
                                    </div>
                                )}
                            </div>
                        </div>

                        <div style={{
                            padding: isCompact ? 'var(--space-6)' : 'var(--space-7) var(--space-8)',
                            borderTop: '1px solid var(--border-color)',
                            display: 'flex',
                            justifyContent: 'flex-end',
                            gap: 'var(--space-5)',
                            alignItems: isCompact ? 'stretch' : 'center',
                            background: 'var(--bar-sunken)',
                            flexDirection: isCompact ? 'column' : 'row',
                        }}>
                            <div style={{
                                display: 'flex',
                                gap: 'var(--space-4)',
                                flexDirection: isCompact ? 'column' : 'row',
                                width: isCompact ? '100%' : 'auto',
                            }}>
                                <button
                                    onClick={onClose}
                                    className="ui-secondary-action"
                                    style={{
                                        padding: 'var(--space-4) var(--space-6)',
                                        borderRadius: 'var(--radius-2)',
                                        minWidth: isCompact ? '0' : '104px',
                                        width: isCompact ? '100%' : 'auto',
                                    }}
                                >
                                    {t('upscale.buttons.cancel')}
                                </button>
                                <button
                                    onClick={() => void handleStart(false)}
                                    disabled={!canStart}
                                    className="ui-secondary-action"
                                    style={{
                                        padding: 'var(--space-4) var(--space-6)',
                                        borderRadius: 'var(--radius-2)',
                                        minWidth: isCompact ? '0' : '144px',
                                        width: isCompact ? '100%' : 'auto',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        gap: 'var(--space-4)',
                                        opacity: canStart ? 1 : 0.6,
                                    }}
                                >
                                    {startingMode === 'download' ? <Loader2 size={16} className="animate-spin" /> : null}
                                    {t('conversion.buttons.download')}
                                </button>
                                <button
                                    onClick={() => void handleStart(true)}
                                    disabled={!canStart}
                                    className="ui-primary-action"
                                    style={{
                                        padding: 'var(--space-4) var(--space-6)',
                                        borderRadius: 'var(--radius-2)',
                                        minWidth: isCompact ? '0' : '132px',
                                        width: isCompact ? '100%' : 'auto',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        gap: 'var(--space-4)',
                                        opacity: canStart ? 1 : 0.6,
                                    }}
                                >
                                    {startingMode === 'save' ? <Loader2 size={16} className="animate-spin" /> : null}
                                    {t('conversion.buttons.save')}
                                    {startingMode === 'save' ? null : <Play size={14} />}
                                </button>
                            </div>
                        </div>
                    </motion.div>
                </div>
            )}
        </AnimatePresence>,
        document.body,
    );
};

export default ImageUpscaleModal;
