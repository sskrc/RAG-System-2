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
import styles from './AiIndexModal.module.css';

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
        className={styles.statPill}
        style={{
            borderRadius: 'var(--radius-2)',
            border: `1px solid ${accent || 'var(--border-color)'}`,
            background: accent ? 'var(--surface-hover)' : 'var(--surface-color)',
        }}
    >
        <span className={styles.statLabel}>
            {label}
        </span>
        <span className={`ui-text-ellipsis ${styles.statValue}`}>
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
        className={styles.fieldBlock}
        style={{
            borderRadius: 'var(--radius-2)',
            border: `1px solid ${accent || 'var(--border-color)'}`,
        }}
    >
        <div className={styles.fieldLabel}>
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
            className={styles.unitCard}
            style={{
                borderRadius: 'var(--radius-3)',
                border: `1px solid ${theme.border}`,
                background: `linear-gradient(180deg, ${theme.background}, var(--bar-sunken))`,
            }}
        >
            <button
                type="button"
                onClick={() => setExpanded((prev) => !prev)}
                className={styles.unitToggle}
            >
                <div className={styles.unitSummary}>
                    <div
                        className={styles.unitIcon}
                        style={{
                            color: theme.color,
                        }}
                    >
                        {getUnitIcon(unit.unit_type)}
                    </div>
                    <div className={styles.unitInfo}>
                        <div className={styles.unitTitleRow}>
                            <div className={styles.unitTitle}>
                                {`${index + 1}. ${unit.unit_type_label || unit.unit_type}`}
                            </div>
                            <span
                                className={styles.searchRoleBadge}
                                style={{
                                    borderRadius: 'var(--radius-pill)',
                                    background: theme.background,
                                    color: theme.color,
                                    border: `1px solid ${theme.border}`,
                                }}
                            >
                                {unit.search_role_label || unit.search_role}
                            </span>
                            <span
                                className={styles.modalityBadge}
                            >
                                {unit.modality}
                            </span>
                        </div>
                        <div className={styles.pointId}>
                            {unit.point_id ? unit.point_id : `point-${unit.unit_index}`}
                        </div>
                        <div style={{ marginTop: 'var(--space-4)', color: 'var(--text-secondary)', fontSize: 'var(--text-2)', lineHeight: 'var(--leading-normal)', ...LINE_CLAMP_3_STYLE }}>
                            {previewText || '—'}
                        </div>
                    </div>
                </div>
                <div
                    className={styles.detailsToggleLabel}
                >
                    {expanded ? (t('sidebar.aiIndexHideDetails') || 'Hide details') : (t('sidebar.aiIndexShowDetails') || 'Show details')}
                    <ChevronDown size={12} className={styles.detailsChevron} style={{ transform: expanded ? 'rotate(180deg)' : 'rotate(0deg)' }} />
                </div>
            </button>

            {expanded && detailTextEntries.length > 0 && (
                <div className={styles.detailTextsSection}>
                    <div className={styles.detailSectionTitle}>
                        {t('sidebar.aiIndexDetailTexts') || 'Text fields'}
                    </div>
                    <div className={styles.fieldGrid}>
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
                <div className={styles.payloadSection}>
                    <div className={styles.detailSectionTitle}>
                        {t('sidebar.aiIndexStoredPayload') || 'Stored Qdrant payload'}
                    </div>
                    <div className={styles.fieldGrid}>
                        {payloadEntries.map(([key, value]) => (
                            <div
                                key={key}
                                style={longTextFields.has(key) ? { gridColumn: '1 / -1' } : undefined}
                            >
                                <FieldBlock label={key} value={value} accent={theme.border} />
                            </div>
                        ))}
                        {payloadEntries.length === 0 && (
                            <div className={styles.emptyPayloadNote}>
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
                    <div className={styles.subtitleName}>
                        {subtitleName}
                    </div>
                    {subtitlePath && (
                        <div className={styles.subtitlePath}>
                            {subtitlePath}
                        </div>
                    )}
                </>
            )}
        >
            {loading ? (
                <div className={styles.loadingState}>
                    <Loader2 size={24} className="animate-spin" />
                    <div className={styles.loadingText}>
                        {t('sidebar.aiIndexLoadingFull') || 'Loading all chunks...'}
                    </div>
                </div>
            ) : report ? (
                <>
                    {error && (
                        <div className={styles.errorBanner}>
                            {error}
                        </div>
                    )}

                    <div className={styles.statsGrid}>
                        <StatPill
                            label={t('sidebar.aiIndexCollection') || 'Collection'}
                            value={collectionLabel}
                            accent="var(--info-border)"
                        />
                        <StatPill
                            label={t('sidebar.aiIndexSchema') || 'Schema'}
                            value={schemaVersionLabel}
                            accent="var(--success-border)"
                        />
                        <StatPill
                            label={t('sidebar.aiIndexPointsLabel') || 'Points'}
                            value={String(pointCount)}
                            accent="var(--accent-border)"
                        />
                        <StatPill
                            label={t('sidebar.aiIndexStorage') || 'Storage'}
                            value={storageLabel}
                            accent="var(--warning-border)"
                        />
                    </div>

                    {pointCount !== units.length && (
                        <div
                            className={styles.truncationWarning}
                        >
                            {`Showing ${units.length} of ${pointCount} points.`}
                        </div>
                    )}

                    <div className={styles.countBadges}>
                        {sortCountEntries(unitTypeCounts).map(([key, count]) => (
                            <span
                                key={`unit-${key}`}
                                className={styles.unitTypeCount}
                            >
                                {`${key}: ${count}`}
                            </span>
                        ))}
                        {sortCountEntries(searchRoleCounts).map(([key, count]) => (
                            <span
                                key={`role-${key}`}
                                className={styles.searchRoleCount}
                            >
                                {`${key}: ${count}`}
                            </span>
                        ))}
                        {sortCountEntries(modalityCounts).map(([key, count]) => (
                            <span
                                key={`modality-${key}`}
                                className={styles.modalityCount}
                            >
                                {`${key}: ${count}`}
                            </span>
                        ))}
                    </div>

                    <div
                        className={styles.unitList}
                    >
                        {units.length > 0 ? (
                            units.map((unit, index) => (
                                <UnitDetailsCard key={unit.point_id || `${unit.unit_type}-${unit.unit_index}-${index}`} unit={unit} index={index} />
                            ))
                        ) : (
                            <div
                                className={styles.emptyChunksNote}
                            >
                                {t('sidebar.aiIndexNoChunks') || 'No index chunks were found for this file.'}
                            </div>
                        )}
                    </div>
                </>
            ) : error ? (
                <div className={styles.errorBanner}>
                    {error}
                </div>
            ) : (
                <div
                    className={styles.emptyChunksNote}
                >
                    {t('sidebar.aiIndexNoChunks') || 'No index chunks were found for this file.'}
                </div>
            )}
        </NestedModalShell>
    );
};

export default AiIndexModal;
