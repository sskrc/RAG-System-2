import React, { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { X, Play, AlertTriangle, FileVideo } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { useConversion } from '../../../contexts/ConversionContext';
import { useTranslation } from 'react-i18next';
import { isWebmAudioOnly } from '../../../utils/fileUtils';
import { getCapabilities, type Capabilities } from '../../../services/ConversionService';
import type { Inode } from '../../../types';

type ConversionTarget = Pick<Inode, 'id' | 'name' | 'file_uuid' | 'kind'>;

interface ConversionModalProps {
    isOpen: boolean;
    onClose: () => void;
    files: ConversionTarget[];
    richMetadata?: any;
}

const getMetadataMediaType = (metadata?: any): string | null => {
    const streams = Array.isArray(metadata?.streams) ? metadata.streams : [];
    if (streams.some((stream: any) => stream?.codec_type === 'video')) return 'video';
    if (streams.some((stream: any) => stream?.codec_type === 'audio')) return 'audio';

    const mime = metadata?.MIMEType || metadata?.mime || metadata?.mime_type;
    if (typeof mime === 'string' && mime.startsWith('image/')) return 'image';
    if (metadata?.ImageWidth || metadata?.ExifImageWidth || metadata?.PixelWidth) return 'image';

    return null;
};

const ConversionModal: React.FC<ConversionModalProps> = ({ isOpen, onClose, files, richMetadata }) => {
    const { t } = useTranslation();
    const { addJob } = useConversion();
    const [targetFormat, setTargetFormat] = useState('mp4');
    const [quality, setQuality] = useState('medium');
    const [fetchError, setFetchError] = useState<string | null>(null);
    const [capabilities, setCapabilities] = useState<Capabilities | null>(null);

    useEffect(() => {
        const fetchCaps = async () => {
            try {
                const caps = await getCapabilities();
                setCapabilities(caps);
                setFetchError(null);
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
            // Backend resolves uuid: prefix to physical path
            addJob(`uuid:${file.file_uuid}`, targetFormat, save, { quality });
        });
        onClose();
    };

    if (!isOpen) return null;

    return createPortal(
        <AnimatePresence>
            {isOpen && (
                <>
                    <div
                        className="modal-backdrop modal-backdrop--center"
                        style={{ zIndex: 'var(--z-overlay)' }}
                        onClick={onClose}
                    >
                        <motion.div
                            initial={{ opacity: 0, scale: 0.95, y: 20 }}
                            animate={{ opacity: 1, scale: 1, y: 0 }}
                            exit={{ opacity: 0, scale: 0.95, y: 20 }}
                            style={{
                                width: '500px',
                                background: 'var(--bg-elevated)',
                                borderRadius: '16px',
                                border: '1px solid var(--border-color)',
                                boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)',
                                overflow: 'hidden',
                                display: 'flex',
                                flexDirection: 'column',
                                pointerEvents: 'auto'
                            }}
                            onClick={e => e.stopPropagation()}
                        >
                            <div style={{ padding: '20px 24px', borderBottom: '1px solid var(--border-color)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <h3 style={{ margin: 0, color: 'var(--text-primary)', fontSize: '16px' }}>{t('conversion.title')}</h3>
                                <button onClick={onClose} style={{ background: 'none', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer' }}><X size={20} /></button>
                            </div>

                            <div style={{ padding: '24px' }}>
                                <div style={{ marginBottom: '20px', color: 'var(--text-secondary)', fontSize: '13px' }}>
                                    {t('conversion.convertingCount', { count: files.length })}
                                    <div style={{ marginTop: '8px', maxHeight: '100px', overflowY: 'auto', background: 'rgba(0,0,0,0.2)', padding: '8px', borderRadius: '8px' }}>
                                        {files.map(f => (
                                            <div key={f.id} style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
                                                <FileVideo size={14} /> {f.name}
                                            </div>
                                        ))}
                                    </div>
                                </div>

                                {error ? (
                                    <div style={{ padding: '12px', background: 'var(--danger-soft)', color: 'var(--danger)', borderRadius: '8px', display: 'flex', gap: '8px', fontSize: '13px' }}>
                                        <AlertTriangle size={16} /> {error}
                                    </div>
                                ) : (
                                    <>
                                        <div style={{ marginBottom: '16px' }}>
                                            <label style={{ display: 'block', color: 'var(--text-secondary)', fontSize: '12px', marginBottom: '6px' }}>{t('conversion.targetFormat')}</label>
                                            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                                                {mediaType && capabilities?.formats[mediaType]?.map((fmt: string) => (
                                                    <button
                                                        key={fmt}
                                                        onClick={() => setTargetFormat(fmt)}
                                                        style={{
                                                            padding: '8px 16px',
                                                            borderRadius: '8px',
                                                            border: `1px solid ${targetFormat === fmt ? 'var(--accent-primary)' : 'var(--border-color)'}`,
                                                            background: targetFormat === fmt ? 'var(--accent-soft)' : 'var(--surface-hover)',
                                                            color: 'var(--text-primary)',
                                                            cursor: 'pointer',
                                                            fontSize: '13px'
                                                        }}
                                                    >
                                                        {fmt.toUpperCase()}
                                                    </button>
                                                ))}
                                            </div>
                                        </div>

                                        <div style={{ marginBottom: '16px' }}>
                                            <label style={{ display: 'block', color: 'var(--text-secondary)', fontSize: '12px', marginBottom: '6px' }}>{t('conversion.quality')}</label>
                                            <select
                                                value={quality}
                                                onChange={(e) => setQuality(e.target.value)}
                                                style={{
                                                    width: '100%',
                                                    padding: '10px',
                                                    borderRadius: '8px',
                                                    background: '#0f0f16',
                                                    border: '1px solid var(--border-color)',
                                                    color: 'var(--on-solid)'
                                                }}
                                            >
                                                {QUALITY_OPTIONS.map(opt => (
                                                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                                                ))}
                                            </select>
                                        </div>

                                    </>
                                )}
                            </div>

                            <div style={{ padding: '20px 24px', borderTop: '1px solid var(--border-color)', display: 'flex', justifyContent: 'flex-end', gap: '12px' }}>
                                <button onClick={onClose} className="ui-secondary-action" style={{ padding: '8px 16px', borderRadius: '6px' }}>{t('conversion.buttons.cancel')}</button>
                                <button
                                    onClick={() => handleStart(false)}
                                    disabled={!!error}
                                    className="ui-secondary-action"
                                    style={{ padding: '8px 16px', borderRadius: '6px' }}
                                >
                                    {t('conversion.buttons.download')}
                                </button>
                                <button
                                    onClick={() => handleStart(true)}
                                    disabled={!!error}
                                    className="ui-primary-action"
                                    style={{ padding: '8px 24px', borderRadius: '6px' }}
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
