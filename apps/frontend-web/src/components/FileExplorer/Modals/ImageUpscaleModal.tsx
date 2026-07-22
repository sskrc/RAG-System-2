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
                    className="modal-backdrop"
                    style={{
                        position: 'fixed',
                        inset: 0,
                        zIndex: 10000,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        padding: isCompact ? '8px' : '24px',
                        background: 'rgba(0, 0, 0, 0.62)',
                        backdropFilter: 'blur(10px)',
                    }}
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
                            background: 'linear-gradient(180deg, rgba(26, 28, 42, 0.98), rgba(16, 17, 28, 0.98))',
                            borderRadius: isCompact ? '16px' : '20px',
                            border: '1px solid rgba(255, 255, 255, 0.08)',
                            boxShadow: '0 32px 80px rgba(0, 0, 0, 0.55)',
                            overflow: 'hidden',
                            display: 'flex',
                            flexDirection: 'column',
                            pointerEvents: 'auto',
                        }}
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div style={{
                            padding: isCompact ? '16px' : '20px 24px',
                            borderBottom: '1px solid rgba(255,255,255,0.08)',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'flex-start',
                            gap: '16px',
                            background: 'linear-gradient(90deg, rgba(99, 102, 241, 0.16), rgba(14, 165, 233, 0.08))',
                        }}>
                            <div style={{ display: 'flex', alignItems: 'flex-start', gap: '14px' }}>
                                <div style={{
                                    width: isCompact ? '38px' : '42px',
                                    height: isCompact ? '38px' : '42px',
                                    borderRadius: '14px',
                                    background: 'rgba(255,255,255,0.08)',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    flexShrink: 0,
                                }}>
                                    <Sparkles size={isCompact ? 18 : 20} color="white" />
                                </div>
                                <div>
                                    <h3 style={{ margin: 0, color: 'white', fontSize: isCompact ? '17px' : '18px', fontWeight: 700 }}>
                                        {t('upscale.title')}
                                    </h3>
                                    <p style={{ margin: '6px 0 0', color: 'rgba(255,255,255,0.72)', fontSize: isCompact ? '12px' : '13px', lineHeight: 1.6 }}>
                                        {t('upscale.subtitle')}
                                    </p>
                                </div>
                            </div>
                            <button
                                onClick={onClose}
                                style={{
                                    background: 'transparent',
                                    border: 'none',
                                    color: 'rgba(255,255,255,0.55)',
                                    cursor: 'pointer',
                                    padding: '4px',
                                }}
                            >
                                <X size={20} />
                            </button>
                        </div>

                        <div style={{
                            display: 'grid',
                            gridTemplateColumns: isCompact ? '1fr' : 'minmax(280px, 0.92fr) minmax(0, 1.08fr)',
                            gap: isCompact ? '16px' : '20px',
                            padding: isCompact ? '16px' : '24px',
                            overflow: 'auto',
                        }}>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
                                <div style={{
                                    padding: isCompact ? '14px' : '18px',
                                    borderRadius: isCompact ? '16px' : '18px',
                                    border: '1px solid rgba(255,255,255,0.08)',
                                    background: 'rgba(255,255,255,0.03)',
                                }}>
                                    <div style={{
                                        display: 'flex',
                                        alignItems: isCompact ? 'flex-start' : 'center',
                                        gap: '14px',
                                    }}>
                                        <div style={{
                                            width: '72px',
                                            height: '72px',
                                            borderRadius: isCompact ? '14px' : '18px',
                                            overflow: 'hidden',
                                            border: '1px solid rgba(255,255,255,0.08)',
                                            background: 'rgba(0,0,0,0.18)',
                                            flexShrink: 0,
                                        }}>
                                            {file ? <Thumbnail file={file} size={72} /> : null}
                                        </div>
                                        <div style={{ minWidth: 0 }}>
                                            <div style={{ color: 'white', fontSize: '15px', fontWeight: 600, wordBreak: 'break-all' }}>
                                                {file?.name || '-'}
                                            </div>
                                            <div style={{ color: 'rgba(255,255,255,0.62)', fontSize: '12px', marginTop: '4px' }}>
                                                {file ? `${formatSize(file.size)}` : ''}
                                            </div>
                                        </div>
                                    </div>

                                    <div style={{
                                        marginTop: '16px',
                                        display: 'flex',
                                        justifyContent: 'space-between',
                                        gap: '12px',
                                        alignItems: isCompact ? 'flex-start' : 'center',
                                        flexDirection: isCompact ? 'column' : 'row',
                                        flexWrap: 'wrap',
                                        padding: '12px 14px',
                                        borderRadius: '12px',
                                        background: 'rgba(0,0,0,0.18)',
                                        color: 'rgba(255,255,255,0.72)',
                                        fontSize: '13px',
                                        lineHeight: 1.6,
                                    }}>
                                        <span>{t('upscale.outputFormat', { format: outputFormat })}</span>
                                        <span style={{ color: 'white', fontWeight: 600 }}>{t('upscale.outputFormatShort', { format: outputFormat })}</span>
                                    </div>
                                </div>

                                {combinedError && (
                                    <div style={{
                                        padding: '14px 16px',
                                        borderRadius: '14px',
                                        background: 'rgba(239, 68, 68, 0.12)',
                                        border: '1px solid rgba(239, 68, 68, 0.24)',
                                        color: '#fca5a5',
                                        display: 'flex',
                                        gap: '10px',
                                        alignItems: 'flex-start',
                                        fontSize: '13px',
                                        lineHeight: 1.6,
                                    }}>
                                        <AlertTriangle size={16} style={{ marginTop: '2px', flexShrink: 0 }} />
                                        <div>{combinedError}</div>
                                    </div>
                                )}
                            </div>

                            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', minWidth: 0 }}>
                                <div style={{
                                    display: 'flex',
                                    justifyContent: 'space-between',
                                    alignItems: isCompact ? 'flex-start' : 'baseline',
                                    gap: '12px',
                                    flexDirection: isCompact ? 'column' : 'row',
                                }}>
                                    <div>
                                        <h4 style={{ margin: 0, color: 'white', fontSize: '15px', fontWeight: 600 }}>
                                            {t('upscale.modelsTitle')}
                                        </h4>
                                    </div>
                                </div>

                                {loadingCapabilities ? (
                                    <div style={{
                                        minHeight: isCompact ? '220px' : '320px',
                                        borderRadius: '18px',
                                        border: '1px solid rgba(255,255,255,0.08)',
                                        background: 'rgba(255,255,255,0.03)',
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        color: 'rgba(255,255,255,0.72)',
                                        gap: '10px',
                                    }}>
                                        <Loader2 size={18} className="animate-spin" />
                                        <span>{t('upscale.loading')}</span>
                                    </div>
                                ) : (
                                    <div style={{
                                        display: 'grid',
                                        gap: '10px',
                                    }}>
                                        {models.map((model: ImageUpscaleModelSpec) => {
                                            const selected = model.id === selectedModelId;
                                            return (
                                                <button
                                                    key={model.id}
                                                    type="button"
                                                    onClick={() => {
                                                        setSelectedModelId(model.id);
                                                        setError(null);
                                                    }}
                                                    style={{
                                                        textAlign: 'left',
                                                        width: '100%',
                                                        borderRadius: '16px',
                                                        border: `1px solid ${selected ? 'rgba(99, 102, 241, 0.8)' : 'rgba(255,255,255,0.08)'}`,
                                                        background: selected ? 'rgba(99, 102, 241, 0.14)' : 'rgba(255,255,255,0.03)',
                                                        padding: isCompact ? '12px 14px' : '14px 16px',
                                                        color: 'white',
                                                        cursor: 'pointer',
                                                        transition: 'all 0.18s ease',
                                                        boxShadow: selected ? '0 12px 30px rgba(99, 102, 241, 0.18)' : 'none',
                                                        display: 'flex',
                                                        alignItems: 'center',
                                                        justifyContent: 'space-between',
                                                        gap: '12px',
                                                    }}
                                                    onMouseEnter={(e) => {
                                                        if (!selected) {
                                                            e.currentTarget.style.background = 'rgba(255,255,255,0.05)';
                                                            e.currentTarget.style.borderColor = 'rgba(255,255,255,0.16)';
                                                        }
                                                    }}
                                                    onMouseLeave={(e) => {
                                                        if (!selected) {
                                                            e.currentTarget.style.background = 'rgba(255,255,255,0.03)';
                                                            e.currentTarget.style.borderColor = 'rgba(255,255,255,0.08)';
                                                        }
                                                    }}
                                                    aria-pressed={selected}
                                                >
                                                    <div style={{ minWidth: 0, display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                                                        <span style={{ fontSize: isCompact ? '14px' : '15px', fontWeight: 700, lineHeight: 1.3 }}>
                                                            {model.label}
                                                        </span>
                                                        {model.id === capabilities?.default_model_id && (
                                                            <span style={{
                                                                padding: '3px 8px',
                                                                borderRadius: '999px',
                                                                background: 'rgba(255,255,255,0.08)',
                                                                color: 'rgba(255,255,255,0.8)',
                                                                fontSize: '11px',
                                                                lineHeight: 1.2,
                                                            }}>
                                                                {t('upscale.defaultModel')}
                                                            </span>
                                                        )}
                                                    </div>
                                                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexShrink: 0 }}>
                                                        <div style={{
                                                            width: '40px',
                                                            height: '40px',
                                                            borderRadius: '12px',
                                                            background: selected ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.06)',
                                                            display: 'flex',
                                                            alignItems: 'center',
                                                            justifyContent: 'center',
                                                            color: 'white',
                                                            fontSize: '12px',
                                                            fontWeight: 700,
                                                        }}>
                                                            {t('upscale.scaleChip', { scale: model.scale })}
                                                        </div>
                                                        <div style={{
                                                            width: '16px',
                                                            height: '16px',
                                                            borderRadius: '999px',
                                                            border: `2px solid ${selected ? '#8b5cf6' : 'rgba(255,255,255,0.35)'}`,
                                                            boxShadow: selected ? 'inset 0 0 0 3px rgba(139, 92, 246, 0.65)' : 'none',
                                                        }} />
                                                    </div>
                                                </button>
                                            );
                                        })}
                                    </div>
                                )}

                                {!loadingCapabilities && models.length === 0 && !combinedError && (
                                    <div style={{
                                        padding: '18px',
                                        borderRadius: '16px',
                                        border: '1px solid rgba(255,255,255,0.08)',
                                        background: 'rgba(255,255,255,0.03)',
                                        color: 'rgba(255,255,255,0.72)',
                                        fontSize: '13px',
                                    }}>
                                        {t('upscale.errors.fetchFailed')}
                                    </div>
                                )}
                            </div>
                        </div>

                        <div style={{
                            padding: isCompact ? '16px' : '20px 24px',
                            borderTop: '1px solid rgba(255,255,255,0.08)',
                            display: 'flex',
                            justifyContent: 'flex-end',
                            gap: '12px',
                            alignItems: isCompact ? 'stretch' : 'center',
                            background: 'rgba(0,0,0,0.14)',
                            flexDirection: isCompact ? 'column' : 'row',
                        }}>
                            <div style={{
                                display: 'flex',
                                gap: '10px',
                                flexDirection: isCompact ? 'column' : 'row',
                                width: isCompact ? '100%' : 'auto',
                            }}>
                                <button
                                    onClick={onClose}
                                    className="ui-secondary-action"
                                    style={{
                                        padding: '10px 16px',
                                        borderRadius: '10px',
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
                                        padding: '10px 16px',
                                        borderRadius: '10px',
                                        minWidth: isCompact ? '0' : '144px',
                                        width: isCompact ? '100%' : 'auto',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        gap: '8px',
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
                                        padding: '10px 18px',
                                        borderRadius: '10px',
                                        minWidth: isCompact ? '0' : '132px',
                                        width: isCompact ? '100%' : 'auto',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        gap: '8px',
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
