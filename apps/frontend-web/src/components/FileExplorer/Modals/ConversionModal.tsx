import React, { useId, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, Play, AlertTriangle, FileVideo, SlidersHorizontal } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { useUserJobActions } from '../../../contexts/UserJobsContext';
import { useTranslation } from 'react-i18next';
import { isWebmAudioOnly } from '../../../utils/fileUtils';
import { useJobCapabilities, type StartJobRequest } from '../../../services/UserJobService';
import { errorMessage } from '../../../lib/api/errors';
import type { Inode } from '../../../types';
import styles from './ConversionModal.module.css';
import { useModalLayer } from '../../../hooks/useModalLayer';
import { describeRichMetadata, type RichMetadata } from '../richMetadata';
import ConversionAdvancedFields from './ConversionAdvancedFields';
import { useAdvancedConversion } from './useAdvancedConversion';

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

const ConversionModal: React.FC<ConversionModalProps> = ({ isOpen, onClose: close, files, richMetadata }) => {
    const { t } = useTranslation();
    // The files whose job the server took, so that starting again after a
    // refusal asks only for the others.
    const [started, setStarted] = useState<ReadonlySet<string>>(new Set());
    const onClose = () => {
        setStarted(new Set());
        close();
    };
    const modalLayerRef = useModalLayer('all', { onEscape: onClose });
    const titleId = useId();
    const { start } = useUserJobActions();
    const [targetFormat, setTargetFormat] = useState('mp4');
    const [quality, setQuality] = useState('medium');
    const [advancedMode, setAdvancedMode] = useState(false);
    const [startError, setStartError] = useState<string | null>(null);
    const [starting, setStarting] = useState(false);
    const jobs = useJobCapabilities();
    const capabilities = jobs.capabilities?.conversion ?? null;
    const fetchError = jobs.failed || (jobs.capabilities && !capabilities) ? t('conversion.errors.fetchFailed') : null;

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
    const presetFormats = mediaType ? capabilities?.formats[mediaType] : undefined;
    const advancedCapabilities = capabilities?.advanced ?? null;
    const advanced = useAdvancedConversion(advancedCapabilities, mediaType, presetFormats);
    const showAdvanced = advancedMode && !!advancedCapabilities && !!advanced.settings;

    // Re-apply the default format whenever the detected media type changes
    const [prevMediaType, setPrevMediaType] = useState<string | null>(null);
    if (mediaType !== prevMediaType) {
        setPrevMediaType(mediaType);
        const defaultFormat = presetFormats?.[0];
        if (defaultFormat) {
            setTargetFormat(defaultFormat);
        }
    }

    const requestFor = (sourceUuid: string, save: boolean): StartJobRequest | null => {
        if (showAdvanced) {
            const settings = advanced.request();
            return settings ? { kind: 'conversion', source_uuid: sourceUuid, advanced: settings, save_to_storage: save } : null;
        }
        return { kind: 'conversion', source_uuid: sourceUuid, target_format: targetFormat, save_to_storage: save, options: { quality } };
    };

    /**
     * One after another: a refusal (the server's reason, e.g. a container
     * that cannot hold the chosen encoder) stays in the dialog, which stays
     * open for the settings to be changed.
     */
    const handleStart = async (save: boolean) => {
        if (!mediaType || starting) return;
        setStartError(null);
        setStarting(true);
        try {
            for (const { file_uuid: uuid } of files) {
                if (!uuid || started.has(uuid)) continue;
                const request = requestFor(uuid, save);
                if (!request) return;
                await start(request);
                setStarted((prev) => new Set(prev).add(uuid));
            }
            onClose();
        } catch (err: unknown) {
            setStartError(errorMessage(err, t('conversion.errors.startFailed')));
        } finally {
            setStarting(false);
        }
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
                            className={`modal-sheet ${styles.dialog} ${showAdvanced ? styles.dialogWide : ''}`}
                            onClick={e => e.stopPropagation()}
                        >
                            <div className={styles.header}>
                                <h3 id={titleId} className={styles.title}>{t('conversion.title')}</h3>
                                <div className={styles.headerActions}>
                                    {advancedCapabilities && !error && (
                                        <button
                                            type="button"
                                            onClick={() => setAdvancedMode(on => !on)}
                                            aria-pressed={advancedMode}
                                            aria-label={t('conversion.advanced.toggle')}
                                            title={t('conversion.advanced.toggle')}
                                            className={advancedMode ? 'ui-outline-accent' : 'ui-outline-action'}
                                        >
                                            <SlidersHorizontal size={14} /> {t('conversion.advanced.toggleShort')}
                                        </button>
                                    )}
                                    <button type="button" onClick={onClose} aria-label={t('common.close')} title={t('common.close')} className={styles.closeButton}><X size={20} /></button>
                                </div>
                            </div>

                            <div className={styles.body}>
                                <div className={styles.fileSummary}>
                                    {t('conversion.convertingCount', { count: files.length })}
                                    <div className={styles.fileList}>
                                        {files.map(f => (
                                            <div key={f.id} className={styles.fileItem}>
                                                <FileVideo size={14} /> {f.name}
                                                {!f.file_uuid && <span className={styles.fileState}>{t('conversion.state.excluded')}</span>}
                                                {f.file_uuid && started.has(f.file_uuid) && <span className={styles.fileState}>{t('conversion.state.started')}</span>}
                                            </div>
                                        ))}
                                    </div>
                                </div>

                                {error ? (
                                    <div className={styles.errorBanner}>
                                        <AlertTriangle size={16} /> {error}
                                    </div>
                                ) : showAdvanced && advancedCapabilities && advanced.settings && mediaType ? (
                                    <ConversionAdvancedFields
                                        capabilities={advancedCapabilities}
                                        mediaType={mediaType}
                                        settings={advanced.settings}
                                        containers={advanced.containers}
                                        container={advanced.container}
                                        onChange={(patch) => {
                                            setStartError(null);
                                            advanced.update(patch);
                                        }}
                                        streams={files.length === 1 ? richMetadata?.streams : undefined}
                                    />
                                ) : (
                                    <>
                                        <div className={styles.field}>
                                            <label className="ui-field-label">{t('conversion.targetFormat')}</label>
                                            <div className={styles.formatOptions}>
                                                {presetFormats?.map((fmt: string) => (
                                                    <button
                                                        type="button"
                                                        key={fmt}
                                                        onClick={() => setTargetFormat(fmt)}
                                                        aria-pressed={targetFormat === fmt}
                                                        className={`${styles.formatButton} ${(targetFormat === fmt) ? styles.formatButtonSelected : styles.formatButtonIdle}`}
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

                                {startError && (
                                    <div className={`${styles.errorBanner} ${styles.startError}`} role="alert">
                                        <AlertTriangle size={16} /> {startError}
                                    </div>
                                )}
                            </div>

                            <div className={styles.footer}>
                                <button onClick={onClose} className={`ui-secondary-action ${styles.cancelButton}`}>{t('conversion.buttons.cancel')}</button>
                                <button
                                    onClick={() => void handleStart(false)}
                                    disabled={!!error || starting}
                                    className={`ui-secondary-action ${styles.downloadButton}`}
                                >
                                    {t('conversion.buttons.download')}
                                </button>
                                <button
                                    onClick={() => void handleStart(true)}
                                    disabled={!!error || starting}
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
