import React, { useEffect, useId, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, Play, AlertTriangle, FileVideo } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { useUserJobs } from '../../../contexts/UserJobsContext';
import { useTranslation } from 'react-i18next';
import { isWebmAudioOnly } from '../../../utils/fileUtils';
import { getJobCapabilities, type JobCapabilities } from '../../../services/UserJobService';
import type { Inode } from '../../../types';
import styles from './ConversionModal.module.css';
import { useModalLayer } from '../../../hooks/useModalLayer';
import { describeRichMetadata, type RichMetadata } from '../richMetadata';

type ConversionTarget = Pick<Inode, 'id' | 'name' | 'file_uuid' | 'kind'>;

interface ConversionModalProps {
    isOpen: boolean;
    onClose: () => void;
    files: ConversionTarget[];
    richMetadata?: RichMetadata | null;
}

/** What the extracted metadata says the file is: a video or audio stream, or an image's size or MIME. */
const getMetadataMediaType = (metadata?: RichMetadata | null): string | null => {
    if (!metadata) return null;
    const facts = describeRichMetadata(metadata);
    if (facts.hasVideoStream) return 'video';
    if (facts.hasAudioStream) return 'audio';
    if (facts.mime?.startsWith('image/') || (facts.width && facts.height)) return 'image';
    return null;
};

const ConversionModal: React.FC<ConversionModalProps> = ({ isOpen, onClose, files, richMetadata }) => {
    const { t } = useTranslation();
    const modalLayerRef = useModalLayer();
    const titleId = useId();
    const { start } = useUserJobs();
    const [targetFormat, setTargetFormat] = useState('mp4');
    const [quality, setQuality] = useState('medium');
    const [fetchError, setFetchError] = useState<string | null>(null);
    const [capabilities, setCapabilities] = useState<JobCapabilities['conversion']>(null);

    useEffect(() => {
        const fetchCaps = async () => {
            try {
                const caps = (await getJobCapabilities()).conversion;
                setCapabilities(caps);
                setFetchError(caps ? null : t('conversion.errors.fetchFailed'));
            } catch (err) {
                console.error("Failed to fetch conversion capabilities", err);
                setFetchError(t('conversion.errors.fetchFailed'));
            }
        };
        fetchCaps();
    }, [t]);

    const QUALITY_OPTIONS = [
        { label: t('conversion.qualityOptions.high'), value: 'high' },
        { label: t('conversion.qualityOptions.medium'), value: 'medium' },
        { label: t('conversion.qualityOptions.low'), value: 'low' }
    ];

    // Media type and detection error are derived from the selection and the fetched capabilities
    const detection = useMemo((): { mediaType: string | null; error: string | null } => {
        if (!isOpen || files.length === 0 || !capabilities) {
            return { mediaType: null, error: null };
        }
        // Detect type
        const types = new Set<string>();
        files.forEach(f => {
            const ext = f.name.split('.').pop()?.toLowerCase() || '';
            let type = capabilities.extensions[ext];
            const metadataType = files.length === 1 ? getMetadataMediaType(richMetadata) : null;
            if (metadataType) {
                type = metadataType;
            } else if (ext === 'webm' && isWebmAudioOnly(f.name, richMetadata)) {
                type = 'audio';
            }
            if (type) types.add(type);
        });

        if (types.size === 1) {
            return { mediaType: Array.from(types)[0], error: null };
        }
        if (types.size > 1) {
            return { mediaType: null, error: t('conversion.errors.mixedTypes') };
        }
        return { mediaType: null, error: t('conversion.errors.unsupported') };
    }, [isOpen, files, capabilities, richMetadata, t]);
    const mediaType = detection.mediaType;
    const error = fetchError ?? detection.error;

    // Re-apply the default format whenever the detected media type changes
    const [prevMediaType, setPrevMediaType] = useState<string | null>(null);
    if (mediaType !== prevMediaType) {
        setPrevMediaType(mediaType);
        const defaultFormat = mediaType ? capabilities?.formats[mediaType]?.[0] : undefined;
        if (defaultFormat) {
            setTargetFormat(defaultFormat);
        }
    }

    const handleStart = (save: boolean) => {
        if (!mediaType) return;

        files.forEach(file => {
            if (!file.file_uuid) return;
            start({ kind: 'conversion', source_uuid: file.file_uuid, target_format: targetFormat, save_to_storage: save, options: { quality } })
                .catch((err: unknown) => {
                    console.error('Failed to start conversion job', err);
                    alert(t('jobs.conversionStartFailed'));
                });
        });
        onClose();
    };

    if (!isOpen) return null;

    return createPortal(
        <AnimatePresence>
            {isOpen && (
                <>
                    <div
                        className={`modal-backdrop modal-backdrop--center ${styles.overlay}`}
                        onClick={onClose}
                    >
                        <motion.div
                            initial={{ opacity: 0, scale: 0.95, y: 20 }}
                            animate={{ opacity: 1, scale: 1, y: 0 }}
                            exit={{ opacity: 0, scale: 0.95, y: 20 }}
                            ref={modalLayerRef}
                            role="dialog"
                            aria-modal="true"
                            aria-labelledby={titleId}
                            className={`modal-sheet ${styles.dialog}`}
                            onClick={e => e.stopPropagation()}
                        >
                            <div className={styles.header}>
                                <h3 id={titleId} className={styles.title}>{t('conversion.title')}</h3>
                                <button type="button" onClick={onClose} aria-label={t('common.close')} title={t('common.close')} className={styles.closeButton}><X size={20} /></button>
                            </div>

                            <div className={styles.body}>
                                <div className={styles.fileSummary}>
                                    {t('conversion.convertingCount', { count: files.length })}
                                    <div className={styles.fileList}>
                                        {files.map(f => (
                                            <div key={f.id} className={styles.fileItem}>
                                                <FileVideo size={14} /> {f.name}
                                            </div>
                                        ))}
                                    </div>
                                </div>

                                {error ? (
                                    <div className={styles.errorBanner}>
                                        <AlertTriangle size={16} /> {error}
                                    </div>
                                ) : (
                                    <>
                                        <div className={styles.field}>
                                            <label className="ui-field-label">{t('conversion.targetFormat')}</label>
                                            <div className={styles.formatOptions}>
                                                {mediaType && capabilities?.formats[mediaType]?.map((fmt: string) => (
                                                    <button
                                                        key={fmt}
                                                        onClick={() => setTargetFormat(fmt)}
                                                        className={`${styles.formatButton} ${(targetFormat === fmt) ? styles.formatButtonSelected : styles.formatButtonIdle}`}
                                                        style={{
                                                            border: `1px solid ${targetFormat === fmt ? 'var(--accent-primary)' : 'var(--border-color)'}`,
                                                        }}
                                                    >
                                                        {fmt.toUpperCase()}
                                                    </button>
                                                ))}
                                            </div>
                                        </div>

                                        <div className={styles.field}>
                                            <label className="ui-field-label">{t('conversion.quality')}</label>
                                            <select
                                                value={quality}
                                                onChange={(e) => setQuality(e.target.value)}
                                                className={styles.qualitySelect}
                                            >
                                                {QUALITY_OPTIONS.map(opt => (
                                                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                                                ))}
                                            </select>
                                        </div>

                                    </>
                                )}
                            </div>

                            <div className={styles.footer}>
                                <button onClick={onClose} className={`ui-secondary-action ${styles.cancelButton}`}>{t('conversion.buttons.cancel')}</button>
                                <button
                                    onClick={() => handleStart(false)}
                                    disabled={!!error}
                                    className={`ui-secondary-action ${styles.downloadButton}`}
                                >
                                    {t('conversion.buttons.download')}
                                </button>
                                <button
                                    onClick={() => handleStart(true)}
                                    disabled={!!error}
                                    className={`ui-primary-action ${styles.saveButton}`}
                                >
                                    {t('conversion.buttons.save')} <Play size={14} />
                                </button>
                            </div>
                        </motion.div>
                    </div>
                </>
            )}
        </AnimatePresence >,
        document.body
    );
};

export default ConversionModal;
