import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Globe2 } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { fetchHead } from '../../../../lib/rangeBuffer';
import ViewModeTabs from '../Common/ViewModeTabs';
import { useContentUrl } from '../Common/ShareContext';
import ImageStage from '../Image/ImageStage';
import { readEarthSci } from './earthSci/read';
import type { EarthDoc, RasterImage, Table } from './earthSci/types';
import GridView from './earthSci/GridView';
import CloudView from './earthSci/CloudView';
import TreeView from './earthSci/TreeView';
import styles from './EarthSciPreview.module.css';

// Earth science and GIS files: NetCDF-3, GRIB, BUFR, point clouds (LAS, E57,
// PTS, PTX), MapInfo tables, ArcGIS and QGIS project and layer files, and
// BSB/KAP charts. The readers (earthSci/) return one `EarthDoc`; this shows
// the views the document has: a gridded field, a point cloud, a picture, a
// tree of layers, the facts and tables, the text.

interface EarthSciPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

/** The file is read as far as this many bytes. */
const MAX_BYTES = 192 * 1024 * 1024;

type View = 'grid' | 'cloud' | 'image' | 'tree' | 'info' | 'raw';

interface Loaded { key: string; doc?: EarthDoc; error?: string }

const viewsOf = (doc: EarthDoc): View[] => {
    const v: View[] = [];
    if (doc.layers.length) v.push('grid');
    if (doc.cloud) v.push('cloud');
    if (doc.image) v.push('image');
    if (doc.tree.length) v.push('tree');
    v.push('info');
    if (doc.raw) v.push('raw');
    return v;
};

const RasterPicture: React.FC<{ image: RasterImage; alt: string }> = ({ image, alt }) => {
    const canvas = useMemo(() => {
        const c = document.createElement('canvas');
        c.width = image.width;
        c.height = image.height;
        c.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(image.rgba), image.width, image.height), 0, 0);
        return c;
    }, [image]);
    return <div className={styles.fill}><ImageStage source={{ canvas }} width={image.width} height={image.height} alt={alt} /></div>;
};

const TableBlock: React.FC<{ table: Table }> = ({ table }) => {
    const { t } = useTranslation();
    return (
        <section className={styles.tableBlock}>
            <div className="vw-section">
                {t(`preview.earthSci.table.${table.title}`, { defaultValue: table.title })}
                {table.total > table.rows.length && <span className={styles.count}>{t('preview.earthSci.firstRows', { shown: table.rows.length.toLocaleString(), total: table.total.toLocaleString() })}</span>}
            </div>
            <table className={`vw-table vw-table--numeric ${styles.table}`}>
                <thead>
                    <tr>{table.headers.map((h, i) => <th key={`${h}-${i}`}>{t(`preview.earthSci.col.${h}`, { defaultValue: h })}</th>)}</tr>
                </thead>
                <tbody>
                    {table.rows.map((row, r) => <tr key={r}>{row.map((cell, c) => <td key={c} className={styles.cell}>{cell}</td>)}</tr>)}
                </tbody>
            </table>
        </section>
    );
};

const Info: React.FC<{ doc: EarthDoc }> = ({ doc }) => {
    const { t } = useTranslation();
    return (
        <div className={`vw-scroll ${styles.info}`}>
            {doc.notes.map(n => <p key={n} className="vw-note">{t(`preview.earthSci.note.${n}`)}</p>)}
            {doc.facts.length > 0 && (
                <div className="vw-kv">
                    {doc.facts.map((f, i) => (
                        <React.Fragment key={`${f.label}-${i}`}>
                            <span className="vw-kv-key">{t(`preview.earthSci.fact.${f.label}`, { defaultValue: f.label })}</span>
                            <span className="vw-kv-value">{f.value}</span>
                        </React.Fragment>
                    ))}
                </div>
            )}
            {doc.tables.map(table => <TableBlock key={table.title} table={table} />)}
        </div>
    );
};

const EarthSciPreview: React.FC<EarthSciPreviewProps> = ({ fileUuid, filename, shareToken, shareParentUuid }) => {
    const { t } = useTranslation();
    const contentUrl = useContentUrl(fileUuid, { shareToken, shareParentUuid });
    const key = `${contentUrl}\u0000${filename}`;
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const [picked, setPicked] = useState<{ key: string; view: View } | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        (async () => {
            try {
                const head = await fetchHead(contentUrl, MAX_BYTES, { signal });
                if (signal.aborted) return;
                await new Promise(r => setTimeout(r, 0));
                // LAZ is unpacked by laz-perf (WASM, loaded here) and then read as a LAS (geo3d/laz.ts).
                if (filename.toLowerCase().endsWith('.laz') && head.truncated) throw new Error(`TOO_LARGE: over ${MAX_BYTES} bytes`);
                const doc = filename.toLowerCase().endsWith('.laz')
                    ? await (await import('./geo3d/laz')).readLaz(head.bytes)
                    : readEarthSci(filename, head.bytes, head.truncated);
                if (!signal.aborted) setLoaded({ key, doc });
            } catch (e) {
                if (!signal.aborted) setLoaded({ key, error: e instanceof Error ? e.message : String(e) });
            }
        })();
        return () => controller.abort();
    }, [contentUrl, filename, key]);

    const current = loaded && loaded.key === key ? loaded : null;
    if (!current) return <StatusPane tone="loading">{t('preview.earthSci.loading')}</StatusPane>;
    if (current.error || !current.doc) return <StatusPane tone="error">{t('preview.earthSci.failed', { message: current.error ?? '' })}</StatusPane>;
    const doc = current.doc;
    const views = viewsOf(doc);
    const view = picked && picked.key === key && views.includes(picked.view) ? picked.view : views[0];

    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <Globe2 size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{doc.label}</span>
                {views.length > 1 && (
                    <div className="vw-bar-actions">
                        <ViewModeTabs active={view} onChange={v => setPicked({ key, view: v })} items={views.map(v => ({ key: v, label: t(`preview.earthSci.view.${v}`) }))} />
                    </div>
                )}
            </div>
            <div className={styles.body}>
                {view === 'grid' && <GridView layers={doc.layers} />}
                {view === 'cloud' && doc.cloud && <CloudView cloud={doc.cloud} />}
                {view === 'image' && doc.image && <div className={styles.stage}><RasterPicture image={doc.image} alt={filename} /></div>}
                {view === 'tree' && <TreeView nodes={doc.tree} />}
                {view === 'info' && <Info doc={doc} />}
                {view === 'raw' && <pre className={`vw-scroll ${styles.raw}`}>{doc.raw}</pre>}
            </div>
        </div>
    );
};

export default EarthSciPreview;
