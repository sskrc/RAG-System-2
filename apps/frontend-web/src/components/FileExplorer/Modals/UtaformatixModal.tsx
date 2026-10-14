import React, { useEffect, useId, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, apiClient } from '../../../lib/api';
import { X, Download, Music, AlertTriangle, Trash, Plus } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { UtaformatixService } from '../../../services/UtaformatixService';
import type { SupportedFormat, ProcessorOptions } from '../../../services/UtaformatixService';
import { UtaformatixProcessor, JapaneseLyricsType } from '../../../lib/utaformatix-core/UtaformatixProcessor';
import type { ReplacementRule } from '../../../lib/utaformatix-core/UtaformatixProcessor';
import { PhonemeMappingPresets } from '../../../lib/utaformatix-core/PhonemeMappingPresets';
import styles from './UtaformatixModal.module.css';
import { useModalLayer } from '../../../hooks/useModalLayer';


interface UtaformatixModalProps {
    isOpen: boolean;
    onClose: () => void;
    fileUuid: string;
    filename: string;
}

const SUPPORTED_OUTPUT_FORMATS = [
    { value: 'vsqx', labelKey: 'utaformatix.outputFormats.vsqx', ext: '.vsqx', icon: '/utaformatix-icons/vocaloid4.png' },
    { value: 'vpr', labelKey: 'utaformatix.outputFormats.vpr', ext: '.vpr', icon: '/utaformatix-icons/vocaloid5.png' },
    { value: 'vsq', labelKey: 'utaformatix.outputFormats.vsq', ext: '.vsq', icon: '/utaformatix-icons/vocaloid2.png' },
    { value: 'mid', labelKey: 'utaformatix.outputFormats.mid', ext: '.mid', icon: '/utaformatix-icons/midi.png' },
    { value: 'ust', labelKey: 'utaformatix.outputFormats.ust', ext: '.ust', icon: '/utaformatix-icons/utau.png' },
    { value: 'ustx', labelKey: 'utaformatix.outputFormats.ustx', ext: '.ustx', icon: '/utaformatix-icons/openutau.png' },
    { value: 'ccs', labelKey: 'utaformatix.outputFormats.ccs', ext: '.ccs', icon: '/utaformatix-icons/cevio.png' },
    { value: 'svp', labelKey: 'utaformatix.outputFormats.svp', ext: '.svp', icon: '/utaformatix-icons/svr2.png' },
    { value: 's5p', labelKey: 'utaformatix.outputFormats.s5p', ext: '.s5p', icon: '/utaformatix-icons/svr1.png' },
    { value: 'musicxml', labelKey: 'utaformatix.outputFormats.musicxml', ext: '.xml', icon: null }, // no specific icon found
    { value: 'dv', labelKey: 'utaformatix.outputFormats.dv', ext: '.dv', icon: '/utaformatix-icons/dv.png' },
    { value: 'ufdata', labelKey: 'utaformatix.outputFormats.ufdata', ext: '.ufdata', icon: '/utaformatix-icons/ufdata.png' },
];

const JapaneseOptions = [
    { value: JapaneseLyricsType.RomajiCv, labelKey: 'utaformatix.japaneseOptions.RomajiCv' },
    { value: JapaneseLyricsType.RomajiVcv, labelKey: 'utaformatix.japaneseOptions.RomajiVcv' },
    { value: JapaneseLyricsType.KanaCv, labelKey: 'utaformatix.japaneseOptions.KanaCv' },
    { value: JapaneseLyricsType.KanaVcv, labelKey: 'utaformatix.japaneseOptions.KanaVcv' },
];

const SectionToggle = React.memo(({ title, checked, onChange, children, warning }: {
    title: string; checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode; warning?: boolean;
}) => (
    <div className={styles.sectionToggle}>
        {/* A switch: it turns the option on and shows its settings. It was a
            div taking the click, which the keyboard could not reach. */}
        <button
            type="button"
            role="switch"
            aria-checked={checked}
            className={`${styles.sectionToggleHeader} ${checked ? styles.sectionToggleHeaderOn : styles.sectionToggleHeaderOff}`}
            onClick={() => onChange(!checked)}
        >
            <span aria-hidden="true" className={`${styles.switchTrack} ${checked ? styles.switchTrackOn : styles.switchTrackOff}`}>
                <span className={`${styles.switchKnob} ${checked ? styles.switchKnobOn : styles.switchKnobOff}`} />
            </span>
            <span className={styles.sectionToggleTitle}>{title}</span>
            {warning && <AlertTriangle size={16} color="var(--warning)" className={styles.sectionWarningIcon} />}
        </button>
        <div className={`section-toggle-content ${checked ? 'open' : ''}`}>
            <div>
                <div className={styles.sectionToggleBody}>
                    {children}
                </div>
            </div>
        </div>
    </div>
));

const UtaformatixModal: React.FC<UtaformatixModalProps> = ({ isOpen, onClose, fileUuid, filename }) => {
    const { t } = useTranslation();
    const modalLayerRef = useModalLayer();
    const titleId = useId();
    const formatLabelId = useId();
    const [targetFormat, setTargetFormat] = useState('vsqx');
    const [converting, setConverting] = useState(false);
    const [error, setError] = useState<string | null>(null);

    // Advanced Options State - Toggles
    // Japanese Conversion
    const [japaneseConversionEnabled, setJapaneseConversionEnabled] = useState(true);
    const [japaneseSourceType, setJapaneseSourceType] = useState<JapaneseLyricsType | 'Auto'>('Auto');
    const [japaneseTargetType, setJapaneseTargetType] = useState<JapaneseLyricsType>(JapaneseLyricsType.KanaCv);

    // Chinese Conversion
    const [chineseConversion, setChineseConversion] = useState(false);

    // Lyrics Replacement
    const [lyricsReplacementEnabled, setLyricsReplacementEnabled] = useState(false);
    const [replacementRules, setReplacementRules] = useState<ReplacementRule[]>([]);

    // Lyrics Mapping
    const [lyricsMappingEnabled, setLyricsMappingEnabled] = useState(false);
    const [lyricsMappingText, setLyricsMappingText] = useState('');
    const [lyricsMappingPreset, setLyricsMappingPreset] = useState('');

    // Phoneme Mapping
    const [phonemeConversionEnabled, setPhonemeConversionEnabled] = useState(false); // Top level toggle
    const [phonemeMappingEnabled, setPhonemeMappingEnabled] = useState(false); // Sub toggle "Apply Mapping"
    const [phonemeMappingText, setPhonemeMappingText] = useState('');
    const [phonemeMappingPreset, setPhonemeMappingPreset] = useState('');

    // Short Rests
    const [fillShortRests, setFillShortRests] = useState(true);
    const [shortRestThresholdStr, setShortRestThresholdStr] = useState('64th'); // "64th", "32nd", etc.

    // Filter formats to exclude the current file's extension
    const currentExt = filename.substring(filename.lastIndexOf('.')).toLowerCase();
    const availableFormats = useMemo(
        () => SUPPORTED_OUTPUT_FORMATS.filter(fmt => fmt.ext !== currentExt),
        [currentExt]
    );

    // Initial selection logic
    useEffect(() => {
        if (isOpen && availableFormats.length > 0) {
            const hasVsqx = availableFormats.find(f => f.value === 'vsqx');
            setTargetFormat(hasVsqx ? 'vsqx' : availableFormats[0].value);
        }
    }, [isOpen, filename, availableFormats]);

    const handleAddRule = () => {
        setReplacementRules([...replacementRules, {
            filterType: 'Exact', filter: '', matchType: 'All', from: '', to: ''
        }]);
    };

    const handleRemoveRule = (index: number) => {
        const newRules = [...replacementRules];
        newRules.splice(index, 1);
        setReplacementRules(newRules);
    };

    const handleUpdateRule = (index: number, field: keyof ReplacementRule, value: string) => {
        const newRules = [...replacementRules];
        newRules[index] = { ...newRules[index], [field]: value };
        setReplacementRules(newRules);
    };

    const loadLyricsMappingPreset = async (presetName: string) => {
        // Assuming general mapping uses specific files? Reference uses "VX-β Japanese Mapping"
        if (presetName === 'vxbeta') {
            try {
                const resp = await apiClient.get('/dictionaries/vxbeta-japanese-mapping.txt');
                setLyricsMappingText(resp.data);
            } catch (e) {
                console.error("Failed to load preset", e);
            }
        }
    };

    const loadPhonemeMappingPreset = async (filename: string) => {
        if (!filename) return;
        try {
            const resp = await apiClient.get(`/dictionaries/${filename}`);
            setPhonemeMappingText(resp.data);
        } catch (e) {
            console.error("Failed to load preset", e);
        }
    };

    const handleConvert = async () => {
        setConverting(true);
        setError(null);

        try {
            // 1. Prepare Options
            const options: ProcessorOptions = {};

            if (fillShortRests) {
                options.fillShortRests = true;
                // calculate ticks. 480 TPQN assumption.
                // 1/4 = 480
                // 1/8 = 240
                // 1/16 = 120
                // 1/32 = 60
                // 1/64 = 30
                // 1/128 = 15
                let ticks = 30;
                switch (shortRestThresholdStr) {
                    case '4th': ticks = 480; break;
                    case '8th': ticks = 240; break;
                    case '16th': ticks = 120; break;
                    case '32nd': ticks = 60; break;
                    case '64th': ticks = 30; break;
                    case '128th': ticks = 15; break;
                }
                options.fillShortRestsThreshold = ticks;
            }

            if (japaneseConversionEnabled) {
                options.japaneseConversion = {
                    sourceType: japaneseSourceType === 'Auto' ? JapaneseLyricsType.Unknown : japaneseSourceType,
                    targetType: japaneseTargetType
                };
            }

            if (chineseConversion) {
                options.chineseConversion = true;
                try {
                    const resp = await apiClient.get('/dictionaries/mandarin-pinyin-dict.txt');
                    options.useDictionary = UtaformatixProcessor.parseDictionary(resp.data);
                } catch {
                    throw new Error("Failed to load Chinese dictionary");
                }
            }

            if (lyricsReplacementEnabled && replacementRules.length > 0) {
                options.lyricsReplacement = replacementRules;
            }

            if (lyricsMappingEnabled && lyricsMappingText) {
                options.lyricsMapping = UtaformatixProcessor.parseMap(lyricsMappingText);
            }

            if (phonemeConversionEnabled) {
                // Phoneme conversion ON: if mapping is also ON, apply mapping; otherwise phonemes pass through as-is
                if (phonemeMappingEnabled && phonemeMappingText) {
                    options.phonemeMapping = phonemeMappingText;
                }
            } else {
                // Phoneme conversion OFF: clear all phonemes (original behavior)
                // In the original, isOn=false → resolvedMappingRequest=null → mapPhonemes(null) → phoneme=null
                options.ignorePhonemes = true;
            }

            // 2. Fetch the file content
            const response = await apiClient.get(api.fs(`files/${fileUuid}`), { responseType: 'blob' });
            const file = new File([response.data], filename);

            // 3. Convert
            const result = await UtaformatixService.convert(file, targetFormat as SupportedFormat, options);

            // 4. Download
            const url = URL.createObjectURL(result.blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = result.fileName;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);

            setTimeout(() => onClose(), 1000);
        } catch (err: any) {
            console.error('Conversion failed:', err);
            setError(err.message || t('common.error'));
        } finally {
            setConverting(false);
        }
    };

    if (!isOpen) return null;


    return createPortal(
        <AnimatePresence>
            {isOpen && (
                <>
                    <div className="modal-backdrop"  onClick={onClose} />
                    <div className={styles.dialogLayer}>
                        <motion.div
                            initial={{ opacity: 0, scale: 0.95, y: 20 }}
                            animate={{ opacity: 1, scale: 1, y: 0 }}
                            exit={{ opacity: 0, scale: 0.95, y: 20 }}
                            ref={modalLayerRef}
                            role="dialog"
                            aria-modal="true"
                            aria-labelledby={titleId}
                            className={`modal-sheet ${styles.dialog}`}
                        >
                            {/* Header */}
                            <div className={styles.header}>
                                <div className={styles.titleGroup}>
                                    <div className={styles.headerIcon}>
                                        <Music size={18} />
                                    </div>
                                    <div>
                                        <h3 id={titleId} className={styles.title}>{t('utaformatix.title')}</h3>
                                        <p className={styles.poweredBy}>{t('utaformatix.poweredBy')}</p>
                                    </div>
                                </div>
                                <button type="button" onClick={onClose} aria-label={t('common.close')} title={t('common.close')} className={styles.closeButton}><X size={20} /></button>
                            </div>

                            {/* Content */}
                            <div className={styles.body}>
                                {/* Format Selection */}
                                <div className={styles.formatSection}>
                                    <div id={formatLabelId} className={styles.formatLabel}>{t('utaformatix.selectOutput')}</div>
                                    <div role="group" aria-labelledby={formatLabelId} className={styles.formatGrid}>
                                        {availableFormats.map(fmt => (
                                            <button
                                                type="button"
                                                key={fmt.value}
                                                onClick={() => setTargetFormat(fmt.value)}
                                                aria-pressed={targetFormat === fmt.value}
                                                className={`${styles.formatCard} ${(targetFormat === fmt.value) ? styles.formatCardSelected : styles.formatCardIdle}`}
                                            >
                                                {/* The name is written right below, so the logo says nothing. */}
                                                <span className={styles.formatIcon}>
                                                    {fmt.icon ? <img src={fmt.icon} alt="" className={styles.formatIconImage} /> : <Music size={24} color="var(--text-muted)" />}
                                                </span>
                                                <span className={styles.formatName}>{t((fmt as any).labelKey)}</span>
                                                <span className={styles.formatExt}>{fmt.ext}</span>
                                            </button>
                                        ))}
                                    </div>
                                </div>

                                <div className={styles.advancedDivider}></div>
                                <h4 className={styles.advancedTitle}>{t('utaformatix.advancedSettings')}</h4>

                                {/* Japanese Conversion */}
                                <SectionToggle title={t('utaformatix.japaneseConversion')} checked={japaneseConversionEnabled} onChange={setJapaneseConversionEnabled}>
                                    <div className={styles.japaneseFields}>
                                        <div>
                                            <label className="ui-field-label">{t('utaformatix.sourceLyrics')}</label>
                                            <select
                                                value={japaneseSourceType}
                                                onChange={(e) => setJapaneseSourceType(e.target.value as any)}
                                                className={styles.lyricsTypeSelect}
                                            >
                                                <option className={styles.selectOption} value="Auto">{t('utaformatix.autoDetect')}</option>
                                                {JapaneseOptions.map(opt => <option className={styles.selectOption} key={opt.value} value={opt.value}>{t((opt as any).labelKey)}</option>)}
                                            </select>
                                        </div>
                                        <div>
                                            <label className="ui-field-label">{t('utaformatix.targetLyrics')}</label>
                                            <select
                                                value={japaneseTargetType}
                                                onChange={(e) => setJapaneseTargetType(e.target.value as any)}
                                                className={styles.lyricsTypeSelect}
                                            >
                                                {JapaneseOptions.map(opt => <option className={styles.selectOption} key={opt.value} value={opt.value}>{t((opt as any).labelKey)}</option>)}
                                            </select>
                                        </div>
                                    </div>
                                </SectionToggle>

                                {/* Chinese Conversion */}
                                <SectionToggle title={t('utaformatix.chineseConversion')} checked={chineseConversion} onChange={setChineseConversion}>
                                    <p className={styles.chineseHelp}>
                                        {t('utaformatix.chineseHelp')}
                                    </p>
                                </SectionToggle>

                                {/* Lyrics Replacement */}
                                <SectionToggle title={t('utaformatix.lyricsReplacement')} checked={lyricsReplacementEnabled} onChange={setLyricsReplacementEnabled}>
                                    <div className={styles.ruleList}>
                                        {replacementRules.map((rule, idx) => (
                                            <div key={idx} className={styles.ruleRow}>
                                                {/* Row content */}
                                                <select value={rule.filterType} onChange={e => handleUpdateRule(idx, 'filterType', e.target.value)} className={styles.ruleSelect}>
                                                    {Object.entries(t('utaformatix.rules', { returnObjects: true })).map(([k, v]) => (
                                                        <option key={k} className={styles.selectOption} value={k}>{v as string}</option>
                                                    ))}
                                                </select>
                                                <input type="text" placeholder={t('utaformatix.placeholders.filter')} value={rule.filter} onChange={e => handleUpdateRule(idx, 'filter', e.target.value)} className={styles.ruleInput} />
                                                <select value={rule.matchType} onChange={e => handleUpdateRule(idx, 'matchType', e.target.value)} className={styles.ruleSelect}>
                                                    {Object.entries(t('utaformatix.rules', { returnObjects: true })).map(([k, v]) => (
                                                        <option key={k} className={styles.selectOption} value={k}>{v as string}</option>
                                                    ))}
                                                </select>
                                                <input type="text" placeholder={t('utaformatix.placeholders.from')} value={rule.from} onChange={e => handleUpdateRule(idx, 'from', e.target.value)} className={styles.ruleInput} />
                                                <input type="text" placeholder={t('utaformatix.placeholders.to')} value={rule.to} onChange={e => handleUpdateRule(idx, 'to', e.target.value)} className={styles.ruleInput} />
                                                <button type="button" onClick={() => handleRemoveRule(idx)} aria-label={t('utaformatix.removeRule')} title={t('utaformatix.removeRule')} className={styles.removeRuleButton}><Trash size={14} /></button>
                                            </div>
                                        ))}
                                        <button onClick={handleAddRule} className={styles.addRuleButton}>
                                            <Plus size={14} /> {t('utaformatix.addRule')}
                                        </button>
                                    </div>
                                </SectionToggle>

                                {/* Lyrics Mapping */}
                                <SectionToggle title={t('utaformatix.lyricsMapping')} checked={lyricsMappingEnabled} onChange={setLyricsMappingEnabled}>
                                    <div className={styles.lyricsMappingFields}>
                                        <div className={styles.presetRow}>
                                            <select
                                                value={lyricsMappingPreset}
                                                onChange={(e) => {
                                                    setLyricsMappingPreset(e.target.value);
                                                    if (e.target.value) loadLyricsMappingPreset(e.target.value);
                                                }}
                                                className={styles.presetSelect}
                                            >
                                                <option className={styles.selectOption} value="">{t('utaformatix.selectPreset')}</option>
                                                <option className={styles.selectOption} value="vxbeta">{t('utaformatix.vxBetaJapaneseMapping')}</option>
                                            </select>
                                            <button onClick={() => setLyricsMappingText('')} className={styles.clearButton}>{t('utaformatix.clear')}</button>
                                        </div>
                                        <textarea
                                            value={lyricsMappingText}
                                            onChange={e => setLyricsMappingText(e.target.value)}
                                            placeholder={t('utaformatix.placeholderMapping')}
                                            className={styles.mappingText}
                                        />
                                    </div>
                                </SectionToggle>

                                {/* Phoneme Conversion */}
                                <SectionToggle title={t('utaformatix.phonemeConversion')} checked={phonemeConversionEnabled} onChange={setPhonemeConversionEnabled}>
                                    <div className={styles.phonemeFields}>

                                        {/* Toggle for Mapping */}
                                        <div className={styles.phonemeMappingToggle}>
                                            <input type="checkbox" checked={phonemeMappingEnabled} onChange={e => setPhonemeMappingEnabled(e.target.checked)} id="ph_map" className={styles.phonemeMappingCheckbox} />
                                            <label htmlFor="ph_map" className={styles.phonemeMappingLabel}>{t('utaformatix.phonemeMapping')}</label>
                                        </div>

                                        {phonemeMappingEnabled && (
                                            <div className={styles.phonemeMappingPanel}>
                                                <div className={styles.presetRow}>
                                                    <select
                                                        value={phonemeMappingPreset}
                                                        onChange={(e) => {
                                                            setPhonemeMappingPreset(e.target.value);
                                                            if (e.target.value) loadPhonemeMappingPreset(e.target.value);
                                                        }}
                                                        className={styles.presetSelect}
                                                    >
                                                        <option className={styles.selectOption} value="">{t('utaformatix.selectPreset')}</option>
                                                        {PhonemeMappingPresets.map(p => (
                                                            <option className={styles.selectOption} key={p.filename} value={p.filename}>{p.name}</option>
                                                        ))}
                                                    </select>
                                                    <button onClick={() => setPhonemeMappingText('')} className={styles.clearButton}>{t('utaformatix.clear')}</button>
                                                </div>
                                                <textarea
                                                    value={phonemeMappingText}
                                                    onChange={e => setPhonemeMappingText(e.target.value)}
                                                    placeholder={t('utaformatix.placeholderMapping')}
                                                    className={styles.mappingText}
                                                />
                                            </div>
                                        )}
                                    </div>
                                </SectionToggle>

                                {/* Fill Short Rests */}
                                <SectionToggle title={t('utaformatix.fillShortRests')} checked={fillShortRests} onChange={setFillShortRests}>
                                    <div className={styles.thresholdRow}>
                                        <span className={styles.thresholdLabel}>{t('utaformatix.threshold')}</span>
                                        <select
                                            value={shortRestThresholdStr}
                                            onChange={(e) => setShortRestThresholdStr(e.target.value)}
                                            className={styles.thresholdSelect}
                                        >
                                            {Object.entries(t('utaformatix.notes', { returnObjects: true })).map(([k, v]) => (
                                                <option key={k} className={styles.selectOption} value={k}>{v as string}</option>
                                            ))}
                                        </select>
                                    </div>
                                </SectionToggle>

                                {error && (
                                    <div className={styles.errorBanner}>
                                        <AlertTriangle size={16} />
                                        <span>{error}</span>
                                    </div>
                                )}
                            </div>

                            {/* Footer */}
                            <div className={styles.footer}>
                                <button onClick={onClose} className={styles.cancelButton}>{t('common.cancel')}</button>
                                <button onClick={handleConvert} disabled={converting} className="ui-primary-action">
                                    {converting ? t('common.processing') : (<><span>{t('utaformatix.convertDownload')}</span><Download size={16} /></>)}
                                </button>
                            </div>
                        </motion.div>
                    </div>
                </>
            )}
        </AnimatePresence>,
        document.body
    );
};

export default UtaformatixModal;
