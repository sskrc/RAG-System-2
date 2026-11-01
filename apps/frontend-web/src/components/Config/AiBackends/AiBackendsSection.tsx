import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BrainCircuit, Lock, Plus } from 'lucide-react';
import type { UnifiedConfig } from '../../../types/config';
import SelectMenu from '@rag-system/ui-kit/components/SelectMenu';
import type { SelectMenuOption } from '@rag-system/ui-kit/components/SelectMenu';
import { withoutRow } from '../aiAssignments';
import AiRouterPart from './AiRouterPart';
import BackendRowCard, { BackendRowsHead } from './BackendRowCard';
import GroupOverview from './GroupOverview';
import UsageAssignments from './UsageAssignments';
import { changeService, groupsOf, newRow, rowName } from './endpointRows';
import { nextSort, sortedIndices } from './rowOrder';
import type { RowSort } from './rowOrder';
import type { ServiceChangeNotice } from './endpointRows';
import { SERVICE_KINDS, kindOf } from './kinds';
import type { BackendRow } from './kinds';
import { isPinned, useAiBackendsReport } from './rowStatus';
import { iconOf } from './serviceIcons';
import styles from './AiBackendsSection.module.css';

/**
 * The AI backends, as three questions (chat-features-2026-10-22.md W): where
 *   0. is AI-Router, and what can this app use of it (ai-router-2026-11-01.md C1);
 *   1. where does what run -- the rows, each with its state;
 *   2. what is each used for -- the uses, each with its rows.
 * Out of the RAG index settings it used to sit in: the chat uses these rows
 * whether or not files are indexed.
 */
const AiBackendsSection: React.FC<{
    mode: 'bootstrap' | 'runtime';
    config: UnifiedConfig;
    setConfig: React.Dispatch<React.SetStateAction<UnifiedConfig>>;
}> = ({ mode, config, setConfig }) => {
    const { t } = useTranslation();
    const kinds = SERVICE_KINDS;
    const live = mode === 'runtime';
    const { report, byId } = useAiBackendsReport(live);
    const pinnedBy = isPinned(report, 'ai_endpoints');
    const locked = pinnedBy !== null;
    const rows = config.ai_endpoints;
    const [open, setOpen] = useState<Set<string>>(() => new Set());
    const [sort, setSort] = useState<RowSort>(null);
    const [notices, setNotices] = useState<Record<string, { notices: ServiceChangeNotice[]; before: BackendRow }>>({});
    const defaultCaptionRows = report?.purposes.find((purpose) => purpose.purpose === 'caption' && !purpose.assigned)?.rows;

    const setRows = (next: BackendRow[]) => setConfig((prev) => ({ ...prev, ai_endpoints: next }));
    const groups = groupsOf(rows);
    const serviceLabel = (service: string) => t(`settings.aiBackends.services.${service}.label`, service);
    const nameOf = (index: number) => rowName(rows[index], serviceLabel(rows[index].service));
    const describeGroup = (name: string) => (groups.find((g) => g.name === name)?.members ?? []).map(nameOf).join('・');
    const serviceOptions: SelectMenuOption[] = kinds.map((kind) => ({
        value: kind.service,
        icon: iconOf(kind.service, kind.family),
        label: serviceLabel(kind.service),
        meta: t(`settings.aiBackends.services.${kind.service}.meta`, ''),
    }));
    const statusOf = (row: BackendRow) => (row.id ? byId.get(row.id) : undefined);
    const toggle = (key: string) => setOpen((prev) => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
    });

    return (
        <div className={styles.section}>
            <h3 className={styles.title}><BrainCircuit size={22} aria-hidden="true" /> {t('settings.aiBackends.title')}</h3>
            {locked && (
                <div className={styles.locked} role="note">
                    <Lock size={16} aria-hidden="true" />
                    <span>{t('settings.aiBackends.envLocked', { name: pinnedBy })}</span>
                </div>
            )}

            <AiRouterPart
                config={config}
                setConfig={setConfig}
                status={report?.router}
                pinned={isPinned(report, 'ai_router_url') !== null || isPinned(report, 'ai_router_token') !== null}
            />

            <div className={styles.part}>
                <div className={styles.partHead}>
                    <h4 className={styles.partTitle}>{t('settings.aiBackends.rowsTitle')}</h4>
                </div>
                <GroupOverview groups={groups} nameOf={nameOf} />
                <div className={`glass ${styles.rows}`}>
                    <BackendRowsHead live={live} sort={sort} onSort={(column) => setSort((prev) => nextSort(prev, column))} />
                    {sortedIndices(rows, sort, nameOf, statusOf).map((index) => {
                        const row = rows[index];
                        const key = row.id ?? `${row.service}|${row.url}|${index}`;
                        const onPatch = (patch: Partial<BackendRow>, drop: (keyof BackendRow)[] = []) => {
                            const merged: BackendRow = { ...row, ...patch };
                            for (const field of drop) delete merged[field];
                            setRows(rows.map((r, i) => (i === index ? merged : r)));
                        };
                        return (
                            <BackendRowCard
                                key={key}
                                idPrefix={`ai-row-${index}`}
                                row={row}
                                kind={kindOf(kinds, row.service)}
                                status={statusOf(row)}
                                live={live}
                                disabled={locked}
                                open={open.has(key)}
                                onToggle={() => toggle(key)}
                                onRemove={() => setConfig((prev) => ({
                                    ...prev,
                                    ai_endpoints: prev.ai_endpoints.filter((_, i) => i !== index),
                                    ai_assignments: withoutRow(prev.ai_assignments, row.id),
                                }))}
                                onPatch={onPatch}
                                notices={notices[key]?.notices ?? []}
                                onUndo={() => {
                                    const before = notices[key]?.before;
                                    if (before) setRows(rows.map((r, i) => (i === index ? before : r)));
                                    setNotices((prev) => {
                                        const next = { ...prev };
                                        delete next[key];
                                        return next;
                                    });
                                }}
                                serviceOptions={serviceOptions}
                                groups={groups}
                                describeGroup={describeGroup}
                                onServiceChange={(service) => {
                                    const changed = changeService(row, service, kinds, config.ai_assignments);
                                    setConfig((prev) => ({
                                        ...prev,
                                        ai_endpoints: prev.ai_endpoints.map((r, i) => (i === index ? changed.row : r)),
                                        ai_assignments: changed.assignments,
                                    }));
                                    setNotices((prev) => ({ ...prev, [key]: { notices: changed.notices, before: row } }));
                                }}
                            />
                        );
                    })}
                </div>
                <div className={styles.add}>
                    <SelectMenu
                        value=""
                        icon={Plus}
                        options={serviceOptions}
                        disabled={locked}
                        placeholder={t('settings.aiBackends.row.add')}
                        ariaLabel={t('settings.aiBackends.row.add')}
                        onChange={(service) => {
                            const row = newRow(service, kinds);
                            setRows([...rows, row]);
                            if (row.id) setOpen((prev) => new Set(prev).add(row.id as string));
                        }}
                    />
                </div>
            </div>

            <div className={styles.part}>
                <div className={styles.partHead}>
                    <h4 className={styles.partTitle}>{t('settings.aiBackends.usesTitle')}</h4>
                </div>
                <UsageAssignments
                    rows={rows}
                    bundles={config.ai_model_bundles}
                    assignments={config.ai_assignments}
                    kinds={kinds}
                    defaultCaptionRows={defaultCaptionRows}
                    statusOf={statusOf}
                    disabled={isPinned(report, 'ai_assignments') !== null}
                    onAssignments={(ai_assignments) => setConfig((prev) => ({ ...prev, ai_assignments }))}
                />
            </div>
        </div>
    );
};

export default AiBackendsSection;
