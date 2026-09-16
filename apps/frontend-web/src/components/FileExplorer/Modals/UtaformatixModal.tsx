import React, { useState, useEffect, useMemo } from 'react';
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

// Inject CSS for section toggle animation
if (typeof document !== 'undefined' && !document.getElementById('section-toggle-style')) {
    const s = document.createElement('style');
    s.id = 'section-toggle-style';
    s.textContent = `
        .section-toggle-content {
            display: grid;
            grid-template-rows: 0fr;
            opacity: 0;
            transition: grid-template-rows var(--duration-slow) var(--ease-standard), opacity var(--duration-slow) var(--ease-standard);
        }
        .section-toggle-content.open {
            grid-template-rows: 1fr;
            opacity: 1;
        }
        .section-toggle-content > div {
            overflow: hidden;
        }
    `;
    document.head.appendChild(s);
}

const SectionToggle = React.memo(({ title, checked, onChange, children, warning }: {
    title: string; checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode; warning?: boolean;
}) => (
    <div style={{ background: 'var(--surface-color)', borderRadius: 'var(--radius-2)', overflow: 'hidden', flexShrink: 0 }}>
        <div
            style={{
                padding: 'var(--space-5) var(--space-6)',
                display: 'flex',
                alignItems: 'center',
                cursor: 'pointer',
                background: checked ? 'var(--accent-soft)' : 'transparent',
                transition: 'background var(--duration-base)'
            }}
            onClick={() => onChange(!checked)}
        >
            <div style={{
                width: '40px',
                height: '24px',
                background: checked ? 'var(--accent-solid)' : 'var(--surface-active)',
                borderRadius: 'var(--radius-3)',
                position: 'relative',
                transition: 'var(--duration-base)',
                marginRight: 'var(--space-5)'
            }}>
                <div style={{
                    width: '20px',
                    height: '20px',
                    background: 'var(--text-primary)',
                    borderRadius: '50%',
                    position: 'absolute',
                    top: '2px',
                    left: checked ? '18px' : '2px',
                    transition: 'var(--duration-base)'
                }} />
            </div>
            <span style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-medium)', color: 'var(--text-primary)', flex: 1 }}>{title}</span>
            {warning && <AlertTriangle size={16} color="#fbbf24" style={{ marginRight: 'var(--space-4)' }} />}
        </div>
        <div className={`section-toggle-content ${checked ? 'open' : ''}`}>
            <div>
                <div style={{ padding: 'var(--space-6)', borderTop: '1px solid var(--border-color)' }}>
                    {children}
                </div>
            </div>
        </div>
    </div>
));

const UtaformatixModal: React.FC<UtaformatixModalProps> = ({ isOpen, onClose, fileUuid, filename }) => {
    const { t } = useTranslation();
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
                    <div style={{ position: 'fixed', inset: 0, zIndex: 'var(--z-overlay)', display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none', padding: 'var(--space-6)' }}>
                        <motion.div
                            initial={{ opacity: 0, scale: 0.95, y: 20 }}
                            animate={{ opacity: 1, scale: 1, y: 0 }}
                            exit={{ opacity: 0, scale: 0.95, y: 20 }}
                            style={{
                                pointerEvents: 'auto',
                                width: '100%',
                                maxWidth: '700px',
                                maxHeight: '90vh', // Keep max-height but ensure it doesn't get too short if possible?
                                // User said "thin" (hosoi) which usually means narrow.
                                // But if height is small, maybe they mean 'flat'?
                                // Let's set a logical min-height? No, that might clip content.
                                // The issue "when height is small" suggests vertical space constraints.
                                // If I set display flex on the *container* of the modal (the fixed overlay), 
                                // it centers the modal.
                                // If height is small, the modal shrinks. 
                                // Let's ensure padding doesn't eat up everything.
                                background: 'var(--bg-elevated)',
                                borderRadius: 'var(--radius-4)',
                                border: '1px solid var(--border-color)',
                                boxShadow: 'var(--shadow-lg)',
                                overflow: 'hidden',
                                display: 'flex',
                                flexDirection: 'column'
                            }}
                        >
                            {/* Header */}
                            <div style={{ padding: 'var(--space-7) var(--space-8)', borderBottom: '1px solid var(--border-color)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'var(--surface-color)' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-5)' }}>
                                    <div style={{ width: '32px', height: '32px', borderRadius: 'var(--radius-2)', background: 'linear-gradient(135deg, var(--info-solid), var(--accent-solid))', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-on-accent)' }}>
                                        <Music size={18} />
                                    </div>
                                    <div>
                                        <h3 style={{ margin: 0, fontSize: 'var(--text-4)', fontWeight: 'var(--weight-semibold)', color: 'var(--text-primary)' }}>{t('utaformatix.title')}</h3>
                                        <p style={{ margin: 0, fontSize: 'var(--text-2)', color: 'var(--text-secondary)' }}>{t('utaformatix.poweredBy')}</p>
                                    </div>
                                </div>
                                <button onClick={onClose} style={{ background: 'transparent', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', padding: 'var(--space-2)' }}><X size={20} /></button>
                            </div>

                            {/* Content */}
                            <div style={{ padding: 'var(--space-8)', overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: 'var(--space-7)' }}>
                                {/* Format Selection */}
                                <div style={{ flexShrink: 0 }}>
                                    <label style={{ display: 'block', fontSize: 'var(--text-3)', color: 'var(--text-secondary)', marginBottom: 'var(--space-5)', fontWeight: 'var(--weight-medium)' }}>{t('utaformatix.selectOutput')}</label>
                                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))', gap: 'var(--space-5)' }}>
                                        {availableFormats.map(fmt => (
                                            <div
                                                key={fmt.value}
                                                onClick={() => setTargetFormat(fmt.value)}
                                                style={{
                                                    background: targetFormat === fmt.value ? 'var(--accent-soft)' : 'var(--surface-color)',
                                                    border: targetFormat === fmt.value ? '1px solid var(--accent-primary)' : '1px solid var(--border-color)',
                                                    borderRadius: 'var(--radius-3)',
                                                    padding: 'var(--space-5)',
                                                    cursor: 'pointer',
                                                    display: 'flex',
                                                    flexDirection: 'column',
                                                    alignItems: 'center',
                                                    gap: 'var(--space-4)',
                                                    transition: 'all var(--duration-base)',
                                                    textAlign: 'center'
                                                }}
                                            >
                                                <div style={{ width: '40px', height: '40px', display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: 'var(--space-2)' }}>
                                                    {fmt.icon ? <img src={fmt.icon} alt={t((fmt as any).labelKey)} style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} /> : <Music size={24} color="rgba(255, 255, 255, 0.3)" />}
                                                </div>
                                                <span style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-medium)', color: 'var(--text-primary)' }}>{t((fmt as any).labelKey)}</span>
                                                <span style={{ fontSize: 'var(--text-1)', color: 'var(--text-muted)' }}>{fmt.ext}</span>
                                            </div>
                                        ))}
                                    </div>
                                </div>

                                <div style={{ height: '1px', background: 'var(--surface-active)', margin: '0 var(--space-4)', flexShrink: 0 }}></div>
                                <h4 style={{ margin: 0, fontSize: 'var(--text-3)', color: 'var(--text-primary)', fontWeight: 'var(--weight-semibold)', flexShrink: 0 }}>{t('utaformatix.advancedSettings')}</h4>

                                {/* Japanese Conversion */}
                                <SectionToggle title={t('utaformatix.japaneseConversion')} checked={japaneseConversionEnabled} onChange={setJapaneseConversionEnabled}>
                                    <div style={{ display: 'grid', gap: 'var(--space-6)' }}>
                                        <div>
                                            <label style={{ display: 'block', fontSize: 'var(--text-2)', color: 'var(--text-secondary)', marginBottom: 'var(--space-4)' }}>{t('utaformatix.sourceLyrics')}</label>
                                            <select
                                                value={japaneseSourceType}
                                                onChange={(e) => setJapaneseSourceType(e.target.value as any)}
                                                style={{ width: '100%', background: 'rgba(0, 0, 0, 0.2)', border: '1px solid var(--border-color)', color: 'var(--on-solid)', padding: 'var(--space-4)', borderRadius: 'var(--radius-1)' }}
                                            >
                                                <option style={{ background: 'var(--bg-elevated)', color: 'var(--text-primary)' }} value="Auto">{t('utaformatix.autoDetect')}</option>
                                                {JapaneseOptions.map(opt => <option style={{ background: 'var(--bg-elevated)', color: 'var(--text-primary)' }} key={opt.value} value={opt.value}>{t((opt as any).labelKey)}</option>)}
                                            </select>
                                        </div>
                                        <div>
                                            <label style={{ display: 'block', fontSize: 'var(--text-2)', color: 'var(--text-secondary)', marginBottom: 'var(--space-4)' }}>{t('utaformatix.targetLyrics')}</label>
                                            <select
                                                value={japaneseTargetType}
                                                onChange={(e) => setJapaneseTargetType(e.target.value as any)}
                                                style={{ width: '100%', background: 'rgba(0, 0, 0, 0.2)', border: '1px solid var(--border-color)', color: 'var(--on-solid)', padding: 'var(--space-4)', borderRadius: 'var(--radius-1)' }}
                                            >
                                                {JapaneseOptions.map(opt => <option style={{ background: 'var(--bg-elevated)', color: 'var(--text-primary)' }} key={opt.value} value={opt.value}>{t((opt as any).labelKey)}</option>)}
                                            </select>
                                        </div>
                                    </div>
                                </SectionToggle>

                                {/* Chinese Conversion */}
                                <SectionToggle title={t('utaformatix.chineseConversion')} checked={chineseConversion} onChange={setChineseConversion}>
                                    <p style={{ fontSize: 'var(--text-2)', color: 'var(--text-secondary)', margin: 0 }}>
                                        {t('utaformatix.chineseHelp')}
                                    </p>
                                </SectionToggle>

                                {/* Lyrics Replacement */}
                                <SectionToggle title={t('utaformatix.lyricsReplacement')} checked={lyricsReplacementEnabled} onChange={setLyricsReplacementEnabled}>
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
                                        {replacementRules.map((rule, idx) => (
                                            <div key={idx} style={{ display: 'grid', gridTemplateColumns: '80px 1fr 80px 1fr 1fr 30px', gap: 'var(--space-4)', alignItems: 'center' }}>
                                                {/* Row content */}
                                                <select value={rule.filterType} onChange={e => handleUpdateRule(idx, 'filterType', e.target.value)} style={{ background: 'var(--bg-elevated)', color: 'var(--text-primary)', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-1)', fontSize: 'var(--text-2)' }}>
                                                    {Object.entries(t('utaformatix.rules', { returnObjects: true })).map(([k, v]) => (
                                                        <option key={k} style={{ background: 'var(--bg-elevated)', color: 'var(--text-primary)' }} value={k}>{v as string}</option>
                                                    ))}
                                                </select>
                                                <input type="text" placeholder={t('utaformatix.placeholders.filter')} value={rule.filter} onChange={e => handleUpdateRule(idx, 'filter', e.target.value)} style={{ background: 'var(--bg-elevated)', color: 'var(--text-primary)', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-1)', padding: 'var(--space-2)', fontSize: 'var(--text-2)' }} />
                                                <select value={rule.matchType} onChange={e => handleUpdateRule(idx, 'matchType', e.target.value)} style={{ background: 'var(--bg-elevated)', color: 'var(--text-primary)', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-1)', fontSize: 'var(--text-2)' }}>
                                                    {Object.entries(t('utaformatix.rules', { returnObjects: true })).map(([k, v]) => (
                                                        <option key={k} style={{ background: 'var(--bg-elevated)', color: 'var(--text-primary)' }} value={k}>{v as string}</option>
                                                    ))}
                                                </select>
                                                <input type="text" placeholder={t('utaformatix.placeholders.from')} value={rule.from} onChange={e => handleUpdateRule(idx, 'from', e.target.value)} style={{ background: 'var(--bg-elevated)', color: 'var(--text-primary)', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-1)', padding: 'var(--space-2)', fontSize: 'var(--text-2)' }} />
                                                <input type="text" placeholder={t('utaformatix.placeholders.to')} value={rule.to} onChange={e => handleUpdateRule(idx, 'to', e.target.value)} style={{ background: 'var(--bg-elevated)', color: 'var(--text-primary)', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-1)', padding: 'var(--space-2)', fontSize: 'var(--text-2)' }} />
                                                <button onClick={() => handleRemoveRule(idx)} style={{ background: 'transparent', border: 'none', color: 'var(--danger)', cursor: 'pointer' }}><Trash size={14} /></button>
                                            </div>
                                        ))}
                                        <button onClick={handleAddRule} style={{ alignSelf: 'flex-start', display: 'flex', alignItems: 'center', gap: 'var(--space-3)', fontSize: 'var(--text-2)', color: 'var(--accent-primary)', background: 'transparent', border: 'none', cursor: 'pointer' }}>
                                            <Plus size={14} /> {t('utaformatix.addRule')}
                                        </button>
                                    </div>
                                </SectionToggle>

                                {/* Lyrics Mapping */}
                                <SectionToggle title={t('utaformatix.lyricsMapping')} checked={lyricsMappingEnabled} onChange={setLyricsMappingEnabled}>
                                    <div style={{ display: 'flex', gap: 'var(--space-5)', flexDirection: 'column' }}>
                                        <div style={{ display: 'flex', gap: 'var(--space-5)' }}>
                                            <select
                                                value={lyricsMappingPreset}
                                                onChange={(e) => {
                                                    setLyricsMappingPreset(e.target.value);
                                                    if (e.target.value) loadLyricsMappingPreset(e.target.value);
                                                }}
                                                style={{ flex: 1, background: 'var(--bg-elevated)', color: 'var(--text-primary)', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-1)', padding: 'var(--space-3)' }}
                                            >
                                                <option style={{ background: 'var(--bg-elevated)', color: 'var(--text-primary)' }} value="">{t('utaformatix.selectPreset')}</option>
                                                <option style={{ background: 'var(--bg-elevated)', color: 'var(--text-primary)' }} value="vxbeta">{t('utaformatix.vxBetaJapaneseMapping')}</option>
                                            </select>
                                            <button onClick={() => setLyricsMappingText('')} style={{ background: 'var(--surface-active)', border: 'none', borderRadius: 'var(--radius-1)', color: 'var(--text-primary)', padding: '0 var(--space-5)', fontSize: 'var(--text-2)' }}>{t('utaformatix.clear')}</button>
                                        </div>
                                        <textarea
                                            value={lyricsMappingText}
                                            onChange={e => setLyricsMappingText(e.target.value)}
                                            placeholder={t('utaformatix.placeholderMapping')}
                                            style={{ width: '100%', height: '100px', background: 'var(--bg-elevated)', color: 'var(--text-primary)', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-1)', padding: 'var(--space-4)', fontSize: 'var(--text-2)', fontFamily: 'monospace' }}
                                        />
                                    </div>
                                </SectionToggle>

                                {/* Phoneme Conversion */}
                                <SectionToggle title={t('utaformatix.phonemeConversion')} checked={phonemeConversionEnabled} onChange={setPhonemeConversionEnabled}>
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>

                                        {/* Toggle for Mapping */}
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-5)' }}>
                                            <input type="checkbox" checked={phonemeMappingEnabled} onChange={e => setPhonemeMappingEnabled(e.target.checked)} id="ph_map" style={{ accentColor: '#6366f1' }} />
                                            <label htmlFor="ph_map" style={{ fontSize: 'var(--text-3)', color: 'var(--text-primary)' }}>{t('utaformatix.phonemeMapping')}</label>
                                        </div>

                                        {phonemeMappingEnabled && (
                                            <div style={{ paddingLeft: 'var(--space-8)', display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
                                                <div style={{ display: 'flex', gap: 'var(--space-5)' }}>
                                                    <select
                                                        value={phonemeMappingPreset}
                                                        onChange={(e) => {
                                                            setPhonemeMappingPreset(e.target.value);
                                                            if (e.target.value) loadPhonemeMappingPreset(e.target.value);
                                                        }}
                                                        style={{ flex: 1, background: 'var(--bg-elevated)', color: 'var(--text-primary)', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-1)', padding: 'var(--space-3)' }}
                                                    >
                                                        <option style={{ background: 'var(--bg-elevated)', color: 'var(--text-primary)' }} value="">{t('utaformatix.selectPreset')}</option>
                                                        {PhonemeMappingPresets.map(p => (
                                                            <option style={{ background: 'var(--bg-elevated)', color: 'var(--text-primary)' }} key={p.filename} value={p.filename}>{p.name}</option>
                                                        ))}
                                                    </select>
                                                    <button onClick={() => setPhonemeMappingText('')} style={{ background: 'var(--surface-active)', border: 'none', borderRadius: 'var(--radius-1)', color: 'var(--text-primary)', padding: '0 var(--space-5)', fontSize: 'var(--text-2)' }}>{t('utaformatix.clear')}</button>
                                                </div>
                                                <textarea
                                                    value={phonemeMappingText}
                                                    onChange={e => setPhonemeMappingText(e.target.value)}
                                                    placeholder={t('utaformatix.placeholderMapping')}
                                                    style={{ width: '100%', height: '100px', background: 'var(--bg-elevated)', color: 'var(--text-primary)', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-1)', padding: 'var(--space-4)', fontSize: 'var(--text-2)', fontFamily: 'monospace' }}
                                                />
                                            </div>
                                        )}
                                    </div>
                                </SectionToggle>

                                {/* Fill Short Rests */}
                                <SectionToggle title={t('utaformatix.fillShortRests')} checked={fillShortRests} onChange={setFillShortRests}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-5)' }}>
                                        <span style={{ fontSize: 'var(--text-3)', color: 'var(--text-secondary)' }}>{t('utaformatix.threshold')}</span>
                                        <select
                                            value={shortRestThresholdStr}
                                            onChange={(e) => setShortRestThresholdStr(e.target.value)}
                                            style={{ background: 'var(--bg-elevated)', color: 'var(--text-primary)', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-1)', padding: 'var(--space-3)' }}
                                        >
                                            {Object.entries(t('utaformatix.notes', { returnObjects: true })).map(([k, v]) => (
                                                <option key={k} style={{ background: 'var(--bg-elevated)', color: 'var(--text-primary)' }} value={k}>{v as string}</option>
                                            ))}
                                        </select>
                                    </div>
                                </SectionToggle>

                                {error && (
                                    <div style={{ padding: 'var(--space-5)', borderRadius: 'var(--radius-2)', background: 'var(--danger-soft)', border: '1px solid var(--danger-border)', display: 'flex', alignItems: 'center', gap: 'var(--space-5)', fontSize: 'var(--text-3)', color: 'var(--danger)' }}>
                                        <AlertTriangle size={16} />
                                        <span>{error}</span>
                                    </div>
                                )}
                            </div>

                            {/* Footer */}
                            <div style={{ padding: 'var(--space-7) var(--space-8)', borderTop: '1px solid var(--border-color)', display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-5)', background: 'rgba(0, 0, 0, 0.2)' }}>
                                <button onClick={onClose} style={{ padding: 'var(--space-4) var(--space-7)', borderRadius: 'var(--radius-2)', background: 'transparent', border: '1px solid var(--border-color)', color: 'var(--text-secondary)', fontSize: 'var(--text-3)', fontWeight: 'var(--weight-medium)', cursor: 'pointer', transition: 'all var(--duration-base)' }}>{t('common.cancel')}</button>
                                <button onClick={handleConvert} disabled={converting} className="ui-primary-action" style={{ fontSize: 'var(--text-3)' }}>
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
