import React, { useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertTriangle, AudioLines, Loader2, Play, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useModalLayer } from '../../../hooks/useModalLayer';
import { useUserJobActions } from '../../../contexts/UserJobsContext';
import { canSeparate, useJobCapabilities, type SeparationModel, type StemFormat } from '../../../services/UserJobService';
import { errorMessage } from '../../../lib/api';
import type { Inode } from '../../../types';
import { useSeparationModels } from './useSeparationModels';
import styles from './SeparationModal.module.css';

interface SeparationModalProps {
    isOpen: boolean;
    onClose: () => void;
    file: Inode | null;
}

/**
 * Splits a recording (or a video's sound) into stems saved beside it
 * (chat-features-2026-10-22.md U2). The models are the engine's allowed ones;
 * the dialog shares the conversion dialog's vocabulary.
 */
const SeparationModal: React.FC<SeparationModalProps> = ({ isOpen, onClose, file }) => {
    const { t } = useTranslation();
    const modalLayerRef = useModalLayer('all', { onEscape: onClose });
    const titleId = useId();
    const { start } = useUserJobActions();
    const jobs = useJobCapabilities();
    const capabilities = jobs.capabilities?.separation ?? null;
    const models = useSeparationModels();
    const [pickedModel, setPickedModel] = useState('');
    const [pickedFormat, setPickedFormat] = useState<StemFormat | null>(null);
    const [starting, setStarting] = useState(false);
    const [startError, setStartError] = useState<string | null>(null);

    const available = models.status === 'ready' ? models.models : [];
    // The picked model while the engine still offers it, else the first.
    const model: SeparationModel | undefined = available.find((item) => item.id === pickedModel) ?? available[0];
    const format: StemFormat = pickedFormat && capabilities?.formats.includes(pickedFormat) ? pickedFormat : capabilities?.formats[0] ?? 'flac';

    const stemName = (stem: string) => t(`separation.stem.${stem}`, { defaultValue: stem });
    const error = !file
        ? t('separation.errors.noFile')
        : !file.file_uuid || !canSeparate(jobs.capabilities, file.name)
            ? t('separation.errors.unsupported')
            : models.status === 'failed'
                ? t('separation.errors.modelsFailed')
                : models.status === 'ready' && available.length === 0
                    ? t('separation.errors.noModels')
                    : null;

    const handleStart = async () => {
        if (!file?.file_uuid || !model || starting) return;
        setStarting(true);
        setStartError(null);
        try {
            await start({ kind: 'separation', source_uuid: file.file_uuid, model_id: model.id, format, save_to_storage: true });
            onClose();
        } catch (err: unknown) {
            setStartError(errorMessage(err, t('separation.errors.startFailed')));
        } finally {
            setStarting(false);
        }
    };

    if (!isOpen) return null;

    return createPortal(
        <AnimatePresence>
            <div className={`modal-backdrop modal-backdrop--center ${styles.overlay}`} onClick={onClose}>
                <motion.div
                    initial={{ opacity: 0, scale: 0.95, y: 20 }}
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    exit={{ opacity: 0, scale: 0.95, y: 20 }}
                    ref={modalLayerRef}
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby={titleId}
                    className={`modal-sheet ${styles.dialog}`}
                    onClick={(event) => event.stopPropagation()}
                >
                    <div className={styles.header}>
                        <div className={styles.headerLead}>
                            <AudioLines size={20} />
                            <div>
                                <h3 id={titleId} className={styles.title}>{t('separation.title')}</h3>
                                <p className={styles.subtitle}>{t('separation.subtitle')}</p>
                            </div>
                        </div>
                        <button type="button" onClick={onClose} aria-label={t('common.close')} title={t('common.close')} className={styles.closeButton}>
                            <X size={20} />
                        </button>
                    </div>

                    <div className={styles.body}>
                        <div className={styles.fileSummary}>
                            <div className={styles.fileName}>{file?.name ?? '-'}</div>
                            {capabilities && <div>{t('separation.limit', { minutes: capabilities.max_minutes })}</div>}
                        </div>

                        {error ? (
                            <div className={styles.errorBanner}>
                                <AlertTriangle size={16} /> {error}
                            </div>
                        ) : models.status === 'loading' ? (
                            <div className={styles.loading}>
                                <Loader2 size={18} className="animate-spin" /> {t('separation.loading')}
                            </div>
                        ) : (
                            <>
                                <div className={styles.field}>
                                    <span className="ui-field-label">{t('separation.model')}</span>
                                    <div className={styles.modelList}>
                                        {available.map((item) => {
                                            const selected = item.id === model?.id;
                                            return (
                                                <button
                                                    key={item.id}
                                                    type="button"
                                                    aria-pressed={selected}
                                                    onClick={() => setPickedModel(item.id)}
                                                    className={`ui-selectable-row ui-selectable-row--card${selected ? ' is-selected' : ''} ${styles.modelOption}`}
                                                >
                                                    <span className={styles.modelLabel}>{item.label || item.id}</span>
                                                    <span className={styles.modelStems}>
                                                        {t('separation.stems', { stems: item.stems.map(stemName).join(' / ') })}
                                                    </span>
                                                </button>
                                            );
                                        })}
                                    </div>
                                </div>

                                <div className={styles.field}>
                                    <span className="ui-field-label">{t('separation.format')}</span>
                                    <div className={styles.formatOptions}>
                                        {(capabilities?.formats ?? []).map((item) => (
                                            <button
                                                type="button"
                                                key={item}
                                                onClick={() => setPickedFormat(item)}
                                                aria-pressed={format === item}
                                                className={`${styles.formatButton} ${format === item ? styles.formatButtonSelected : styles.formatButtonIdle}`}
                                            >
                                                {item.toUpperCase()}
                                            </button>
                                        ))}
                                    </div>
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
                        <button type="button" onClick={onClose} className="ui-secondary-action">{t('separation.buttons.cancel')}</button>
                        <button type="button" onClick={() => void handleStart()} disabled={!!error || !model || starting} className="ui-primary-action">
                            {starting ? <Loader2 size={16} className="animate-spin" /> : null}
                            {t('separation.buttons.start')}
                            {starting ? null : <Play size={14} />}
                        </button>
                    </div>
                </motion.div>
            </div>
        </AnimatePresence>,
        document.body,
    );
};

export default SeparationModal;
