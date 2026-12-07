import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, FolderOpen, Layers } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { useFolderReader } from '../Common/useFolderReader';
import GeoMapPreview from './GeoMapPreview';
import GeoPlanView from './geo/GeoPlanView';
import {
    GDB_GEOMETRY_NAMES, GdbError, gdbCrsName, gdbEpsg, gdbFieldTypeName, openGdb, readGdbRows,
    type GdbCatalog, type GdbRow, type GdbTableInfo,
} from './folderData/gdb';
import { layerMap } from './folderData/gdbMap';
import styles from './GdbPreview.module.css';

// An Esri File Geodatabase (`x.gdb`, a folder): its layers on the map, each
// table's rows and its fields (folderData/gdb.ts). Layers whose spatial
// reference is degrees, or one the map readers can invert, go on the basemap;
// others are drawn as a plan.

interface GdbPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    folderIno?: number;
    onOpenAsFolder?: () => void;
}

type Mode = 'map' | 'table' | 'fields';

/** Rows read for a layer with shapes (all of a small layer, the head of a large one) and for a plain table. */
const FEATURE_ROWS = 5000;
const TABLE_ROWS = 500;
const SHOWN_ROWS = 300;

const cellText = (v: unknown): string => (v === null || v === undefined ? '' : typeof v === 'number' ? String(Number(v.toPrecision(12))) : String(v));

const GdbPreview: React.FC<GdbPreviewProps> = ({ fileUuid, filename, shareToken, folderIno, onOpenAsFolder }) => {
    const { t } = useTranslation();
    const reader = useFolderReader({ fileUuid, shareToken, listIno: folderIno, isFolder: true });
    const key = `${fileUuid}\n${shareToken ?? ''}`;
    const [catalogState, setCatalogState] = useState<{ key: string; catalog?: GdbCatalog; error?: string } | null>(null);
    const [pick, setPick] = useState<string | null>(null);
    const [mode, setMode] = useState<Mode | null>(null);
    const [rowsState, setRowsState] = useState<{ id: string; rows?: GdbRow[]; error?: string } | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        void (async () => {
            try {
                const catalog = await openGdb(reader, controller.signal);
                if (!controller.signal.aborted) setCatalogState({ key, catalog });
            } catch (e) {
                if (controller.signal.aborted) return;
                setCatalogState({ key, error: e instanceof GdbError ? e.code : (e instanceof Error ? e.message : String(e)) });
            }
        })();
        return () => controller.abort();
    }, [key, reader]);

    const catalog = catalogState?.key === key ? catalogState.catalog : undefined;
    const all = useMemo(() => (catalog ? [...catalog.tables, ...catalog.system] : []), [catalog]);
    const table: GdbTableInfo | undefined = all.find((tb) => tb.name === pick)
        ?? catalog?.tables.find((tb) => tb.geometryType > 0 && !tb.unreadable)
        ?? catalog?.tables.find((tb) => !tb.unreadable)
        ?? all[0];
    const hasShapes = !!table && table.geometryType > 0 && table.geometryType < 9 && !table.unreadable;
    const shownMode: Mode = mode ?? (hasShapes ? 'map' : 'table');
    const rowsId = table ? `${key}\n${table.name}\n${hasShapes ? FEATURE_ROWS : TABLE_ROWS}` : '';

    useEffect(() => {
        if (!table || table.unreadable) return;
        const controller = new AbortController();
        void (async () => {
            try {
                const rows = await readGdbRows(reader, table, hasShapes ? FEATURE_ROWS : TABLE_ROWS, controller.signal);
                if (!controller.signal.aborted) setRowsState({ id: rowsId, rows });
            } catch (e) {
                if (controller.signal.aborted) return;
                setRowsState({ id: rowsId, error: e instanceof GdbError ? e.code : (e instanceof Error ? e.message : String(e)) });
            }
        })();
        return () => controller.abort();
    }, [reader, table, hasShapes, rowsId]);

    const rows = rowsState?.id === rowsId ? rowsState : null;
    const layer = useMemo(() => (table && rows?.rows ? layerMap(table, rows.rows) : null), [table, rows]);
    const geojsonBytes = useMemo(() => (layer?.kind === 'map' ? new TextEncoder().encode(layer.geojson) : undefined), [layer]);

    if (!catalogState || catalogState.key !== key) return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    if (!catalog || !table) {
        return (
            <div className="status-pane status-pane--stacked status-pane--padded status-pane--error">
                <AlertCircle size={32} />
                <span>{t(`preview.gdb.err.${catalogState.error}`, { defaultValue: catalogState.error ?? '' })}</span>
                {onOpenAsFolder && (
                    <button type="button" className="ui-secondary-action" onClick={onOpenAsFolder}>
                        <FolderOpen size={14} />
                        {t('preview.gdb.openAsFolder')}
                    </button>
                )}
            </div>
        );
    }

    const geoField = table.fields.find((f) => f.geometry);
    const wkt = geoField?.geometry?.wkt ?? '';
    const tabs: { key: Mode; label: string }[] = [
        ...(hasShapes ? [{ key: 'map' as const, label: t('preview.gdb.map') }] : []),
        { key: 'table', label: t('preview.gdb.table') },
        { key: 'fields', label: t('preview.gdb.fields') },
    ];
    const active: Mode = tabs.some((x) => x.key === shownMode) ? shownMode : 'table';
    const columns = table.fields.filter((f) => f.type !== 7);

    return (
        <div className="vw-shell">
            <div className="vw-bar">
                <Layers size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{t('preview.gdb.formatNote', { count: catalog.tables.length })}</span>
                {onOpenAsFolder && (
                    <div className="vw-bar-actions">
                        <button type="button" className="ui-secondary-action" onClick={onOpenAsFolder}>
                            <FolderOpen size={14} />
                            {t('preview.gdb.openAsFolder')}
                        </button>
                    </div>
                )}
            </div>
            <div className={styles.toolbar}>
                <select
                    className={`vw-field ${styles.layerSelect}`} value={table.name} aria-label={t('preview.gdb.layer')}
                    onChange={(e) => { setPick(e.target.value); setMode(null); setRowsState(null); }}
                >
                    <optgroup label={t('preview.gdb.userTables')}>
                        {catalog.tables.map((tb) => (
                            <option key={tb.name} value={tb.name}>
                                {tb.name} ({t(`preview.gdb.geom.${GDB_GEOMETRY_NAMES[tb.geometryType] ?? 'other'}`)}, {tb.validRows})
                            </option>
                        ))}
                    </optgroup>
                    <optgroup label={t('preview.gdb.systemTables')}>
                        {catalog.system.map((tb) => <option key={tb.name} value={tb.name}>{tb.name} ({tb.validRows})</option>)}
                    </optgroup>
                </select>
                <ViewModeTabs<Mode> active={active} items={tabs} onChange={setMode} />
                <span className="vw-bar-note">
                    {t('preview.gdb.rowCount', { count: table.validRows })}
                    {layer && layer.kind !== 'none' && table.validRows > (rows?.rows?.length ?? 0) ? ` / ${t('preview.gdb.firstRows', { count: rows?.rows?.length ?? 0 })}` : ''}
                </span>
            </div>
            {table.unreadable && <div className="vw-note vw-note--ruled">{t(`preview.gdb.unreadable.${table.unreadable}`, { defaultValue: table.unreadable })}</div>}
            {rows?.error && <div className="vw-note vw-note--ruled">{t(`preview.gdb.err.${rows.error}`, { defaultValue: rows.error })}</div>}
            {hasShapes && (table.geometryType === 3 || table.geometryType === 4) && <div className="vw-note vw-note--ruled">{t('preview.gdb.curvesNote')}</div>}
            <div className={styles.body}>
                {active === 'map' && (
                    !rows ? <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>
                        : layer?.kind === 'map' && geojsonBytes ? (
                            <div className={styles.mapArea}><GeoMapPreview key={rowsId} filename={`${table.name}.geojson`} bytes={geojsonBytes} /></div>
                        ) : layer?.kind === 'plan' ? (
                            <div className={styles.mapArea}>
                                <div className="vw-note vw-note--ruled">{t('preview.gdb.planNote', { crs: gdbCrsName(wkt) || String(gdbEpsg(wkt) ?? '') })}</div>
                                <GeoPlanView features={layer.plan} />
                            </div>
                        ) : <StatusPane tone="info">{t('preview.gdb.noShapes')}</StatusPane>
                )}
                {active === 'table' && (
                    rows?.rows ? (
                        <div className={`vw-scroll ${styles.scroll}`}>
                            <table className="vw-table">
                                <thead><tr><th>{t('preview.gdb.objectId')}</th>{columns.filter((f) => f.type !== 6).map((f) => <th key={f.name}>{f.name}</th>)}{geoField && <th>{geoField.name}</th>}</tr></thead>
                                <tbody>
                                    {rows.rows.slice(0, SHOWN_ROWS).map((r) => (
                                        <tr key={r.objectId} className="ui-state-row">
                                            <td className={styles.num}>{r.objectId}</td>
                                            {table.fields.map((f, i) => (f.type === 6 || f.type === 7 ? null : <td key={f.name} className={f.type <= 3 ? styles.num : undefined}>{cellText(r.values[i])}</td>))}
                                            {geoField && <td className={styles.mono}>{cellText(r.values[table.fields.indexOf(geoField)])}</td>}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    ) : rows?.error || table.unreadable ? null : <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>
                )}
                {active === 'fields' && (
                    <div className={`vw-scroll ${styles.scroll}`}>
                        {geoField && (
                            <div className={`vw-kv ${styles.summary}`}>
                                <span className="vw-kv-key">{t('preview.gdb.geometryType')}</span>
                                <span className="vw-kv-value">{t(`preview.gdb.geom.${GDB_GEOMETRY_NAMES[table.geometryType] ?? 'other'}`)}</span>
                                <span className="vw-kv-key">{t('preview.gdb.crs')}</span>
                                <span className="vw-kv-value">{gdbCrsName(wkt)}{gdbEpsg(wkt) ? ` (EPSG:${gdbEpsg(wkt)})` : ''}</span>
                            </div>
                        )}
                        <table className="vw-table">
                            <thead><tr><th>{t('preview.gdb.fieldName')}</th><th>{t('preview.gdb.fieldAlias')}</th><th>{t('preview.gdb.fieldType')}</th><th>{t('preview.gdb.nullable')}</th></tr></thead>
                            <tbody>
                                {table.fields.map((f) => (
                                    <tr key={f.name} className="ui-state-row">
                                        <td className={styles.mono}>{f.name}</td>
                                        <td>{f.alias === f.name ? '' : f.alias}</td>
                                        <td>{gdbFieldTypeName(f.type)}</td>
                                        <td>{f.nullable ? t('preview.gdb.yes') : ''}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>
        </div>
    );
};

export default GdbPreview;
