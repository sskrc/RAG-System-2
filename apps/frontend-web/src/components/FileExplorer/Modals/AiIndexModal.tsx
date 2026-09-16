import React from 'react';
import { Database, Loader2, ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import NestedModalShell from '../../common/NestedModalShell';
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
            gap: 'var(--space-1)',
            padding: 'var(--space-4)',
            borderRadius: 'var(--radius-2)',
            border: `1px solid ${accent || 'var(--border-color)'}`,
            background: accent ? 'var(--surface-hover)' : 'var(--surface-color)',
            minWidth: 0,
        }}
    >
        <span style={{ fontSize: 'var(--text-1)', color: 'var(--text-muted)', fontWeight: 'var(--weight-bold)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
            {label}
        </span>
        <span className="ui-text-ellipsis" style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', color: 'var(--text-primary)' }}>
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
            borderRadius: 'var(--radius-2)',
            border: `1px solid ${accent || 'var(--border-color)'}`,
            background: 'rgba(0, 0, 0, 0.18)',
            padding: 'var(--space-4)',
            minWidth: 0,
        }}
    >
        <div style={{ fontSize: 'var(--text-1)', color: 'var(--text-muted)', fontWeight: 'var(--weight-bold)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 'var(--space-3)' }}>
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
    'search_text',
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
    const [expanded, setExpanded] = React.useState(false);
    const mergedPayload = buildMergedPayload(unit);
    const previewText = truncateValue(getUnitPrimaryText(unit), 520);
    const detailTextEntries = Object.entries({
        source_text: mergedPayload.source_text,
        display_text: mergedPayload.display_text,
        search_text: mergedPayload.search_text,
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
                borderRadius: 'var(--radius-3)',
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
                    padding: 'var(--space-5) var(--space-6)',
                    display: 'flex',
                    alignItems: 'flex-start',
                    justifyContent: 'space-between',
                    gap: 'var(--space-5)',
                    cursor: 'pointer',
                    color: 'inherit',
                    textAlign: 'left',
                }}
            >
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--space-5)', minWidth: 0 }}>
                    <div
                        style={{
                            width: '34px',
                            height: '34px',
                            borderRadius: 'var(--radius-2)',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            background: 'var(--surface-hover)',
                            color: theme.color,
                            flexShrink: 0,
                        }}
                    >
                        {getUnitIcon(unit.unit_type)}
                    </div>
                    <div style={{ minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', flexWrap: 'wrap' }}>
                            <div style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-bold)', color: 'var(--text-primary)' }}>
                                {`${index + 1}. ${unit.unit_type_label || unit.unit_type}`}
                            </div>
                            <span
                                style={{
                                    padding: 'var(--space-1) var(--space-4)',
                                    borderRadius: 'var(--radius-pill)',
                                    background: theme.background,
                                    color: theme.color,
                                    border: `1px solid ${theme.border}`,
                                    fontSize: 'var(--text-1)',
                                    fontWeight: 'var(--weight-bold)',
                                }}
                            >
                                {unit.search_role_label || unit.search_role}
                            </span>
                            <span
                                style={{
                                    padding: 'var(--space-1) var(--space-4)',
                                    borderRadius: 'var(--radius-pill)',
                                    background: 'var(--surface-hover)',
                                    color: 'var(--text-secondary)',
                                    border: '1px solid var(--border-color)',
                                    fontSize: 'var(--text-1)',
                                    fontWeight: 'var(--weight-bold)',
                                }}
                            >
                                {unit.modality}
                            </span>
                        </div>
                        <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', marginTop: 'var(--space-2)', wordBreak: 'break-all' }}>
                            {unit.point_id ? unit.point_id : `point-${unit.unit_index}`}
                        </div>
                        <div style={{ marginTop: 'var(--space-4)', color: 'var(--text-secondary)', fontSize: 'var(--text-2)', lineHeight: 'var(--leading-normal)', ...LINE_CLAMP_3_STYLE }}>
                            {previewText || '—'}
                        </div>
                    </div>
                </div>
                <div
                    style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 'var(--space-2)',
                        padding: 'var(--space-2) var(--space-4)',
                        borderRadius: 'var(--radius-pill)',
                        background: 'var(--surface-hover)',
                        border: '1px solid var(--border-color)',
                        color: 'var(--text-secondary)',
                        fontSize: 'var(--text-1)',
                        fontWeight: 'var(--weight-bold)',
                        whiteSpace: 'nowrap',
                        flexShrink: 0,
                    }}
                >
                    {expanded ? (t('sidebar.aiIndexHideDetails') || 'Hide details') : (t('sidebar.aiIndexShowDetails') || 'Show details')}
                    <ChevronDown size={12} style={{ transform: expanded ? 'rotate(180deg)' : 'rotate(0deg)', transition: 'transform var(--duration-base) var(--ease-standard)' }} />
                </div>
            </button>

            {expanded && detailTextEntries.length > 0 && (
                <div style={{ padding: '0 var(--space-6) var(--space-5)', display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                    <div style={{ fontSize: 'var(--text-1)', color: 'var(--text-muted)', fontWeight: 'var(--weight-bold)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                        {t('sidebar.aiIndexDetailTexts') || 'Text fields'}
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 'var(--space-4)' }}>
                        {detailTextEntries.map(([key, value]) => (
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
                <div style={{ padding: '0 var(--space-6) var(--space-6)', display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                    <div style={{ fontSize: 'var(--text-1)', color: 'var(--text-muted)', fontWeight: 'var(--weight-bold)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                        {t('sidebar.aiIndexStoredPayload') || 'Stored Qdrant payload'}
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 'var(--space-4)' }}>
                        {payloadEntries.map(([key, value]) => (
                            <div
                                key={key}
                                style={longTextFields.has(key) ? { gridColumn: '1 / -1' } : undefined}
                            >
                                <FieldBlock label={key} value={value} accent={theme.border} />
                            </div>
                        ))}
                        {payloadEntries.length === 0 && (
                            <div style={{ color: 'var(--text-muted)', fontSize: 'var(--text-2)' }}>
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

    return (
        <NestedModalShell
            isOpen={isOpen}
            onClose={onClose}
            icon={<Database size={22} />}
            title={title}
            emphasis="large"
            width="min(1200px, 100%)"
            maxHeight="88vh"
            gap={18}
            backdropBlur="8px"
            subtitle={(
                <>
                    <div style={{ fontSize: 'var(--text-3)', color: 'var(--text-secondary)', marginTop: 'var(--space-2)', wordBreak: 'break-all' }}>
                        {subtitleName}
                    </div>
                    {subtitlePath && (
                        <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', marginTop: 'var(--space-1)', wordBreak: 'break-all' }}>
                            {subtitlePath}
                        </div>
                    )}
                </>
            )}
        >
            {loading ? (
                <div style={{
                    flex: 1,
                    minHeight: 0,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexDirection: 'column',
                    gap: 'var(--space-5)',
                    color: 'var(--text-muted)'
                }}>
                    <Loader2 size={24} className="animate-spin" />
                    <div style={{ fontSize: 'var(--text-3)' }}>
                        {t('sidebar.aiIndexLoadingFull') || 'Loading all chunks...'}
                    </div>
                </div>
            ) : report ? (
                <>
                    {error && (
                        <div style={{
                            borderRadius: 'var(--radius-3)',
                            padding: 'var(--space-5)',
                            border: '1px solid var(--danger-border)',
                            background: 'var(--danger-soft)',
                            color: 'var(--danger)',
                            fontSize: 'var(--text-3)',
                            lineHeight: 'var(--leading-normal)',
                        }}>
                            {error}
                        </div>
                    )}

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 'var(--space-4)' }}>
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
                                borderRadius: 'var(--radius-3)',
                                padding: 'var(--space-5)',
                                border: '1px solid var(--warning-border)',
                                background: 'var(--warning-soft)',
                                color: 'var(--warning)',
                                fontSize: 'var(--text-3)',
                                lineHeight: 'var(--leading-normal)',
                            }}
                        >
                            {`Showing ${units.length} of ${pointCount} points.`}
                        </div>
                    )}

                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3)' }}>
                        {sortCountEntries(unitTypeCounts).map(([key, count]) => (
                            <span
                                key={`unit-${key}`}
                                style={{
                                    padding: 'var(--space-2) var(--space-4)',
                                    borderRadius: 'var(--radius-pill)',
                                    background: 'var(--info-soft)',
                                    border: '1px solid var(--info-border)',
                                    color: 'var(--info)',
                                    fontSize: 'var(--text-1)',
                                    fontWeight: 'var(--weight-bold)',
                                }}
                            >
                                {`${key}: ${count}`}
                            </span>
                        ))}
                        {sortCountEntries(searchRoleCounts).map(([key, count]) => (
                            <span
                                key={`role-${key}`}
                                style={{
                                    padding: 'var(--space-2) var(--space-4)',
                                    borderRadius: 'var(--radius-pill)',
                                    background: 'rgba(168, 85, 247, 0.12)',
                                    border: '1px solid rgba(168, 85, 247, 0.22)',
                                    color: 'var(--accent-secondary)',
                                    fontSize: 'var(--text-1)',
                                    fontWeight: 'var(--weight-bold)',
                                }}
                            >
                                {`${key}: ${count}`}
                            </span>
                        ))}
                        {sortCountEntries(modalityCounts).map(([key, count]) => (
                            <span
                                key={`modality-${key}`}
                                style={{
                                    padding: 'var(--space-2) var(--space-4)',
                                    borderRadius: 'var(--radius-pill)',
                                    background: 'var(--success-soft)',
                                    border: '1px solid var(--success-border)',
                                    color: 'var(--success)',
                                    fontSize: 'var(--text-1)',
                                    fontWeight: 'var(--weight-bold)',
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
                            gap: 'var(--space-5)',
                        }}
                    >
                        {units.length > 0 ? (
                            units.map((unit, index) => (
                                <UnitDetailsCard key={unit.point_id || `${unit.unit_type}-${unit.unit_index}-${index}`} unit={unit} index={index} />
                            ))
                        ) : (
                            <div
                                style={{
                                    padding: 'var(--space-5)',
                                    borderRadius: 'var(--radius-3)',
                                    border: '1px dashed var(--border-color)',
                                    background: 'var(--surface-color)',
                                    color: 'var(--text-muted)',
                                    fontSize: 'var(--text-3)',
                                    lineHeight: 'var(--leading-normal)',
                                }}
                            >
                                {t('sidebar.aiIndexNoChunks') || 'No index chunks were found for this file.'}
                            </div>
                        )}
                    </div>
                </>
            ) : error ? (
                <div style={{
                    borderRadius: 'var(--radius-3)',
                    padding: 'var(--space-5)',
                    border: '1px solid var(--danger-border)',
                    background: 'var(--danger-soft)',
                    color: 'var(--danger)',
                    fontSize: 'var(--text-3)',
                    lineHeight: 'var(--leading-normal)',
                }}>
                    {error}
                </div>
            ) : (
                <div
                    style={{
                        padding: 'var(--space-5)',
                        borderRadius: 'var(--radius-3)',
                        border: '1px dashed var(--border-color)',
                        background: 'var(--surface-color)',
                        color: 'var(--text-muted)',
                        fontSize: 'var(--text-3)',
                        lineHeight: 'var(--leading-normal)',
                    }}
                >
                    {t('sidebar.aiIndexNoChunks') || 'No index chunks were found for this file.'}
                </div>
            )}
        </NestedModalShell>
    );
};

export default AiIndexModal;
