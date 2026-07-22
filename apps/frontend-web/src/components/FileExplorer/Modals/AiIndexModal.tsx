import React from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { Database, Loader2, X, ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AiIndexReport, AiIndexUnit } from '../Sidebar/aiIndexTypes';
import {
    FIELD_MONO_STYLE,
    LINE_CLAMP_3_STYLE,
    countEntries,
    getUnitPrimaryText,
    getUnitIcon,
    getUnitTheme,
    normalizeValue,
    sortCountEntries,
    truncateValue,
} from '../Sidebar/aiIndexUtils';

interface AiIndexModalProps {
    isOpen: boolean;
    onClose: () => void;
    fileName?: string | null;
    filePath?: string | null;
    report: AiIndexReport | null;
    loading: boolean;
    error?: string | null;
}

const StatPill: React.FC<{ label: string; value: string; accent?: string }> = ({ label, value, accent }) => (
    <div
        style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '2px',
            padding: '8px 10px',
            borderRadius: '10px',
            border: `1px solid ${accent || 'rgba(255,255,255,0.08)'}`,
            background: accent ? 'rgba(255,255,255,0.04)' : 'rgba(255,255,255,0.03)',
            minWidth: 0,
        }}
    >
        <span style={{ fontSize: '10px', color: 'var(--text-muted)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
            {label}
        </span>
        <span style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {value}
        </span>
    </div>
);

const FieldBlock: React.FC<{
    label: string;
    value: unknown;
    accent?: string;
}> = ({ label, value, accent }) => (
    <div
        style={{
            borderRadius: '10px',
            border: `1px solid ${accent || 'rgba(255,255,255,0.08)'}`,
            background: 'rgba(0, 0, 0, 0.18)',
            padding: '10px',
            minWidth: 0,
        }}
    >
        <div style={{ fontSize: '10px', color: 'var(--text-muted)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '6px' }}>
            {label}
        </div>
        <div style={{ ...FIELD_MONO_STYLE }}>
            {truncateValue(normalizeValue(value), 2200)}
        </div>
    </div>
);

const PRIMARY_CONTENT_KEYS = new Set([
    'source_text',
    'display_text',
    'summary',
    'caption_text',
    'ocr_text',
]);

const buildMergedPayload = (unit: AiIndexUnit): Record<string, unknown> => {
    const payload: Record<string, unknown> = {
        ...(unit.payload || {}),
        ...(unit.custom_fields || {}),
        filename: unit.filename,
        path: unit.path,
        unit_index: unit.unit_index,
        unit_type: unit.unit_type,
        modality: unit.modality,
        search_role: unit.search_role,
        source_text: unit.source_text,
        display_text: unit.display_text,
        summary: unit.summary,
        search_text: unit.search_text,
        caption_text: unit.caption_text,
        caption_provider: unit.caption_provider,
        caption_model: unit.caption_model,
        caption_device: unit.caption_device,
        caption_warnings: unit.caption_warnings,
        ocr_text: unit.ocr_text,
        ocr_provider: unit.ocr_provider,
        ocr_device: unit.ocr_device,
        ocr_chunk: unit.ocr_chunk,
        ocr_warnings: unit.ocr_warnings,
    };
    return Object.fromEntries(
        Object.entries(payload).filter(([, value]) => value !== undefined),
    );
};

const UnitDetailsCard: React.FC<{ unit: AiIndexUnit; index: number }> = ({ unit, index }) => {
    const { t } = useTranslation();
    const theme = getUnitTheme(unit.unit_type);
    const [expanded, setExpanded] = React.useState(index === 0);
    const mergedPayload = buildMergedPayload(unit);
    const previewText = truncateValue(getUnitPrimaryText(unit), 520);
    const contentEntries = Object.entries({
        source_text: mergedPayload.source_text,
        display_text: mergedPayload.display_text,
        summary: mergedPayload.summary,
        caption_text: mergedPayload.caption_text,
        ocr_text: mergedPayload.ocr_text,
    }).filter(([, value]) => normalizeValue(value) !== '—');
    const payloadEntries = Object.entries(mergedPayload).filter(
        ([key, value]) => !PRIMARY_CONTENT_KEYS.has(key) && normalizeValue(value) !== '—',
    );
    const longTextFields = new Set([
        'source_text',
        'display_text',
        'summary',
        'search_text',
        'caption_text',
        'ocr_text',
    ]);

    return (
        <div
            style={{
                borderRadius: '14px',
                border: `1px solid ${theme.border}`,
                background: `linear-gradient(180deg, ${theme.background}, rgba(0, 0, 0, 0.18))`,
                overflow: 'hidden',
                display: 'flex',
                flexDirection: 'column',
            }}
        >
            <button
                type="button"
                onClick={() => setExpanded((prev) => !prev)}
                style={{
                    appearance: 'none',
                    border: 'none',
                    background: 'transparent',
                    width: '100%',
                    padding: '14px 16px',
                    display: 'flex',
                    alignItems: 'flex-start',
                    justifyContent: 'space-between',
                    gap: '12px',
                    cursor: 'pointer',
                    color: 'inherit',
                    textAlign: 'left',
                }}
            >
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: '12px', minWidth: 0 }}>
                    <div
                        style={{
                            width: '34px',
                            height: '34px',
                            borderRadius: '10px',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            background: 'rgba(255,255,255,0.06)',
                            color: theme.color,
                            flexShrink: 0,
                        }}
                    >
                        {getUnitIcon(unit.unit_type)}
                    </div>
                    <div style={{ minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                            <div style={{ fontSize: '13px', fontWeight: 700, color: 'var(--text-primary)' }}>
                                {`${index + 1}. ${unit.unit_type_label || unit.unit_type}`}
                            </div>
                            <span
                                style={{
                                    padding: '2px 8px',
                                    borderRadius: '999px',
                                    background: theme.background,
                                    color: theme.color,
                                    border: `1px solid ${theme.border}`,
                                    fontSize: '10px',
                                    fontWeight: 700,
                                }}
                            >
                                {unit.search_role_label || unit.search_role}
                            </span>
                            <span
                                style={{
                                    padding: '2px 8px',
                                    borderRadius: '999px',
                                    background: 'rgba(255,255,255,0.04)',
                                    color: 'var(--text-secondary)',
                                    border: '1px solid rgba(255,255,255,0.08)',
                                    fontSize: '10px',
                                    fontWeight: 700,
                                }}
                            >
                                {unit.modality}
                            </span>
                        </div>
                        <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '4px', wordBreak: 'break-all' }}>
                            {unit.point_id ? unit.point_id : `point-${unit.unit_index}`}
                        </div>
                        <div style={{ marginTop: '8px', color: 'var(--text-secondary)', fontSize: '12px', lineHeight: 1.6, ...LINE_CLAMP_3_STYLE }}>
                            {previewText || '—'}
                        </div>
                    </div>
                </div>
                <div
                    style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '4px',
                        padding: '4px 8px',
                        borderRadius: '999px',
                        background: 'rgba(255,255,255,0.05)',
                        border: '1px solid rgba(255,255,255,0.08)',
                        color: 'var(--text-secondary)',
                        fontSize: '10px',
                        fontWeight: 700,
                        whiteSpace: 'nowrap',
                        flexShrink: 0,
                    }}
                >
                    {expanded ? (t('sidebar.aiIndexHideDetails') || 'Hide details') : (t('sidebar.aiIndexShowDetails') || 'Show details')}
                    <ChevronDown size={12} style={{ transform: expanded ? 'rotate(180deg)' : 'rotate(0deg)', transition: 'transform 0.2s ease' }} />
                </div>
            </button>

            {contentEntries.length > 0 && (
                <div style={{ padding: '0 16px 12px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                    <div style={{ fontSize: '10px', color: 'var(--text-muted)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                        {t('sidebar.aiIndexPrimaryContent') || 'Primary content'}
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '8px' }}>
                        {contentEntries.map(([key, value]) => (
                            <div
                                key={key}
                                style={longTextFields.has(key) ? { gridColumn: '1 / -1' } : undefined}
                            >
                                <FieldBlock label={key} value={value} accent={theme.border} />
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {expanded && (
                <div style={{ padding: '0 16px 16px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                    <div style={{ fontSize: '10px', color: 'var(--text-muted)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                        {t('sidebar.aiIndexStoredPayload') || 'Stored Qdrant payload'}
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '8px' }}>
                        {payloadEntries.map(([key, value]) => (
                            <div
                                key={key}
                                style={longTextFields.has(key) ? { gridColumn: '1 / -1' } : undefined}
                            >
                                <FieldBlock label={key} value={value} accent={theme.border} />
                            </div>
                        ))}
                        {payloadEntries.length === 0 && (
                            <div style={{ color: 'var(--text-muted)', fontSize: '12px' }}>
                                {t('sidebar.aiIndexEmptyPayload') || 'This point has no payload.'}
                            </div>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
};

const AiIndexModal: React.FC<AiIndexModalProps> = ({ isOpen, onClose, fileName, filePath, report, loading, error }) => {
    const { t } = useTranslation();

    if (!isOpen) return null;

    const units = report?.units || [];
    const pointCount = report?.point_count ?? units.length;
    const unitTypeCounts = report?.counts?.unit_types || countEntries(units, (unit) => unit.unit_type);
    const searchRoleCounts = report?.counts?.search_roles || countEntries(units, (unit) => unit.search_role);
    const modalityCounts = report?.counts?.modalities || countEntries(units, (unit) => unit.modality);
    const collectionLabel = report?.collection || 'rag_units_v3';
    const schemaVersionLabel = `v${report?.schema_version ?? 3}`;
    const storageLabel = report?.index_shape?.storage || 'dense_vector + payload';
    const title = t('sidebar.aiIndexModalTitle') || 'AI Index Details';
    const subtitleName = report?.filename || fileName || '—';
    const subtitlePath = report?.path || filePath || '';

    return createPortal(
        <AnimatePresence>
            {isOpen && (
                <div style={{
                    position: 'fixed',
                    inset: 0,
                    zIndex: 9999,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: '20px'
                }}>
                    <motion.div
                        className="modal-backdrop"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        onClick={onClose}
                        style={{
                            position: 'absolute',
                            inset: 0,
                            background: 'rgba(0,0,0,0.72)',
                            backdropFilter: 'blur(8px)',
                        }}
                    />

                    <motion.div
                        className="modal-content glass"
                        initial={{ opacity: 0, scale: 0.96, y: 16 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.96, y: 16 }}
                        onClick={(e) => e.stopPropagation()}
                        style={{
                            position: 'relative',
                            zIndex: 1,
                            width: 'min(1200px, 100%)',
                            maxHeight: '88vh',
                            padding: '24px',
                            borderRadius: '18px',
                            border: '1px solid rgba(255,255,255,0.12)',
                            background: 'rgba(20, 20, 30, 0.9)',
                            boxShadow: '0 25px 60px -16px rgba(0, 0, 0, 0.6)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '18px',
                            overflowY: 'auto',
                            overflowX: 'hidden',
                        }}
                    >
                        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '16px' }}>
                            <div style={{ display: 'flex', alignItems: 'flex-start', gap: '12px', minWidth: 0 }}>
                                <div style={{
                                    width: '44px',
                                    height: '44px',
                                    borderRadius: '12px',
                                    background: 'rgba(99, 102, 241, 0.12)',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    color: 'var(--accent-primary)',
                                    flexShrink: 0
                                }}>
                                    <Database size={22} />
                                </div>
                                <div style={{ minWidth: 0 }}>
                                    <h3 style={{ fontSize: '18px', fontWeight: 700, color: 'var(--text-primary)', margin: 0 }}>
                                        {title}
                                    </h3>
                                    <div style={{ fontSize: '13px', color: 'var(--text-secondary)', marginTop: '4px', wordBreak: 'break-all' }}>
                                        {subtitleName}
                                    </div>
                                    {subtitlePath && (
                                        <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '2px', wordBreak: 'break-all' }}>
                                            {subtitlePath}
                                        </div>
                                    )}
                                </div>
                            </div>
                            <button
                                onClick={onClose}
                                style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: '4px', flexShrink: 0 }}
                                onMouseEnter={(e) => e.currentTarget.style.color = '#fff'}
                                onMouseLeave={(e) => e.currentTarget.style.color = 'var(--text-muted)'}
                                aria-label={t('common.close') || 'Close'}
                            >
                                <X size={20} />
                            </button>
                        </div>

                        {loading ? (
                            <div style={{
                                flex: 1,
                                minHeight: 0,
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                flexDirection: 'column',
                                gap: '12px',
                                color: 'var(--text-muted)'
                            }}>
                                <Loader2 size={24} className="animate-spin" />
                                <div style={{ fontSize: '14px' }}>
                                    {t('sidebar.aiIndexLoadingFull') || 'Loading all chunks...'}
                                </div>
                            </div>
                        ) : report ? (
                            <>
                                {error && (
                                    <div style={{
                                        borderRadius: '12px',
                                        padding: '14px',
                                        border: '1px solid rgba(248, 113, 113, 0.25)',
                                        background: 'rgba(248, 113, 113, 0.08)',
                                        color: 'rgba(254, 202, 202, 0.95)',
                                        fontSize: '14px',
                                        lineHeight: 1.6,
                                    }}>
                                        {error}
                                    </div>
                                )}

                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '8px' }}>
                                    <StatPill
                                        label={t('sidebar.aiIndexCollection') || 'Collection'}
                                        value={collectionLabel}
                                        accent="rgba(59, 130, 246, 0.35)"
                                    />
                                    <StatPill
                                        label={t('sidebar.aiIndexSchema') || 'Schema'}
                                        value={schemaVersionLabel}
                                        accent="rgba(16, 185, 129, 0.35)"
                                    />
                                    <StatPill
                                        label={t('sidebar.aiIndexPointsLabel') || 'Points'}
                                        value={String(pointCount)}
                                        accent="rgba(168, 85, 247, 0.35)"
                                    />
                                    <StatPill
                                        label={t('sidebar.aiIndexStorage') || 'Storage'}
                                        value={storageLabel}
                                        accent="rgba(245, 158, 11, 0.35)"
                                    />
                                </div>

                                {pointCount !== units.length && (
                                    <div
                                        style={{
                                            borderRadius: '12px',
                                            padding: '12px 14px',
                                            border: '1px solid rgba(245, 158, 11, 0.28)',
                                            background: 'rgba(245, 158, 11, 0.08)',
                                            color: 'rgba(253, 230, 138, 0.96)',
                                            fontSize: '13px',
                                            lineHeight: 1.6,
                                        }}
                                    >
                                        {`Showing ${units.length} of ${pointCount} points.`}
                                    </div>
                                )}

                                <div
                                    style={{
                                        padding: '12px',
                                        borderRadius: '12px',
                                        background: 'rgba(0,0,0,0.18)',
                                        border: '1px solid rgba(255,255,255,0.06)',
                                        color: 'var(--text-primary)',
                                        lineHeight: 1.7,
                                        whiteSpace: 'pre-wrap',
                                    }}
                                >
                                    {truncateValue(normalizeValue(report.summary || '—'), 1600)}
                                </div>

                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                                    {sortCountEntries(unitTypeCounts).map(([key, count]) => (
                                        <span
                                            key={`unit-${key}`}
                                            style={{
                                                padding: '4px 8px',
                                                borderRadius: '999px',
                                                background: 'rgba(59, 130, 246, 0.12)',
                                                border: '1px solid rgba(59, 130, 246, 0.22)',
                                                color: 'rgba(191, 219, 254, 0.95)',
                                                fontSize: '10px',
                                                fontWeight: 700,
                                            }}
                                        >
                                            {`${key}: ${count}`}
                                        </span>
                                    ))}
                                    {sortCountEntries(searchRoleCounts).map(([key, count]) => (
                                        <span
                                            key={`role-${key}`}
                                            style={{
                                                padding: '4px 8px',
                                                borderRadius: '999px',
                                                background: 'rgba(168, 85, 247, 0.12)',
                                                border: '1px solid rgba(168, 85, 247, 0.22)',
                                                color: 'rgba(233, 213, 255, 0.95)',
                                                fontSize: '10px',
                                                fontWeight: 700,
                                            }}
                                        >
                                            {`${key}: ${count}`}
                                        </span>
                                    ))}
                                    {sortCountEntries(modalityCounts).map(([key, count]) => (
                                        <span
                                            key={`modality-${key}`}
                                            style={{
                                                padding: '4px 8px',
                                                borderRadius: '999px',
                                                background: 'rgba(16, 185, 129, 0.12)',
                                                border: '1px solid rgba(16, 185, 129, 0.22)',
                                                color: 'rgba(209, 250, 229, 0.95)',
                                                fontSize: '10px',
                                                fontWeight: 700,
                                            }}
                                        >
                                            {`${key}: ${count}`}
                                        </span>
                                    ))}
                                </div>

                                <div
                                    style={{
                                        display: 'flex',
                                        flexDirection: 'column',
                                        gap: '12px',
                                    }}
                                >
                                    {units.length > 0 ? (
                                        units.map((unit, index) => (
                                            <UnitDetailsCard key={unit.point_id || `${unit.unit_type}-${unit.unit_index}-${index}`} unit={unit} index={index} />
                                        ))
                                    ) : (
                                        <div
                                            style={{
                                                padding: '14px',
                                                borderRadius: '12px',
                                                border: '1px dashed rgba(255,255,255,0.12)',
                                                background: 'rgba(255,255,255,0.03)',
                                                color: 'var(--text-muted)',
                                                fontSize: '13px',
                                                lineHeight: 1.6,
                                            }}
                                        >
                                            {t('sidebar.aiIndexNoChunks') || 'No index chunks were found for this file.'}
                                        </div>
                                    )}
                                </div>
                            </>
                        ) : error ? (
                            <div style={{
                                borderRadius: '12px',
                                padding: '14px',
                                border: '1px solid rgba(248, 113, 113, 0.25)',
                                background: 'rgba(248, 113, 113, 0.08)',
                                color: 'rgba(254, 202, 202, 0.95)',
                                fontSize: '14px',
                                lineHeight: 1.6,
                            }}>
                                {error}
                            </div>
                        ) : (
                            <div
                                style={{
                                    padding: '14px',
                                    borderRadius: '12px',
                                    border: '1px dashed rgba(255,255,255,0.12)',
                                    background: 'rgba(255,255,255,0.03)',
                                    color: 'var(--text-muted)',
                                    fontSize: '13px',
                                    lineHeight: 1.6,
                                }}
                            >
                                {t('sidebar.aiIndexNoChunks') || 'No index chunks were found for this file.'}
                            </div>
                        )}
                    </motion.div>
                </div>
            )}
        </AnimatePresence>,
        document.body,
    );
};

export default AiIndexModal;
