import React, { useEffect, useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertTriangle, Loader2, Play, Sparkles, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Thumbnail } from '../Components/Thumbnail';
import { formatSize, isUpscaleableImageFile } from '../../../utils/fileUtils';
import { useIsMobile } from '../../../hooks/useIsMobile';
import { useUserJobs } from '../../../contexts/UserJobsContext';
import { getJobCapabilities, type JobCapabilities, type UpscaleModel } from '../../../services/UserJobService';
import type { Inode } from '../../../types';
import { errorMessage } from '../../../lib/api';
import styles from './ImageUpscaleModal.module.css';
import { useModalLayer } from '../../../hooks/useModalLayer';

interface ImageUpscaleModalProps {
    isOpen: boolean;
    onClose: () => void;
    file: Inode | null;
}

const ImageUpscaleModal: React.FC<ImageUpscaleModalProps> = ({ isOpen, onClose, file }) => {
    const { t } = useTranslation();
    const modalLayerRef = useModalLayer();
    const titleId = useId();
    const { start } = useUserJobs();
    const isCompact = useIsMobile();
    const [capabilities, setCapabilities] = useState<JobCapabilities['upscale']>(null);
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
                const caps = (await getJobCapabilities()).upscale;
                if (!mounted) return;
                if (!caps) {
                    setCapabilities(null);
                    setError(t('upscale.errors.fetchFailed'));
                    return;
                }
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
            await start({ kind: 'upscale', source_uuid: file.file_uuid, model_id: selectedModelId, save_to_storage: saveToStorage });
            onClose();
        } catch (err) {
            console.error('Failed to start image upscale job', err);
            const detail = errorMessage(err, '');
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
                    className={`modal-backdrop modal-backdrop--center upscale-backdrop ${styles.backdrop}`}
                    onClick={onClose}
                >
                    <motion.div ref={modalLayerRef} role="dialog" aria-modal="true" aria-labelledby={titleId} className={`upscale-dialog ${styles.dialog}`}
                        initial={{ opacity: 0, scale: 0.96, y: 18 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.96, y: 18 }}
                        transition={{ duration: 0.18 }}
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className={`upscale-head ${styles.header}`}>
                            <div className={styles.headerLead}>
                                <div className={`upscale-icon ${styles.headerIcon}`}>
                                    <Sparkles size={isCompact ? 18 : 20} />
                                </div>
                                <div>
                                    <h3 id={titleId} className={`upscale-title ${styles.title}`}>
                                        {t('upscale.title')}
                                    </h3>
                                    <p className={`upscale-subtitle ${styles.subtitle}`}>
                                        {t('upscale.subtitle')}
                                    </p>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={onClose}
                                aria-label={t('common.close')}
                                title={t('common.close')}
                                className={styles.closeButton}
                            >
                                <X size={20} />
                            </button>
                        </div>

                        <div className={`upscale-body ${styles.body}`}>
                            <div className={styles.sourceColumn}>
                                <div className={`upscale-panel ${styles.filePanel}`}>
                                    <div className={`upscale-panel-head ${styles.fileSummary}`}>
                                        <div className={`upscale-preview ${styles.filePreview}`}>
                                            {file ? <Thumbnail file={file} size={72} /> : null}
                                        </div>
                                        <div className={styles.fileInfo}>
                                            <div className={styles.fileName}>
                                                {file?.name || '-'}
                                            </div>
                                            <div className={styles.fileSize}>
                                                {file ? `${formatSize(file.size)}` : ''}
                                            </div>
                                        </div>
                                    </div>

                                    <div className={`upscale-row ${styles.outputFormatRow}`}>
                                        <span>{t('upscale.outputFormat', { format: outputFormat })}</span>
                                        <span className={styles.outputFormatValue}>{t('upscale.outputFormatShort', { format: outputFormat })}</span>
                                    </div>
                                </div>

                                {combinedError && (
                                    <div className={styles.errorBanner}>
                                        <AlertTriangle size={16} className={styles.errorIcon} />
                                        <div>{combinedError}</div>
                                    </div>
                                )}
                            </div>

                            <div className={styles.modelColumn}>
                                <div className={`upscale-row--baseline ${styles.modelsHeader}`}>
                                    <div>
                                        <h4 className={styles.modelsTitle}>
                                            {t('upscale.modelsTitle')}
                                        </h4>
                                    </div>
                                </div>

                                {loadingCapabilities ? (
                                    <div className={`upscale-stage ${styles.modelsLoading}`}>
                                        <Loader2 size={18} className="animate-spin" />
                                        <span>{t('upscale.loading')}</span>
                                    </div>
                                ) : (
                                    <div className={styles.modelList}>
                                        {models.map((model: UpscaleModel) => {
                                            const selected = model.id === selectedModelId;
                                            return (
                                                <button
                                                    className={`ui-selectable-row ui-selectable-row--card${selected ? ' is-selected' : ''} upscale-option ${styles.modelOption}`}
                                                    key={model.id}
                                                    type="button"
                                                    onClick={() => {
                                                        setSelectedModelId(model.id);
                                                        setError(null);
                                                    }}
                                                    aria-pressed={selected}
                                                >
                                                    <div className={styles.modelLabelGroup}>
                                                        <span className={`upscale-option-label ${styles.modelLabel}`}>
                                                            {model.label}
                                                        </span>
                                                        {model.id === capabilities?.default_model_id && (
                                                            <span className={styles.defaultBadge}>
                                                                {t('upscale.defaultModel')}
                                                            </span>
                                                        )}
                                                    </div>
                                                    <div className={styles.modelMeta}>
                                                        <div className={`${styles.scaleChip} ${selected ? styles.scaleChipSelected : styles.scaleChipUnselected}`}>
                                                            {t('upscale.scaleChip', { scale: model.scale })}
                                                        </div>
                                                        <div className={`${styles.selectionRadio} ${selected ? styles.selectionRadioSelected : styles.selectionRadioUnselected}`} style={{
                                                            border: `2px solid ${selected ? 'var(--accent-primary)' : 'var(--border-strong)'}`,
                                                        }} />
                                                    </div>
                                                </button>
                                            );
                                        })}
                                    </div>
                                )}

                                {!loadingCapabilities && models.length === 0 && !combinedError && (
                                    <div className={styles.emptyModelsNote}>
                                        {t('upscale.errors.fetchFailed')}
                                    </div>
                                )}
                            </div>
                        </div>

                        <div className={`upscale-foot ${styles.footer}`}>
                            <div className={`upscale-actions ${styles.actions}`}>
                                <button
                                    onClick={onClose}
                                    className={`ui-secondary-action upscale-action ${styles.actionButton}`}
                                >
                                    {t('upscale.buttons.cancel')}
                                </button>
                                <button
                                    onClick={() => void handleStart(false)}
                                    disabled={!canStart}
                                    className={`ui-secondary-action upscale-action--wide ${styles.actionButton} ${canStart ? styles.actionButtonEnabled : styles.actionButtonDisabled}`}
                                >
                                    {startingMode === 'download' ? <Loader2 size={16} className="animate-spin" /> : null}
                                    {t('conversion.buttons.download')}
                                </button>
                                <button
                                    onClick={() => void handleStart(true)}
                                    disabled={!canStart}
                                    className={`ui-primary-action upscale-action--primary ${styles.actionButton} ${canStart ? styles.actionButtonEnabled : styles.actionButtonDisabled}`}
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
